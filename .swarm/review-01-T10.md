REVIEW: OK

Reviewed commit 51cd792 ("Reader: Snip PDF region into chat composer") against `01-T10.md`, with focus on UI/UX behavior. No fixes required.

Verified:
- Toolbar: Snip button is compact/PDF-only, placed after Fit width/Fit page and before Search; `h-7` (28px), `ScissorsIcon size-3.5`, exact token classes, `data-testid="reader-snip"`, `aria-label`, `title` all match. Hidden for text/full-route reader, errors, loading, empty and missing `onSnip`.
- Capture: reads `[data-page="current"] canvas` inside `scrollBox`, shows passive inline `role="alert"` "Page is still rendering." on absent/zero-width canvas, otherwise freezes `toDataURL` plus clamped page number.
- Overlay: reuses `ScreenCropOverlay` with additive label props and the specified reader strings; `z-[100]`, pointer capture, Enter/Escape ownership and `cropImageContent` path untouched. Escape still stops at the overlay, so the side panel does not close.
- Confirm: attaches crop via `imageState.addContent`, appends `(file, p. N)` with one newline separator via `readerSnipDraft`, focuses the composer, never sends; thumbnail strip (56px, removable) renders above the input and the citation stays editable plain text.
- Guards/edges: six-image ceiling enforced (7th refused with the standard error, no draft change), multiple references appended without dedupe, figures/files/hidden tabs/full route expose nothing.
- CHECK: `tsc --noEmit` clean; 13/13 tests pass.
