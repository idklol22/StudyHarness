# lh-pdf — PDFium engine for the native reader (T177)

`lh-pdf` renders PDF pages for the Slint viewer with
[`pdfium-render`](https://crates.io/crates/pdfium-render) 0.9.6 (the `pdfium_8125`
binding revision, `thread_safe` enabled). It never links an import library:
`pdfium-render` loads the DLL at runtime with `libloading`, so a **GNU Rust
toolchain is enough** — no MSVC build tools and no prebuilt Skia are involved.
The DLL itself is a plain C-ABI Windows binary; it is compatible with a GNU
executable because the ABI crosses the DLL boundary, not a Rust/CRT one.

## Supplying `pdfium.dll`

The DLL is **not committed** (see `.gitignore`). Use one of these:

1. **Download manually (recommended, one command on Windows):**

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts/fetch-pdfium.ps1
   ```

   The script downloads the pinned prebuilt
   [`pdfium-win-x64.tgz`](https://github.com/bblanchon/pdfium-binaries/releases/tag/chromium/8125)
   from bblanchon/pdfium-binaries, verifies its SHA-256
   (`9a964261760cff52570aabf038ab346d3a5034dd8b30d0d5fe8861235d356b8b`),
   extracts `bin/pdfium.dll` into `native/lh-pdf/bin/`, and the build script
   copies it beside the test/run binaries.

2. **Point at an existing copy:** set `LH_PDFIUM` to the full path of a
   matching `pdfium.dll`.

3. **Packaged build:** place `pdfium.dll` beside `lh-app.exe`.

Search order: `LH_PDFIUM` → executable directory → `native/lh-pdf/bin/`.
A different PDFium revision may work but is not supported; the binding revision
must match the DLL. On Linux/macOS the same mechanism looks for
`libpdfium.so` / `libpdfium.dylib`.

Without the DLL the viewer paints a clear **"PDF engine missing"** tile. No
spinner, skeleton or blank panel is ever shown (DECISIONS.md, "No loading
states").

## Tests

`cargo test -p lh-pdf` exercises the LRU cache and the zoom/fit maths without
requiring the DLL. Rendering tests need a real PDF at runtime; the headless
unit tests deliberately do not.
