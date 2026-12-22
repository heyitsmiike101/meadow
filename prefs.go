package main

import (
	"encoding/json"
	"os"
	"path/filepath"
)

const (
	defaultWidth, defaultHeight = 1000, 800
	minWidth, minHeight         = 420, 320
)

const minSidebar, maxSidebar, defaultSidebar = 180, 500, 240

// Prefs is the remembered window and sidebar state.
type Prefs struct {
	Width     int  `json:"width"`
	Height    int  `json:"height"`
	Maximised bool `json:"maximised"`

	SidebarOpen  bool   `json:"sidebarOpen"`
	SidebarWidth int    `json:"sidebarWidth"`
	SidebarRoot  string `json:"sidebarRoot"`
}

func (p Prefs) normalised() Prefs {
	if p.Width < minWidth || p.Width > 16000 {
		p.Width = defaultWidth
	}
	if p.Height < minHeight || p.Height > 16000 {
		p.Height = defaultHeight
	}
	if p.SidebarWidth == 0 {
		p.SidebarWidth = defaultSidebar
	}
	p.SidebarWidth = min(max(p.SidebarWidth, minSidebar), maxSidebar)
	return p
}

func loadPrefs(dataDir string) Prefs {
	var p Prefs
	if data, err := os.ReadFile(filepath.Join(dataDir, "prefs.json")); err == nil {
		if json.Unmarshal(data, &p) != nil {
			p = Prefs{}
		}
	}
	return p.normalised()
}

// savePrefs replaces the file atomically: several windows may write it.
func savePrefs(dataDir string, p Prefs) error {
	data, err := json.Marshal(p.normalised())
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dataDir, "prefs-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.Write(data)
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return os.Rename(tmp.Name(), filepath.Join(dataDir, "prefs.json"))
}
