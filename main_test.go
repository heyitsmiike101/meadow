package main

import (
	"os"
	"testing"
)

// TestMain keeps every test away from the real data folder (both systems).
func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "meadow-test-*")
	if err != nil {
		panic(err)
	}
	os.Setenv("LOCALAPPDATA", dir)
	os.Setenv("MEADOW_DATA_DIR", dir)
	code := m.Run()
	os.RemoveAll(dir)
	os.Exit(code)
}
