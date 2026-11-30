//! Primary-display screenshot as a PNG data URL — the `lh:capture-screen`
//! equivalent. The renderer crops the returned frame and never sees a path.

use std::io::Cursor;

use image::ImageFormat;

/// Capture the first (primary) display at native pixel size.
pub fn capture_data_url() -> Result<String, String> {
    let screens = screenshots::Screen::all()
        .map_err(|e| format!("No screen could be captured: {e}"))?;
    let screen = screens
        .into_iter()
        .next()
        .ok_or_else(|| "No screen could be captured.".to_string())?;
    let image = screen
        .capture()
        .map_err(|e| format!("No screen could be captured: {e}"))?;
    let mut bytes = Vec::new();
    image
        .write_to(&mut Cursor::new(&mut bytes), ImageFormat::Png)
        .map_err(|e| format!("Could not encode the screenshot: {e}"))?;
    Ok(format!(
        "data:image/png;base64,{}",
        base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes)
    ))
}
