package main

import (
	"cmp"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"syscall"

	"github.com/wailsapp/wails/v2/pkg/options"
	wo "github.com/wailsapp/wails/v2/pkg/options/windows"
	wr "github.com/wailsapp/wails/v2/pkg/runtime"
	"golang.org/x/sys/windows"
)

// dataDir is the only place Meadow writes besides the documents themselves.
func dataDir() string {
	base := os.Getenv("LOCALAPPDATA")
	if base == "" {
		base, _ = os.UserCacheDir()
	}
	if base == "" {
		base = os.TempDir()
	}
	return filepath.Join(base, "Meadow")
}

// instanceID names the running window that later launches hand their file to.
// The environment variable MEADOW_INSTANCE replaces it, so that a test run with
// its own data folder never talks to an installed copy.
const instanceID = "meadow-7f3c2a91-5d0e-4b8a-9c61-2e4f8a1b6d35"

// ASFW_ANY: the new launch may bring a window forward, the running one may not.
var allowForeground = windows.NewLazySystemDLL("user32.dll").NewProc("AllowSetForegroundWindow")

// platformOptions adds what only Windows has to the window options.
func platformOptions(o *options.App, app *App) {
	bg := wo.RGB(0x0f, 0x10, 0x12)
	fg, dim, border := wo.RGB(0xe6, 0xe6, 0xe6), wo.RGB(0x8a, 0x8a, 0x8a), wo.RGB(0x1a, 0x1b, 0x1f)
	if !slices.Contains(os.Args[1:], newWindowFlag) {
		_, _, _ = allowForeground.Call(uintptr(^uint32(0)))
		o.SingleInstanceLock = &options.SingleInstanceLock{
			UniqueId: cmp.Or(os.Getenv("MEADOW_INSTANCE"), instanceID),
			OnSecondInstanceLaunch: func(d options.SecondInstanceData) {
				app.secondLaunch(d.Args, d.WorkingDirectory)
			},
		}
	}
	o.Windows = &wo.Options{
		WebviewUserDataPath:  filepath.Join(app.dataDir, "WebView2"),
		Theme:                wo.Dark,
		IsZoomControlEnabled: true,
		// Text needs no GPU, and its process reserves about 85 MB.
		WebviewGpuIsDisabled: true,
		CustomTheme: &wo.ThemeSettings{
			DarkModeTitleBar: bg, DarkModeTitleBarInactive: bg,
			DarkModeTitleText: fg, DarkModeTitleTextInactive: dim,
			DarkModeBorder: border, DarkModeBorderInactive: border,
			LightModeTitleBar: bg, LightModeTitleBarInactive: bg,
			LightModeTitleText: fg, LightModeTitleTextInactive: dim,
			LightModeBorder: border, LightModeBorderInactive: border,
		},
	}
}

func fileFilters() []wr.FileFilter {
	return []wr.FileFilter{
		{DisplayName: "Markdown (*.md;*.markdown)", Pattern: "*.md;*.markdown"},
		{DisplayName: "All files (*.*)", Pattern: "*.*"},
	}
}

// entryInfo reports whether a listed entry is hidden, and whether it is a folder.
func entryInfo(_ string, info os.FileInfo) (hidden, dir bool) {
	// The attributes, not the mode bits: junctions and cloud (OneDrive)
	// folders are reparse points that Go does not report as directories.
	w, ok := info.Sys().(*syscall.Win32FileAttributeData)
	if !ok {
		return false, info.IsDir()
	}
	return w.FileAttributes&(syscall.FILE_ATTRIBUTE_HIDDEN|syscall.FILE_ATTRIBUTE_SYSTEM) != 0,
		w.FileAttributes&syscall.FILE_ATTRIBUTE_DIRECTORY != 0
}

func isSharingViolation(err error) bool {
	return errors.Is(err, windows.ERROR_SHARING_VIOLATION) ||
		errors.Is(err, windows.ERROR_LOCK_VIOLATION) ||
		errors.Is(err, windows.ERROR_USER_MAPPED_FILE)
}

// openInBrowser hands an already validated http, https or mailto URL to Windows.
func openInBrowser(url string) error {
	verb, _ := windows.UTF16PtrFromString("open")
	target, err := windows.UTF16PtrFromString(url)
	if err != nil {
		return err
	}
	return windows.ShellExecute(0, verb, target, nil, nil, windows.SW_SHOWNORMAL)
}

// revealFile selects the file without opening it. Windows paths cannot
// contain quotes, so quoting the path is enough.
func revealFile(path string) error {
	explorer := filepath.Join(os.Getenv("SystemRoot"), "explorer.exe")
	cmd := exec.Command(explorer)
	cmd.SysProcAttr = &syscall.SysProcAttr{CmdLine: `explorer.exe /select,"` + path + `"`}
	return start(cmd)
}

// spawnWindow opens path ("" for a blank document) in a new Meadow process.
func spawnWindow(path string) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	args := []string{newWindowFlag}
	if path != "" {
		args = append(args, path)
	}
	return start(exec.Command(exe, args...))
}

func showFatal(message string) {
	text, _ := windows.UTF16PtrFromString(message)
	title, _ := windows.UTF16PtrFromString("Meadow")
	_, _ = windows.MessageBox(0, text, title, windows.MB_ICONERROR)
}

func start(cmd *exec.Cmd) error {
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}
