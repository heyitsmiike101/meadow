package main

import (
	"path/filepath"
	"regexp"
	"strings"
)

var (
	driveRe  = regexp.MustCompile(`^[A-Za-z]:`)
	reserved = regexp.MustCompile(`(?i)^(con|prn|aux|nul|conin\$|conout\$|clock\$|com[0-9¹²³]|lpt[0-9¹²³])\s*(\.|$)`)
)

// resolveLocal turns a relative path, absolute drive path or file: URL from a
// document into a clean Windows path. docDir is the document's folder.
func resolveLocal(ref, docDir string) (string, error) {
	ref, isURL, err := localRef(ref)
	if err != nil {
		return "", err
	}
	ref = strings.ReplaceAll(ref, "/", `\`)
	if isURL {
		ref = strings.TrimPrefix(ref, `\`)
		if !driveRe.MatchString(ref) {
			return "", errRefused
		}
	}
	if strings.HasPrefix(ref, `\\`) || strings.HasPrefix(ref, `\??`) || strings.ContainsAny(ref, `<>"|?*`) {
		return "", errRefused
	}
	var full string
	switch {
	case driveRe.MatchString(ref):
		if len(ref) < 3 || ref[2] != '\\' || strings.Contains(ref[2:], ":") {
			return "", errRefused
		}
		full = filepath.Clean(ref)
	case strings.Contains(ref, ":"): // alternate data stream
		return "", errRefused
	case docDir == "":
		return "", errUnsaved
	case strings.HasPrefix(ref, `\`):
		full = filepath.Clean(filepath.VolumeName(docDir) + ref)
	default:
		full = filepath.Join(docDir, ref)
	}
	vol := filepath.VolumeName(full)
	// A network or device volume is allowed only if the document is already on it.
	if strings.HasPrefix(vol, `\\`) && !strings.EqualFold(vol, filepath.VolumeName(docDir)) {
		return "", errRefused
	}
	for part := range strings.SplitSeq(strings.TrimPrefix(full[len(vol):], `\`), `\`) {
		// Windows drops trailing dots and spaces, which would disguise the real name.
		if reserved.MatchString(part) || strings.TrimRight(part, ". ") != part {
			return "", errRefused
		}
	}
	return full, nil
}
