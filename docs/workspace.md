# Workspace: tiling, tabs and notes

The Workspace (`/workspace` in the app, **Today → Workspace**) is a grid of
horizontally scrolling rows. Each row holds columns; each column holds vertically
stacked windows; each window holds tabs.

## Windows and tabs

- **Focus** a window with the arrow keys (or click it). Plain arrows are ignored
  while you are inside a tile such as a PDF or chat, so they keep their normal
  scrolling/caret behaviour there.
- **Merge** the focused window into the nearest one with **Alt+M**. This is the
  only shortcut that creates a tabbed window.
- **Split** the focused tab back out with **Alt+Shift+S**.
- **Swap** the focused window with its neighbour with **Ctrl+Alt+Left/Right**
  (one column per press) or **Ctrl+Alt+Up/Down** (within the column). Swapping
  never merges tabs.
- **Close** the focused window with **Ctrl+Alt+W**. An unsaved note gets an
  in-app name + subject dialog first.

The app uses only modifiers a browser/Electron app can receive reliably:
Ctrl/⌘, Alt, Shift and the arrow keys. The table shows the app bindings — no
OS-level meta key is involved.

| What you want to do | Binding |
|---|---|
| Change focus | Arrows |
| Move/swap whole windows (tabs stay together) | Ctrl+Alt+Arrows |
| Cycle window size: current → half → fullscreen | Ctrl+Alt+S |
| Turn a top/bottom stack into left/right tiling | Ctrl+Alt+Left / Ctrl+Alt+Right |
| Move a vertical stack side by side (explicit) | Alt+Shift+Right |
| Resize (quarter → half → full) | Ctrl+Shift+Arrows |
| Toggle fullscreen | Ctrl+Alt+F |
| Merge into nearest (make a tab) | Alt+M |
| Split tab out | Alt+Shift+S |
| Quarter presets | Ctrl+Alt+1..4 |
| Close window | Ctrl+Alt+W |
| Shortcut cheat sheet | ? |

## Scaling and position

- **Ctrl+Alt+1 / 2 / 3 / 4** tile the focused window into the top-left,
  top-right, bottom-left or bottom-right quarter of the real layout. It does
  not float a pane over the existing windows — other quarters remain tiled and
  can be quartered and moved too.
- **Ctrl+Alt+Arrows** move a quartered window to the adjacent quarter.
- **Alt+Shift+Q** restores the layout from before quartering.
- **Ctrl+Shift+Arrows** grow one step: quarter → half → full. The arrow picks
  the side the grown pane hugs. It does nothing while the window is tabbed.
- **Ctrl+Alt+F** toggles fullscreen; **Esc** exits it.

Column dividers can also be dragged. Once you drag a divider, that exact width
is kept and the strip scrolls instead of stretching columns to fill the window.

## Notes

- A new note is a local draft until you save it; nothing is written to disk
  while you type.
- Closing or pressing Ctrl+S opens an in-app dialog asking for a name and
  subject. Browser prompts are never used.
- Saved notes are plain Markdown files in `<data dir>/notes/`, with the subject
  stored in YAML frontmatter. A note shared by several topics appears once in
  the Files panel.
- The Files panel starts with subjects collapsed; click a subject to load its
  files. Topic branches are not shown there — topics are managed from Subjects.
- The editor supports a raw-source mode, wiki links `[[Name]]`, backlinks,
  templates, attachments and a small version history.

See [Keyboard shortcuts](keyboard.md) for the full registry, rebinding and
cheat-sheet instructions.
