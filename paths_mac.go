package main

import (
	"path"
	"strings"
)

// The macOS path rules. They only handle strings, so their tests run anywhere.

// Places that are devices, or that reach another machine or volume just by
// being looked at (/net and /Network mount on access).
var macBlocked = []string{"/dev", "/net", "/Network", "/.vol", "/System/Volumes"}

// resolveMac turns a relative path, absolute path or file: URL from a document
// into a clean path. docDir is the document's folder. "~" is not expanded.
func resolveMac(ref, docDir string) (string, error) {
	ref, isURL, err := localRef(ref)
	if err != nil {
		return "", err
	}
	// "//host/share" is a network or web address, not a local path.
	if strings.HasPrefix(ref, "//") || isURL && !strings.HasPrefix(ref, "/") {
		return "", errRefused
	}
	var full string
	switch {
	case strings.HasPrefix(ref, "/"):
		full = path.Clean(ref)
	case docDir == "":
		return "", errUnsaved
	default:
		full = path.Join(docDir, ref)
	}
	for _, dir := range macBlocked {
		if macUnder(full, dir) && !macUnder(docDir, dir) {
			return "", errRefused
		}
	}
	// Another volume is allowed only if the document is already on it.
	if vol := macVolume(full); vol != "" && !strings.EqualFold(vol, macVolume(docDir)) {
		return "", errRefused
	}
	return full, nil
}

// macUnder ignores case, as the usual macOS volume does.
func macUnder(p, dir string) bool {
	return len(p) >= len(dir) && strings.EqualFold(p[:len(dir)], dir) &&
		(len(p) == len(dir) || p[len(dir)] == '/')
}

// macVolume is the name in /Volumes/<name>/..., or "".
func macVolume(p string) string {
	if !macUnder(p, "/Volumes") || len(p) <= len("/Volumes/") {
		return ""
	}
	name, _, _ := strings.Cut(p[len("/Volumes/"):], "/")
	return name
}

// appBundle is the .app folder that holds exe, or "".
func appBundle(exe string) string {
	bundle, ok := strings.CutSuffix(path.Dir(exe), "/Contents/MacOS")
	if !ok || !strings.HasSuffix(bundle, ".app") {
		return ""
	}
	return bundle
}

// spawnCommand starts another Meadow on file: through the system for an app
// bundle, else the executable itself.
func spawnCommand(exe, file string) (string, []string) {
	if bundle := appBundle(exe); bundle != "" {
		return "/usr/bin/open", []string{"-n", "-a", bundle, "--args", file}
	}
	return exe, []string{file}
}
