package main

import (
	"os"
	"path/filepath"
	"slices"
	"time"
)

// The folder tree behind the map. It reads directory listings only, never a
// file's content (cloud files must not be downloaded), and takes no document lock.

const (
	scanFiles = 20000
	scanDepth = 24
	scanTime  = 5 * time.Second
)

// Node is a folder or a markdown file of a Tree.
type Node struct {
	N string  `json:"n"`
	M int64   `json:"m,omitempty"` // files: last change, unix seconds
	C []*Node `json:"c,omitzero"`  // folders, even when empty; nil for files
}

// Tree is every markdown file below a folder.
type Tree struct {
	Path      string `json:"path"`
	Name      string `json:"name"`
	Error     string `json:"error"`
	Truncated bool   `json:"truncated"`
	Folders   int    `json:"folders"`
	Files     int    `json:"files"`
	Tree      *Node  `json:"tree"`
}

// ScanTree lists root and everything below it that the sidebar would show,
// leaving out folders that hold no markdown.
func (a *App) ScanTree(root string) Tree { return scanTree(root, scanFiles, scanDepth, scanTime) }

type scanner struct {
	out             Tree
	maxFiles, depth int
	deadline        time.Time
}

func scanTree(root string, maxFiles, maxDepth int, limit time.Duration) Tree {
	s := &scanner{out: Tree{Tree: &Node{C: []*Node{}}}, maxFiles: maxFiles, depth: maxDepth, deadline: time.Now().Add(limit)}
	if root == "" || !filepath.IsAbs(root) {
		s.out.Error = "No folder."
		return s.out
	}
	root = filepath.Clean(root)
	s.out.Path, s.out.Name = root, filepath.Base(root)
	if filepath.Dir(root) == root {
		s.out.Name = root // a drive or share root
	}
	s.out.Tree.N = s.out.Name
	info, err := os.Stat(root)
	var list []listedEntry
	if err == nil {
		list, err = folderEntries(root)
	}
	if err != nil {
		s.out.Error = "Cannot read this folder."
		return s.out
	}
	s.walk(s.out.Tree, list, []os.FileInfo{info})
	return s.out
}

// walk fills node from list. above holds the folder and its ancestors: an entry
// that is one of them again (a link or junction back up) is not followed.
func (s *scanner) walk(node *Node, list []listedEntry, above []os.FileInfo) {
	for _, e := range list {
		if time.Now().After(s.deadline) {
			s.out.Truncated = true
			return
		}
		if !e.Dir {
			if s.out.Files >= s.maxFiles {
				s.out.Truncated = true
				return
			}
			s.out.Files++
			node.C = append(node.C, &Node{N: e.Name, M: e.info.ModTime().Unix()})
			continue
		}
		info, err := os.Stat(e.Path)
		if err != nil || slices.ContainsFunc(above, func(up os.FileInfo) bool { return os.SameFile(up, info) }) {
			continue
		}
		if len(above) > s.depth {
			s.out.Truncated = true
			continue
		}
		below, err := folderEntries(e.Path)
		if err != nil {
			continue
		}
		child := &Node{N: e.Name, C: []*Node{}}
		s.walk(child, below, append(above, info))
		if len(child.C) > 0 {
			s.out.Folders++
			node.C = append(node.C, child)
		}
	}
}
