package main

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"unicode"
)

// Everything here treats its input as untrusted document content: nothing may
// reach a UNC or device path (that would send NTLM credentials) or run a file.

type linkKind int

const (
	linkNone     linkKind = iota // a pure #fragment
	linkBrowser                  // http, https, mailto
	linkMarkdown                 // open in a new Meadow
	linkReveal                   // show in the file manager
)

var (
	schemeRe = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9+.-]+:`) // 2+ letters: not a drive

	errRefused = errors.New("This link was blocked for safety.")
	errUnsaved = errors.New("Save this document first: the link is relative to its folder.")
)

func hasControl(s string) bool { return strings.IndexFunc(s, unicode.IsControl) >= 0 }

// localRef turns a path or file: URL from a document into a decoded path with
// no query or fragment. resolveLocal, one per system, then makes it absolute.
func localRef(ref string) (path string, isURL bool, err error) {
	isURL = len(ref) >= 5 && strings.EqualFold(ref[:5], "file:")
	if isURL {
		ref = ref[5:]
		if rest, ok := strings.CutPrefix(ref, "//"); ok {
			host, path, _ := strings.Cut(rest, "/")
			if host != "" && !strings.EqualFold(host, "localhost") {
				return "", isURL, errRefused
			}
			ref = "/" + path
		}
	}
	if strings.HasPrefix(ref, `\?`) { // \??\ is an NT path, not a query string
		return "", isURL, errRefused
	}
	if i := strings.IndexAny(ref, "#?"); i >= 0 {
		ref = ref[:i]
	}
	if dec, err := url.PathUnescape(ref); err == nil {
		ref = dec
	}
	if ref == "" || hasControl(ref) {
		return "", isURL, errRefused
	}
	return ref, isURL, nil
}

func isMarkdown(path string) bool {
	ext := filepath.Ext(path)
	return strings.EqualFold(ext, ".md") || strings.EqualFold(ext, ".markdown")
}

// classifyLink decides what clicking href may do and returns the URL or path.
func classifyLink(href, docDir string) (linkKind, string, error) {
	href = strings.TrimSpace(href)
	if href == "" || strings.HasPrefix(href, "#") {
		return linkNone, "", nil
	}
	if hasControl(href) {
		return linkNone, "", errRefused
	}
	if scheme := strings.ToLower(schemeRe.FindString(href)); scheme != "" && scheme != "file:" {
		u, err := url.Parse(href)
		if err != nil {
			return linkNone, "", errRefused
		}
		switch {
		case (scheme == "http:" || scheme == "https:") && u.Host != "" && !strings.Contains(u.Host, `\`):
		case scheme == "mailto:" && u.Opaque != "":
		default:
			return linkNone, "", errRefused
		}
		return linkBrowser, u.String(), nil
	}
	path, err := resolveLocal(href, docDir)
	if err != nil {
		return linkNone, "", err
	}
	fi, err := os.Stat(path)
	if err != nil {
		return linkNone, "", fmt.Errorf("File not found: %s", path)
	}
	if fi.Mode().IsRegular() && isMarkdown(path) {
		return linkMarkdown, path, nil
	}
	return linkReveal, path, nil
}
