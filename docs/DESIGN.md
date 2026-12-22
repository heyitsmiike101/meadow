# Meadow: design

Small Windows and macOS app that opens a `.md` file fully formatted, edits it in place, autosaves, closes.
One file per window at a time, one process per window. Optional folder sidebar. No vault, no files written beside the document.

Stack: Go 1.27 + Wails v2.17.4 (the system's own web view: WebView2 on Windows, WKWebView on macOS; nothing bundled), vanilla JS + TipTap 3 bundled by esbuild into `frontend/dist`.

## Rule 1: never damage a file
- Opening and closing without editing writes nothing (not even mtime).
- An edit changes only the block edited. Every untouched block is written back byte for byte.
- BOM, encoding, line endings (CRLF/LF/mixed) and the final newline are kept.
- Save is in place (keeps permissions, links and a sync tool's identity for the file). Before the write, the new content goes to
  `recovery/` in the data folder, removed after a good write. Nothing is ever left beside the document.
- Before each write the file is compared with the content last loaded or saved. If someone else changed it, do not write: report a conflict.

## Go <-> JS (Wails bindings on struct `App`, package main)
- `GetInitial() Doc`  Doc = {path, name, dir, text, readOnly, error, isNew}. `text` always uses \n and has no BOM. path "" = blank document.
- `Save(text string, force bool) SaveResult`  {ok, conflict, error}. Go reapplies BOM/encoding/EOL.
- `SaveAs(text string) Doc`  native dialog, .md default. `OpenDialog() void` picks a file and opens it in a new Meadow process, or in this window if it is blank and untouched (then emits `doc:replaced` with Doc).
- `Reload() Doc`  re-read from disk.
- `OpenLink(href string) string`  returns error text or "". http/https/mailto go to the default browser; relative or file .md/.markdown links open a new Meadow window; any other existing local file is only revealed in Explorer or Finder, never executed; everything else refused.
- `GetPrefs() Prefs` / `SetPrefs(Prefs)`  {width, height, maximised}, one JSON in the data folder.
- `SetDirty(bool)`; `ConfirmClose()` = JS has flushed, quit now; `CancelClose()` = the close was abandoned.
- Events Go->JS: `doc:external` (disk content changed, file watched by 1 s mtime+size poll, then hash compare), `app:closing` (JS must flush then call ConfirmClose; Go shows a native "close anyway?" dialog if no answer in 5 s or a save fails).
  `menu` (macOS File menu: `open`, `save`, `saveAs`).
- Data folder: `%LOCALAPPDATA%\Meadow` on Windows, `~/Library/Application Support/Meadow` on macOS.
- Mermaid: `/mermaid.js` is `frontend/vendor/mermaid.min.js.gz` (the npm package's `dist/mermaid.min.js`), unpacked on request. The page asks for it only when a diagram comes on screen. `src/ui/diagram.js`: the block stays an ordinary code block; the drawing sits in a shadow root and never reaches the document; the code shows while the caret is in it. Strict mode: no scripts, no click handlers.
- Local images: `/local-image?src=<urlencoded src>` resolved against the document's folder; image extensions only (png jpg jpeg gif webp bmp svg ico avif), served with nosniff and a CSP that disables scripts.

## Markdown engine (`frontend/src/md/`, no DOM needed, runs in node)
- `schema.js` exports the ProseMirror `schema` pieces / TipTap `extensions`.
- `engine.js` exports `createEngine(schema)` -> `{ parse(text) -> {doc}, serialize(doc) -> text }`.
- parse uses markdown-it token line maps and stores each top-level block's exact source (including the blank lines after it) in a WeakMap keyed by the immutable ProseMirror node. serialize emits stored source for untouched nodes and generates markdown only for changed ones. Nested the same way inside a changed list (untouched items) and a changed table (untouched rows).
- A generated block is first written with no escaping and re-parsed; if it does not give the same node, the escaped form is used.
- Anything the editor cannot model (frontmatter, HTML blocks, reference definitions, footnote definitions, math blocks, and any uncovered lines) is a `rawBlock` holding its exact text, editable as plain text. Inline HTML is text with a `rawInline` mark. HTML is never rendered.

## Look (`frontend/src/ui/`, `frontend/index.html`, `frontend/build.mjs`)
- Dark only, green accent `#1db954`; colour tokens in `app.css` `:root`.
- `frontend/build.mjs` bundles `src/ui/main.js` + css with esbuild to `frontend/dist/`. No CDN, no inline script; strict CSP.

## Folder sidebar
- A file tree on the left: collapsible, resizable, collapsed on first run, then remembered (open, width, root) in prefs.json. Nothing is ever written in the browsed folders.
- Root: the remembered folder if it still exists, else the open file's folder. Header: folder name, up-to-parent, choose folder, refresh, collapse.
- Shows folders and .md/.markdown files; skips names starting with "." , `node_modules`, hidden/system entries. Folders first, natural case-insensitive order. Loaded lazily, one folder at a time.
- Click opens the file in this window after the current document is saved; if that save fails or conflicts, or a blank document has text, stay and use the existing conflict/save question. Ctrl+click or middle click opens a new window.
- The open file is highlighted, and revealed when it lies under the root.
- Bindings: `ListDir(path) {path, name, parent, entries:[{name, path, dir}], error}`; `PickFolder(start) string`; `OpenFile(path) Doc` (md only; switches the window's document; on error the current document stays); `OpenWindow(path) string`. Prefs gain `{sidebarOpen, sidebarWidth, sidebarRoot}`.

## Windows and macOS
- Code that differs is in `system_windows.go` / `system_darwin.go` and `links_windows.go` / `paths_mac.go`. The macOS
  path rules only handle strings, so their tests run on any system.
- Path rules (links and images): no control characters, no network paths, no other volume or share than the
  document's. Windows also refuses device and reserved names and alternate streams; macOS refuses `/dev`, `/net`,
  `/Network`, `/.vol`, `/System/Volumes` and `/Volumes/<other>`. `~` is never expanded.
- macOS sends a double-clicked file to the running app as an event (`openFromSystem`). Before the frontend is ready
  it becomes the first document; a blank untouched window takes it; otherwise a new process opens it.
- macOS shortcuts use Cmd, except block types: Control+Shift+number, because Cmd+Shift+3, 4 and 5 take screenshots.
- A new window is `open -n -a Meadow.app --args <path>`, or the executable outside a bundle.
