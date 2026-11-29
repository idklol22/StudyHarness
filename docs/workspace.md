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

These mirror common Hyprland keybind meanings; the modifiers differ because the
OS intercepts most `Super` chords before a browser or Electron app sees them.
`Super` means the Windows key on Windows/Linux and Command (⌘) on macOS.

| Hyprland | In-app | Meaning |
|---|---|---|
| Super + Arrows | Arrows | Change focus |
| Super + Ctrl + Arrows | Ctrl+Alt+Arrows | Move/swap active window |
| Super + Shift + Arrows | Ctrl+Shift+Arrows | Resize (quarter → half → full) |
| Super + Shift + F | Ctrl+Alt+F | Toggle fullscreen |
| Super + G | Alt+M | Merge into nearest |
| Super + Shift + I | Alt+Shift+S | Split tab out |
| Super + [0-9] | Ctrl+Alt+1..4 | Quarter presets |
| Super + Q | Ctrl+Alt+W | Close window |
| Super + Shift + K | ? | Shortcut cheat sheet |

## Scaling and position

- **Ctrl+Alt+1 / 2 / 3 / 4** place the focused window in the top-left,
  top-right, bottom-left or bottom-right quarter.
- **Ctrl+Alt+Arrows** move a quartered/half pane to the adjacent quarter/edge.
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
