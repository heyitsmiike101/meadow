package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"

	"github.com/wailsapp/wails/v2/pkg/menu"
	"github.com/wailsapp/wails/v2/pkg/menu/keys"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/mac"
	wr "github.com/wailsapp/wails/v2/pkg/runtime"
)

const ufHidden = 0x8000 // UF_HIDDEN, chflags hidden

// dataDir is the only place Meadow writes besides the documents themselves:
// ~/Library/Application Support/Meadow. Tests redirect it.
func dataDir() string {
	if dir := os.Getenv("MEADOW_DATA_DIR"); dir != "" {
		return dir
	}
	base, err := os.UserConfigDir()
	if err != nil {
		base = os.TempDir()
	}
	return filepath.Join(base, "Meadow")
}

// platformOptions adds what only macOS has to the window options.
func platformOptions(o *options.App, app *App) {
	o.Menu = macMenu(app)
	o.Mac = &mac.Options{
		Appearance: mac.NSAppearanceNameDarkAqua,
		TitleBar:   mac.TitleBarDefault(),
		About:      &mac.AboutInfo{Title: "Meadow", Message: "Markdown editor"},
		OnFileOpen: app.openFromSystem,
	}
	// Wails opens the window with this size for the page, but reports, and so we save, the size with
	// the title bar. Without this the window would grow by a title bar at every start.
	o.OnStartup = func(ctx context.Context) {
		if o.WindowStartState == options.Normal {
			wr.WindowSetSize(ctx, o.Width, o.Height)
		}
		app.startup(ctx)
	}
}

// macMenu: without an Edit menu, Cmd+C, V, X, A and Z do nothing in WKWebView.
// The page sees File's keys first and keeps them; the frontend also ignores a
// menu event for something a key has just done.
func macMenu(app *App) *menu.Menu {
	send := func(name string) menu.Callback {
		return func(*menu.CallbackData) { app.host.emit("menu", name) }
	}
	m := menu.NewMenu()
	m.Append(menu.AppMenu())
	file := m.AddSubmenu("File")
	file.AddText("New", keys.CmdOrCtrl("n"), send("newFile"))
	file.AddText("Open…", keys.CmdOrCtrl("o"), send("open"))
	file.AddText("Save", keys.CmdOrCtrl("s"), send("save"))
	file.AddText("Save As…", keys.Combo("s", keys.CmdOrCtrlKey, keys.ShiftKey), send("saveAs"))
	file.AddSeparator()
	// Closes the tab; the frontend closes the window after the last one.
	file.AddText("Close", keys.CmdOrCtrl("w"), send("closeTab"))
	m.Append(menu.EditMenu())
	return m
}

// fileFilters: none. Wails passes "*.*" to Cocoa as a file type, which is not one.
func fileFilters() []wr.FileFilter { return nil }

// entryInfo reports whether a listed entry is hidden, and whether it is a folder.
// A link to a folder counts as a folder; listing is lazy, so loops are harmless.
func entryInfo(path string, info os.FileInfo) (hidden, dir bool) {
	if st, ok := info.Sys().(*syscall.Stat_t); ok && st.Flags&ufHidden != 0 {
		return true, info.IsDir()
	}
	if info.Mode()&os.ModeSymlink != 0 {
		if target, err := os.Stat(path); err == nil {
			return false, target.IsDir()
		}
	}
	return false, info.IsDir()
}

func isSharingViolation(error) bool { return false }

func resolveLocal(ref, docDir string) (string, error) { return resolveMac(ref, docDir) }

// openInBrowser hands an already validated http, https or mailto URL to macOS.
func openInBrowser(url string) error {
	return start(exec.Command("/usr/bin/open", url))
}

// revealFile selects the file in Finder. -R never opens or launches it.
func revealFile(path string) error {
	return start(exec.Command("/usr/bin/open", "-R", path))
}

// spawnWindow opens path in a new Meadow process.
func spawnWindow(path string) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	name, args := spawnCommand(exe, path)
	if name != exe && exec.Command(name, args...).Run() == nil {
		return nil
	}
	return start(exec.Command(exe, path))
}

// showFatal passes the message as an argument, never as script text.
func showFatal(message string) {
	_ = exec.Command("/usr/bin/osascript",
		"-e", "on run argv",
		"-e", `display alert "Meadow" message (item 1 of argv) as critical`,
		"-e", "end run",
		message).Run()
}

func start(cmd *exec.Cmd) error {
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }() // no zombies
	return nil
}
