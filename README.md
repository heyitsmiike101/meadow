# Meadow

A small markdown editor for Windows and macOS. Open a `.md` file, see it fully formatted, edit it in place; it saves
itself. Dark, with a green accent. No vault and no files added beside your documents. It uses the web view built into
the system, so nothing else is bundled.

## What it does
- Formatted view by default, with toolbar, `/` block menu, to-do lists, tables and code blocks. Raw view edits the file
  text directly.
- Mermaid diagrams (```` ```mermaid ````) show as drawings. Double-click, right-click or **Edit** opens the code above a live
  drawing; `/mermaid` adds one.
- Autosaves about a second after you stop typing. Only the blocks you change are rewritten; encoding, BOM and line
  endings are kept. Opening and closing a file writes nothing.
- If another program changes the file, it reloads it, or asks which version to keep when you have unsaved edits.
- Tabs, and a left/right split. A click in the sidebar shows a file in a preview tab (italic); double-click or edit to keep
  it. Drag a file or tab to either side to split, or right-click it. A dot on a tab means not saved yet.
- Folder sidebar (collapsed on first run): folders and markdown files. Ctrl/Cmd+click opens a new window.
- Folder map: click the folder name at the top of the sidebar to see the whole folder and pick a file.
- Links open with Ctrl/Cmd+click. HTML in a document is shown as text, never rendered.

## Windows
Build first (needs Go 1.27 and Node 24), then in a normal PowerShell window:

    pwsh -File scripts\build.ps1              # -> build\bin\Meadow.exe
    pwsh -File installer\install.ps1          # add -WhatIf to preview
    pwsh -File installer\uninstall.ps1

Per user, no admin. Installs to `%LOCALAPPDATA%\Programs\Meadow`, adds a Start menu shortcut, "Open with Meadow" on
the right-click menu (under "Show more options" on Windows 11) and Meadow in "Open with". Close Meadow before
reinstalling. To make it the default: right-click a `.md` file > **Open with** > **Choose another app** > **Meadow** >
**Always**.

## macOS
Needs macOS 13 or later, Go 1.27, Node 24 and the Xcode command line tools (`xcode-select --install`), with `go` and
`node` on `PATH`.

    bash scripts/build-mac.sh                  # -> build/bin/Meadow.app (--universal adds Intel)
    bash installer/install-mac.sh              # -> ~/Applications/Meadow.app, no sudo
    bash installer/uninstall-mac.sh

The app is signed ad hoc, for the Mac that built it. macOS may ask once to let Meadow into Desktop, Documents or
Downloads. To make it the default: select a `.md` file in Finder > **Get Info** > **Open with** > **Meadow** >
**Change All**.

To test on a Mac: `go test ./...`, then in `frontend` `npm ci && npm test`. In the app, check: double-click a `.md`
file (app closed, and already open); Cmd+C, V, X, A, Z; Cmd+O, N, S, Shift+S, W, Q and the File menu (each acts once);
drag a tab and a sidebar file to either side;
close with unsaved typing; Control+Shift+4 for a to-do; Cmd+click a link; the folder sidebar; Copy on a code block.

## Shortcuts
| Windows | macOS | Action |
|---|---|---|
| Ctrl+O / Ctrl+S / Ctrl+Shift+S | Cmd+O / Cmd+S / Cmd+Shift+S | Open / save now / save as |
| Ctrl+Shift+E | Cmd+Shift+E | Show or hide the folder sidebar |
| Ctrl+N | Cmd+N | New document |
| Ctrl+W | Cmd+W | Close the tab; with none open, the window |
| Ctrl+Tab / Ctrl+Shift+Tab | Control+Tab / Control+Shift+Tab | Next / previous tab |
| Ctrl+\\ | Cmd+\\ | Move the tab to the other side |
| Ctrl+1 / Ctrl+2 | Cmd+1 / Cmd+2 | Go to the left / right side |
| Ctrl+Shift+M | Cmd+Shift+M | Folder map |
| Ctrl+F, then Enter / Shift+Enter | Cmd+F | Find, next / previous |
| Ctrl+/ | Cmd+/ | Formatted / raw |
| Ctrl+B / I / Shift+X / E | Cmd+B / I / Shift+X / E | Bold / italic / strikethrough / inline code |
| Ctrl+K | Cmd+K | Link |
| Ctrl+Shift+0 to 8 | Control+Shift+0 to 8 | Paragraph, H1, H2, H3, to-do, bullets, numbers, quote, code block |
| Ctrl+D | Cmd+D | Duplicate block |
| Alt+Shift+Up / Down | Option+Shift+Up / Down | Move block |

## If a save fails
The unsaved text is in `recovery` inside `%LOCALAPPDATA%\Meadow` (Windows) or `~/Library/Application Support/Meadow`
(macOS).

## Tests
    pwsh -File scripts\test.ps1               # vet, Go, engine and UI tests (Edge); -Corpus <folder> adds a read-only sweep
    git config core.hooksPath .githooks       # once per clone: pre-commit checks

`UI_BROWSER=webkit` runs the UI tests on Playwright's WebKit, if installed. On Windows, the real app can be driven with
`node scripts/build-e2e.mjs`, then in `frontend` `node test/app.e2e.mjs <folder of copied .md files>`; it edits them,
so give it copies. `installer\check.ps1` shows which app opens `.md`. The design is in [docs/DESIGN.md](docs/DESIGN.md).

## Licence
MIT ([LICENSE](LICENSE)). Bundled software: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
