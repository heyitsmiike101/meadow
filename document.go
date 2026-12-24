package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const maxFileSize = 20 << 20

// Doc is what the frontend sees of a document.
type Doc struct {
	ID       int    `json:"id"`      // the open document; 0 if none
	Already  bool   `json:"already"` // OpenFile: it was open before
	Path     string `json:"path"`
	Name     string `json:"name"`
	Dir      string `json:"dir"`
	Text     string `json:"text"`
	ReadOnly bool   `json:"readOnly"`
	Error    string `json:"error"`
	IsNew    bool   `json:"isNew"`
}

// SaveResult is the outcome of a save.
type SaveResult struct {
	OK       bool   `json:"ok"`
	Conflict bool   `json:"conflict"`
	Error    string `json:"error"`
}

// fileHandle is the part of *os.File a save uses; tests substitute failing ones.
type fileHandle interface {
	io.ReadWriteSeeker
	io.WriterAt
	Truncate(size int64) error
	Sync() error
	Close() error
}

func openOSFile(path string, flag int) (fileHandle, error) {
	f, err := os.OpenFile(path, flag, 0o666)
	if err != nil {
		return nil, err
	}
	return f, nil
}

// document is one open file. It is not safe for concurrent use; App locks it.
type document struct {
	path        string // "" for a blank document
	format      Format
	hash        [32]byte // of the bytes last loaded or saved
	exists      bool     // false until a new file is first written
	lossy       string   // why it can never be saved, or ""
	recoveryDir string
	recovery    string // this session's recovery file for path
	stamp       fileStamp
	stale       string // recovery copy left by an earlier, unfinished save
	open        func(path string, flag int) (fileHandle, error)
}

type fileStamp struct {
	exists bool
	size   int64
	mtime  time.Time
}

func statStamp(path string) fileStamp {
	fi, err := os.Stat(path)
	if err != nil {
		return fileStamp{}
	}
	return fileStamp{true, fi.Size(), fi.ModTime()}
}

func newDocument(path, recoveryDir string) *document {
	d := &document{path: path, recoveryDir: recoveryDir, open: openOSFile}
	if path != "" {
		name := filepath.Base(path)
		if r := []rune(name); len(r) > 60 {
			name = string(r[:60])
		}
		d.recovery = filepath.Join(recoveryDir,
			fmt.Sprintf("%s.%s.%d-%d.md", name, pathKey(path), os.Getpid(), time.Now().UnixNano()))
	}
	return d
}

func pathKey(path string) string {
	sum := sha256.Sum256([]byte(strings.ToLower(filepath.Clean(path))))
	return hex.EncodeToString(sum[:8])
}

func baseDoc(path string) Doc {
	if path == "" {
		return Doc{}
	}
	return Doc{Path: path, Name: filepath.Base(path), Dir: filepath.Dir(path)}
}

// loadDocument reads path ("" for blank). When the returned Doc is read-only
// with no usable text, the document refuses to save.
func loadDocument(path, recoveryDir string) (*document, Doc) {
	d := newDocument(path, recoveryDir)
	doc := baseDoc(path)
	if path == "" {
		return d, doc
	}
	fail := func(msg string) (*document, Doc) {
		d.lossy = msg
		doc.Error, doc.ReadOnly = msg, true
		return d, doc
	}
	fi, err := os.Stat(path)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		doc.IsNew = true
		return d, doc
	case err != nil:
		return fail("Cannot open this file: " + err.Error())
	case fi.IsDir():
		return fail("This is a folder, not a file.")
	case !fi.Mode().IsRegular():
		return fail("This is not a regular file.")
	case fi.Size() > maxFileSize:
		return fail("This file is larger than 20 MB, too large to open in Meadow.")
	}
	d.stamp = fileStamp{true, fi.Size(), fi.ModTime()}
	data, err := readLimited(path)
	if err != nil {
		return fail("Cannot read this file: " + err.Error())
	}
	text, format, lossy := Decode(data)
	d.format, d.hash, d.exists, d.lossy = format, sha256.Sum256(data), true, lossy
	doc.Text, doc.Error = text, lossy
	doc.ReadOnly = lossy != "" || !writable(path, fi)
	// Not doc.Error: that would lock a file that is fine to edit.
	d.stale = d.staleRecovery(data)
	return d, doc
}

// writable reports false only when writing is certainly refused.
func writable(path string, fi fs.FileInfo) bool {
	if fi.Mode().Perm()&0o200 == 0 {
		return false
	}
	f, err := os.OpenFile(path, os.O_WRONLY, 0) // no write, so mtime is untouched
	if err != nil {
		return !errors.Is(err, fs.ErrPermission)
	}
	f.Close()
	return true
}

// staleRecovery returns the newest recovery copy of this file that differs from
// the disk content, removing copies that match it.
func (d *document) staleRecovery(disk []byte) string {
	entries, err := os.ReadDir(d.recoveryDir)
	if err != nil {
		return ""
	}
	key := "." + pathKey(d.path) + "."
	var newest string
	var when time.Time
	for _, e := range entries {
		if !strings.Contains(e.Name(), key) {
			continue
		}
		p := filepath.Join(d.recoveryDir, e.Name())
		data, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		if bytes.Equal(data, disk) {
			os.Remove(p)
			continue
		}
		if fi, err := e.Info(); err == nil && fi.ModTime().After(when) {
			newest, when = p, fi.ModTime()
		}
	}
	return newest
}

// retry runs op again for a while when another program (OneDrive, antivirus)
// briefly holds the file.
func retry(op func() error) error {
	var err error
	for i := 0; ; i++ {
		if err = op(); err == nil || !isSharingViolation(err) || i == 14 {
			return err
		}
		time.Sleep(time.Duration(20+10*i) * time.Millisecond)
	}
}

func readLimited(path string) (data []byte, err error) {
	err = retry(func() error {
		f, err := os.Open(path)
		if err != nil {
			return err
		}
		defer f.Close()
		data, err = io.ReadAll(io.LimitReader(f, maxFileSize+1))
		return err
	})
	if err == nil && len(data) > maxFileSize {
		err = errors.New("the file is larger than 20 MB")
	}
	return data, err
}

var errChanged = errors.New("changed on disk")

func conflict(msg string) SaveResult { return SaveResult{Conflict: true, Error: msg} }

func failed(msg string) SaveResult { return SaveResult{Error: msg} }

const changedMsg = "Not saved: another program changed this file since it was opened."

// save writes text in place. force overwrites changes made by others.
func (d *document) save(text string, force bool) SaveResult {
	if d.path == "" {
		return failed("This document has no file yet. Use Save As.")
	}
	if d.lossy != "" {
		return failed("Not saved. " + d.lossy)
	}
	data, format, err := Encode(text, d.format)
	if err != nil {
		return failed(err.Error())
	}

	cur, err := readLimited(d.path)
	onDisk := err == nil
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return failed("Not saved: cannot read the file to check it: " + err.Error())
	}
	if !force {
		switch {
		case d.exists && !onDisk:
			return conflict("Not saved: the file was deleted or moved since it was opened.")
		case onDisk && !bytes.Equal(cur, data) && (!d.exists || sha256.Sum256(cur) != d.hash):
			return conflict(changedMsg)
		}
	}
	if onDisk && bytes.Equal(cur, data) {
		d.commit(data, format)
		return SaveResult{OK: true}
	}

	if err := writeRecovery(d.recovery, data); err != nil {
		return failed("Not saved: could not write the recovery copy: " + err.Error())
	}
	kept := " Your text is kept at " + d.recovery

	if onDisk {
		err = d.overwrite(data, cur)
	} else {
		err = d.create(data)
	}
	switch {
	case errors.Is(err, errChanged):
		os.Remove(d.recovery)
		return conflict(changedMsg)
	case errors.Is(err, fs.ErrPermission):
		return failed("Not saved: the file is read-only or access was denied." + kept)
	case err != nil:
		return failed("Not saved: " + err.Error() + "." + kept)
	}
	os.Remove(d.recovery)
	d.commit(data, format)
	return SaveResult{OK: true}
}

func (d *document) commit(data []byte, format Format) {
	d.format, d.hash, d.exists = format, sha256.Sum256(data), true
	d.stamp = statStamp(d.path)
}

func writeRecovery(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	return errors.Join(err, f.Close())
}

func writeAll(f fileHandle, data []byte) error {
	if _, err := f.WriteAt(data, 0); err != nil {
		return err
	}
	if err := f.Truncate(int64(len(data))); err != nil {
		return err
	}
	return f.Sync()
}

// overwrite replaces the content of the existing file, keeping its identity.
// expect is the content just checked; on a failed write it is put back.
func (d *document) overwrite(data, expect []byte) error {
	var f fileHandle
	err := retry(func() (err error) {
		f, err = d.open(d.path, os.O_RDWR)
		return err
	})
	if err != nil {
		return err
	}
	// Check again through the handle we write with.
	now, err := io.ReadAll(io.LimitReader(f, maxFileSize+1))
	if err != nil {
		f.Close()
		return err
	}
	if !bytes.Equal(now, expect) {
		f.Close()
		return errChanged
	}
	if err := retry(func() error { return writeAll(f, data) }); err != nil {
		if rerr := retry(func() error { return writeAll(f, expect) }); rerr != nil {
			err = fmt.Errorf("%w, and the original content could not be put back (%v)", err, rerr)
		}
		f.Close()
		return err
	}
	return f.Close()
}

func (d *document) create(data []byte) error {
	f, err := d.open(d.path, os.O_RDWR|os.O_CREATE|os.O_EXCL)
	if errors.Is(err, fs.ErrExist) {
		return errChanged
	}
	if errors.Is(err, fs.ErrNotExist) {
		return errors.New("the folder no longer exists")
	}
	if err != nil {
		return err
	}
	if err := writeAll(f, data); err != nil {
		f.Close()
		os.Remove(d.path) // we created it
		return err
	}
	return f.Close()
}

// changedOnDisk reports the hash of new disk content that differs from what was
// last loaded or saved. It only reads the file when size or mtime moved.
func (d *document) changedOnDisk() (hash [32]byte, changed bool) {
	if d.path == "" || d.lossy != "" {
		return hash, false
	}
	stamp := statStamp(d.path)
	if stamp == d.stamp || !stamp.exists {
		return hash, false
	}
	data, err := readLimited(d.path)
	if err != nil {
		return hash, false // try again next tick
	}
	d.stamp = stamp
	hash = sha256.Sum256(data)
	return hash, !d.exists || hash != d.hash
}
