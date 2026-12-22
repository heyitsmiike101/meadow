package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestArgPath(t *testing.T) {
	t.Parallel()
	wd, _ := os.Getwd()
	for in, want := range map[string]string{
		"a b é.md":         filepath.Join(wd, "a b é.md"),
		`C:\x\y.md`:        `C:\x\y.md`,
		`\\srv\share\y.md`: `\\srv\share\y.md`,
		"":                 "",
	} {
		if got := argPath([]string{"exe", in}); got != want {
			t.Errorf("%q: %q", in, got)
		}
	}
}
