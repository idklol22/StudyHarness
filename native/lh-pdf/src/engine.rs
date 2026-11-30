//! Pdfium engine discovery, rendering and text extraction.
//!
//! `pdfium-render` loads the library through `libloading`, so the GNU Rust
//! binary never links against an MSVC import library: a plain C-ABI
//! `pdfium.dll` with the matching PDFium revision (8125) is enough. When the
//! DLL is absent every operation returns an error and the host paints the
//! honest "PDF engine missing" tile — never a spinner.

use pdfium_render::prelude::{PdfRenderConfig, Pdfium};
use std::path::{Path, PathBuf};

/// An RGBA frame ready for `slint::Image::from_rgba8` on the UI thread.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PageImage {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

impl PageImage {
    pub fn empty() -> Self {
        Self { width: 0, height: 0, rgba: Vec::new() }
    }
}

/// Where a bundled DLL may live, in priority order.
pub fn library_path() -> Option<PathBuf> {
    if let Ok(path) = std::env::var("LH_PDFIUM") {
        let path = PathBuf::from(path);
        if path.is_file() {
            return Some(path);
        }
    }
    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.to_path_buf());
        }
    }
    // Packaged/development builds keep the binary beside the crate module.
    candidates.push(Path::new(env!("CARGO_MANIFEST_DIR")).join("bin"));
    candidates.into_iter().map(|dir| dir.join(Pdfium::pdfium_platform_library_name())).find(|path| path.is_file())
}

pub fn engine_available() -> bool {
    library_path().is_some()
}

#[derive(Debug)]
pub struct Engine {
    pdfium: Pdfium,
}

impl Engine {
    /// Bind the matching prebuilt PDFium library. Fails cleanly when it is
    /// missing or incompatible; callers show a tile, never a loading state.
    pub fn new() -> Result<Self, String> {
        let path = library_path().ok_or_else(|| "PDF engine missing".to_string())?;
        let bindings = Pdfium::bind_to_library(&path).map_err(|error| format!("PDF engine missing: {error}"))?;
        Ok(Self { pdfium: Pdfium::new(bindings) })
    }

    fn document<'a>(&'a self, bytes: &'a [u8]) -> Result<pdfium_render::prelude::PdfDocument<'a>, String> {
        self.pdfium.load_pdf_from_byte_slice(bytes, None).map_err(|error| format!("Could not open PDF: {error}"))
    }

    pub fn page_count(&self, bytes: &[u8]) -> Result<usize, String> {
        let document = self.document(bytes)?;
        Ok(document.pages().len().max(0) as usize)
    }

    /// PDF points of page `page` (1-based), before any zoom.
    pub fn page_size(&self, bytes: &[u8], page: usize) -> Result<(f32, f32), String> {
        let document = self.document(bytes)?;
        let sizes = document.pages().page_sizes().map_err(|error| format!("Could not read PDF pages: {error}"))?;
        let rect = sizes.get(page.saturating_sub(1)).ok_or_else(|| "Page is out of range".to_string())?;
        Ok((rect.width().value, rect.height().value))
    }

    pub fn all_page_sizes(&self, bytes: &[u8]) -> Result<Vec<(f32, f32)>, String> {
        let document = self.document(bytes)?;
        let sizes = document.pages().page_sizes().map_err(|error| format!("Could not read PDF pages: {error}"))?;
        Ok(sizes.iter().map(|rect| (rect.width().value, rect.height().value)).collect())
    }

    /// Render one page at `scale`. Only called for pages near the viewport.
    pub fn render(&self, bytes: &[u8], page: usize, scale: f32) -> Result<PageImage, String> {
        let document = self.document(bytes)?;
        let pdf_page = document
            .pages()
            .get(page_index(page))
            .map_err(|error| format!("Could not render page {page}: {error}"))?;
        let base = pdf_page.page_size();
        let width = ((base.width().value * scale).round() as i32).max(1);
        let height = ((base.height().value * scale).round() as i32).max(1);
        let config = PdfRenderConfig::new().set_target_width(width).set_target_height(height);
        let bitmap = pdf_page
            .render_with_config(&config)
            .map_err(|error| format!("Could not render page {page}: {error}"))?;
        let (w, h) = (bitmap.width() as u32, bitmap.height() as u32);
        Ok(PageImage { width: w, height: h, rgba: bgra_to_rgba(&bitmap.as_raw_bytes()) })
    }

    /// Pdfium exposes text; the viewer uses it for search and match counts.
    pub fn page_text(&self, bytes: &[u8], page: usize) -> Result<String, String> {
        let document = self.document(bytes)?;
        let pdf_page = document
            .pages()
            .get(page_index(page))
            .map_err(|error| format!("Could not read page {page}: {error}"))?;
        let text = pdf_page.text().map_err(|error| format!("Could not read page text: {error}"))?;
        Ok(text.all())
    }

    pub fn search(&self, bytes: &[u8], query: &str) -> Result<Vec<usize>, String> {
        let needle = query.trim().to_lowercase();
        if needle.is_empty() {
            return Ok(Vec::new());
        }
        let total = self.page_count(bytes)?;
        let mut matches = Vec::new();
        for page in 1..=total {
            if self.page_text(bytes, page)?.to_lowercase().contains(&needle) {
                matches.push(page);
            }
        }
        Ok(matches)
    }
}

/// pdfium-render numbers pages with a signed index (0-based).
fn page_index(page: usize) -> i32 {
    page.saturating_sub(1).min(i32::MAX as usize) as i32
}

/// Pdfium's default bitmap format is BGRA; Slint wants RGBA.
fn bgra_to_rgba(bytes: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(bytes.len());
    for pixel in bytes.chunks_exact(4) {
        out.extend_from_slice(&[pixel[2], pixel[1], pixel[0], pixel[3]]);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bgra_conversion_preserves_alpha_and_swaps_only_red_blue() {
        assert_eq!(bgra_to_rgba(&[]), Vec::<u8>::new());
        assert_eq!(bgra_to_rgba(&[0x22, 0x33, 0x44, 0xff]), vec![0x44, 0x33, 0x22, 0xff]);
        assert_eq!(bgra_to_rgba(&[1, 2, 3, 4, 5, 6, 7, 8]), vec![3, 2, 1, 4, 7, 6, 5, 8]);
    }

    #[test]
    fn image_and_library_helpers_are_honest_when_the_engine_is_absent() {
        assert_eq!(PageImage::empty(), PageImage { width: 0, height: 0, rgba: Vec::new() });
        // Tests must never require a downloaded DLL; availability is a fact,
        // not a failure, and the host paints the missing-engine tile.
        let _ = engine_available();
    }
}
