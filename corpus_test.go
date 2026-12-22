package main

import (
	"bytes"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Read-only check that every .md under MEADOW_CORPUS survives decode→encode.
func TestCorpus(t *testing.T) {
	t.Parallel()
	root := os.Getenv("MEADOW_CORPUS")
	if root == "" {
		t.Skip("set MEADOW_CORPUS to a folder to check its .md files")
	}
	var files []string
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			t.Logf("skipped: %v", err)
			return nil
		}
		if d.IsDir() {
			if d.Name() == ".git" || d.Name() == "node_modules" || strings.EqualFold(d.Name(), "secrets") {
				return filepath.SkipDir
			}
			return nil
		}
		if isMarkdown(path) {
			files = append(files, path)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	stats := make(chan string, len(files))
	t.Run("files", func(t *testing.T) {
		for _, path := range files {
			t.Run(filepath.Base(path), func(t *testing.T) {
				t.Parallel()
				data, err := os.ReadFile(path)
				if err != nil {
					stats <- "unreadable"
					t.Skipf("unreadable: %v", err)
				}
				text, f, ro := Decode(data)
				if ro != "" {
					t.Logf("read-only: %s: %s", path, ro)
					stats <- "read-only"
					return
				}
				out, _, err := Encode(text, f)
				if err != nil || !bytes.Equal(out, data) {
					t.Errorf("%s: differs (%v)", path, err)
				}
				kind := f.Enc.String()
				if f.BOM {
					kind += " BOM"
				}
				if bytes.Contains(data, []byte("\r\n")) {
					kind += " CRLF"
				}
				stats <- kind
			})
		}
	})
	close(stats)
	count := map[string]int{}
	for s := range stats {
		count[s]++
	}
	t.Logf("%d files: %v", len(files), count)
}
