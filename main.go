// Meadow opens one markdown file, lets you edit it, and saves it in place.
package main

import (
	"context"
	"embed"
	"os"
	"path/filepath"
	"strings"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
)

//go:embed all:frontend/dist
var assets embed.FS

// newWindowFlag keeps a launch from handing its file to the running window.
const newWindowFlag = "--new-window"

// argPath returns the absolute path of the file named on the command line.
func argPath(args []string) string { return launchPath(args[min(1, len(args)):], "") }

// launchPath is the file named by a launch's arguments, or "". dir is that
// launch's working directory, "" for our own. macOS adds a -psn_ process number
// to apps it launches; that is not a file.
func launchPath(args []string, dir string) string {
	for _, arg := range args {
		if arg == "" || arg == newWindowFlag || strings.HasPrefix(arg, "-psn_") {
			continue
		}
		if dir != "" && !filepath.IsAbs(arg) {
			vol := filepath.VolumeName(arg)
			switch rest := arg[len(vol):]; {
			case vol == "" && rest != "" && os.IsPathSeparator(rest[0]): // \x: the root of dir's drive
				arg = filepath.VolumeName(dir) + rest
			case vol == "":
				arg = filepath.Join(dir, arg)
			case strings.EqualFold(vol, filepath.VolumeName(dir)): // C:x
				arg = filepath.Join(dir, rest)
			}
		}
		abs, err := filepath.Abs(arg)
		if err != nil {
			return arg
		}
		return abs
	}
	return ""
}

func windowOptions(app *App, path string) *options.App {
	prefs := loadPrefs(app.dataDir)
	state := options.Normal
	if prefs.Maximised {
		state = options.Maximised
	}
	o := &options.App{
		Title:            windowTitle(path),
		Width:            prefs.Width,
		Height:           prefs.Height,
		MinWidth:         minWidth,
		MinHeight:        minHeight,
		WindowStartState: state,
		BackgroundColour: options.NewRGB(0x0f, 0x10, 0x12),
		AssetServer:      &assetserver.Options{Assets: assets, Handler: assetHandler(app.docDir)},
		OnStartup:        app.startup,
		OnBeforeClose:    func(context.Context) bool { return app.beforeClose() },
		Bind:             []any{app},
		// Keeps spelling suggestions and copy/paste on right click.
		EnableDefaultContextMenu: true,
		// A file dropped on the window must not navigate away from the editor.
		DragAndDrop: &options.DragAndDrop{DisableWebViewDrop: true},
	}
	platformOptions(o, app) // system_windows.go, system_darwin.go
	return o
}

func main() {
	path := argPath(os.Args)
	app := newApp(dataDir(), path)
	if err := wails.Run(windowOptions(app, path)); err != nil {
		showFatal("Meadow could not start: " + err.Error())
		os.Exit(1)
	}
}
