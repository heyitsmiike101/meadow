package main

import (
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

func lock(t *testing.T, path string, share uint32) windows.Handle {
	t.Helper()
	p, _ := windows.UTF16PtrFromString(path)
	h, err := windows.CreateFile(p, windows.GENERIC_READ, share, nil, windows.OPEN_EXISTING, windows.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		t.Fatal(err)
	}
	return h
}

func TestLockedFile(t *testing.T) {
	t.Parallel()
	d, _ := openTemp(t, "keep")

	h := lock(t, d.path, windows.FILE_SHARE_READ) // nobody else may write
	r := d.save("new", false)
	windows.CloseHandle(h)
	if r.OK || !strings.Contains(r.Error, d.recovery) || read(t, d.path) != "keep" {
		t.Fatalf("%+v", r)
	}
	if read(t, d.recovery) != "new" {
		t.Fatal("recovery content")
	}

	// A short lock is ridden out.
	h = lock(t, d.path, windows.FILE_SHARE_READ)
	go func() {
		time.Sleep(150 * time.Millisecond)
		windows.CloseHandle(h)
	}()
	wantOK(t, d.save("new", false))
	if recoveries(t, d) != 0 {
		t.Fatal("recovery not removed after success")
	}
}
