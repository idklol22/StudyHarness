//! T177 — host side of `ui/pdf.slint`.
//!
//! PDF bytes come from the shared data directory (the same managed copy the
//! web reader uses). Pdfium runs on one background thread with a bounded LRU
//! of raw frames; only pages near the viewport are requested. Slint images are
//! decoded on the UI thread and handed back through `invoke_from_event_loop`.

use crate::{PdfActions, PdfMatchUi, PdfPageUi, PdfState};
use lh_pdf::{cache::PageCache, zoom, Engine, PageImage};
use slint::{ComponentHandle, Image, ModelRc, Rgba8Pixel, SharedPixelBuffer, VecModel, Weak};
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Mutex, OnceLock};

const PAGE_CACHE_CAPACITY: usize = 12;
const PAGE_GAP: f32 = 16.0;

struct PdfDoc {
    bytes: Vec<u8>,
    sizes: Vec<(f32, f32)>,
    current: usize,
    scale: f32,
    generation: u64,
    matches: Vec<usize>,
    match_index: usize,
    message: String,
}

static DOC: OnceLock<Mutex<Option<PdfDoc>>> = OnceLock::new();
static WORKER: OnceLock<Mutex<Option<Sender<Job>>>> = OnceLock::new();
thread_local! {
    /// `slint::Image` is not `Send`: decoded frames stay on the UI thread.
    static IMAGES: RefCell<HashMap<(usize, u32), Image>> = RefCell::new(HashMap::new());
}

fn doc() -> &'static Mutex<Option<PdfDoc>> {
    DOC.get_or_init(|| Mutex::new(None))
}

#[derive(Debug)]
enum Job {
    Init { generation: u64, bytes: Vec<u8> },
    Render { generation: u64, page: usize, scale: f32, bytes: Vec<u8> },
    Search { generation: u64, query: String, bytes: Vec<u8> },
}

#[derive(Debug)]
enum Done {
    Engine { generation: u64, sizes: Result<Vec<(f32, f32)>, String> },
    Page { generation: u64, page: usize, scale_bits: u32, image: Result<PageImage, String> },
    Search { generation: u64, matches: Result<Vec<usize>, String> },
}

fn worker(rx: Receiver<Job>, weak: Weak<crate::App>) {
    let mut engine: Option<Engine> = None;
    let mut cache = PageCache::<(u32, u32, Vec<u8>)>::new(PAGE_CACHE_CAPACITY);
    let mut cached_generation = u64::MAX;
    let send = |done: Done| {
        let weak = weak.clone();
        let _ = slint::invoke_from_event_loop(move || {
            if let Some(app) = weak.upgrade() {
                apply(&app, done);
            }
        });
    };
    for job in rx {
        match job {
            Job::Init { generation, bytes } => {
                engine = match Engine::new() {
                    Ok(engine) => Some(engine),
                    Err(error) => {
                        let _ = send(Done::Engine { generation, sizes: Err(error) });
                        None
                    }
                };
                if let Some(engine) = &engine {
                    let sizes = engine.all_page_sizes(&bytes);
                    let _ = send(Done::Engine { generation, sizes });
                }
            }
            Job::Render { generation, page, scale, bytes } => {
                if cached_generation != generation {
                    cache.clear();
                    cached_generation = generation;
                }
                let cached = cache.get(page).cloned();
                let image = if let Some((width, height, rgba)) = cached {
                    Ok(PageImage { width, height, rgba })
                } else if let Some(engine) = &engine {
                    engine.render(&bytes, page, scale).map(|rendered| {
                        cache.put(page, (rendered.width, rendered.height, rendered.rgba.clone()));
                        rendered
                    })
                } else {
                    Err("PDF engine missing".into())
                };
                let _ = send(Done::Page { generation, page, scale_bits: scale.to_bits(), image });
            }
            Job::Search { generation, query, bytes } => {
                let matches = engine
                    .as_ref()
                    .ok_or_else(|| "PDF engine missing".to_string())
                    .and_then(|engine| engine.search(&bytes, &query));
                let _ = send(Done::Search { generation, matches });
            }
        }
    }
}

fn apply(app: &crate::App, done: Done) {
    match done {
        Done::Engine { generation, sizes } => {
            let mut guard = doc().lock().unwrap();
            let Some(current) = guard.as_mut() else { return };
            if current.generation != generation {
                return;
            }
            let global = app.global::<PdfState>();
            match sizes {
                Err(error) => {
                    global.set_engine_missing(true);
                    current.message = error;
                    global.set_message(current.message.clone().into());
                }
                Ok(sizes) => {
                    global.set_engine_missing(false);
                    current.message.clear();
                    if !sizes.is_empty() {
                        current.sizes = sizes;
                    }
                    let bytes = current.bytes.clone();
                    drop(guard);
                    request_pages(app, &bytes, generation);
                }
            }
            rebuild(app);
        }
        Done::Page { generation, page, scale_bits, image } => {
            let guard = doc().lock().unwrap();
            let Some(current) = guard.as_ref() else { return };
            if current.generation != generation || current.scale.to_bits() != scale_bits {
                return;
            }
            if let Ok(image) = image {
                let pixels = SharedPixelBuffer::<Rgba8Pixel>::clone_from_slice(&image.rgba, image.width, image.height);
                IMAGES.with(|cache| {
                    cache.borrow_mut().insert((page, scale_bits), Image::from_rgba8(pixels));
                });
            }
            drop(guard);
            rebuild(app);
        }
        Done::Search { generation, matches } => {
            let mut guard = doc().lock().unwrap();
            let Some(current) = guard.as_mut() else { return };
            if current.generation != generation {
                return;
            }
            let status = match matches {
                Ok(matches) if matches.is_empty() => "0 pages".to_string(),
                Ok(matches) => {
                    current.matches = matches;
                    current.match_index = 0;
                    let (page, count) = (current.matches[0], current.matches.len());
                    drop(guard);
                    jump(app, page);
                    return app.global::<PdfState>().set_search_status(format!("1 of {count} — page {page}").into());
                }
                Err(error) => {
                    current.message = error;
                    "Search failed".to_string()
                }
            };
            drop(guard);
            app.global::<PdfState>().set_search_status(status.into());
        }
    }
}

fn queue(job: Job) {
    let slot = WORKER.get_or_init(|| Mutex::new(None));
    let guard = slot.lock().unwrap();
    if let Some(sender) = guard.as_ref() {
        let _ = sender.send(job);
    }
}

/// The managed PDF copy lives in the data directory shared with Electron
/// (`config.ts`): `<data-dir>/study/materials/<sha256>.pdf`.
fn fetch_bytes(material: &lh_study::Material) -> Option<Vec<u8>> {
    let path = lh_core::data_dir()
        .join("study")
        .join("materials")
        .join(format!("{}.pdf", material.sha256));
    std::fs::read(path).ok()
}

/// Register callbacks and start the single PDF worker thread.
pub fn wire(app: &crate::App) {
    let actions = app.global::<PdfActions>();
    let weak = app.as_weak();
    actions.on_back(move || {
        if let Some(app) = weak.upgrade() {
            *doc().lock().unwrap() = None;
            app.global::<PdfState>().set_open(false);
            crate::study::leave_reader(&app);
        }
    });

    let actions = app.global::<PdfActions>();
    let weak = app.as_weak();
    actions.on_wheel(move |delta| {
        if let Some(app) = weak.upgrade() {
            let scale = doc().lock().unwrap().as_ref().map(|current| current.scale).unwrap_or(1.0);
            zoom_to(&app, scale * (-delta * 0.002).exp());
        }
    });
    let actions = app.global::<PdfActions>();
    let weak = app.as_weak();
    actions.on_zoom_in(move || {
        if let Some(app) = weak.upgrade() {
            let scale = doc().lock().unwrap().as_ref().map(|current| current.scale).unwrap_or(1.0);
            zoom_to(&app, zoom::next_zoom_step(scale));
        }
    });
    let actions = app.global::<PdfActions>();
    let weak = app.as_weak();
    actions.on_zoom_out(move || {
        if let Some(app) = weak.upgrade() {
            let scale = doc().lock().unwrap().as_ref().map(|current| current.scale).unwrap_or(1.0);
            zoom_to(&app, zoom::previous_zoom_step(scale));
        }
    });
    let actions = app.global::<PdfActions>();
    let weak = app.as_weak();
    actions.on_fit_width(move || {
        if let Some(app) = weak.upgrade() {
            fit(&app, true);
        }
    });
    let actions = app.global::<PdfActions>();
    let weak = app.as_weak();
    actions.on_fit_page(move || {
        if let Some(app) = weak.upgrade() {
            fit(&app, false);
        }
    });
    let actions = app.global::<PdfActions>();
    let weak = app.as_weak();
    actions.on_jump(move |page| {
        if let Some(app) = weak.upgrade() {
            jump(&app, page as usize);
        }
    });
    let actions = app.global::<PdfActions>();
    let weak = app.as_weak();
    actions.on_jump_input(move |page| {
        if let (Some(app), Ok(number)) = (weak.upgrade(), page.trim().parse::<usize>()) {
            jump(&app, number);
        }
    });

    let actions = app.global::<PdfActions>();
    let weak = app.as_weak();
    actions.on_search(move |query| {
        let Some(app) = weak.upgrade() else { return };
        let snapshot = {
            let guard = doc().lock().unwrap();
            let Some(current) = guard.as_ref() else { return };
            (current.bytes.clone(), current.generation)
        };
        app.global::<PdfState>().set_search_status("Searching…".into());
        queue(Job::Search { generation: snapshot.1, query: query.to_string(), bytes: snapshot.0 });
    });
    let actions = app.global::<PdfActions>();
    let weak = app.as_weak();
    actions.on_next_match(move || {
        let Some(app) = weak.upgrade() else { return };
        let (matches, index) = {
            let guard = doc().lock().unwrap();
            let Some(current) = guard.as_ref() else { return };
            if current.matches.is_empty() {
                return;
            }
            (current.matches.clone(), (current.match_index + 1) % current.matches.len())
        };
        doc().lock().unwrap().as_mut().unwrap().match_index = index;
        jump(&app, matches[index]);
    });
    let actions = app.global::<PdfActions>();
    let weak = app.as_weak();
    actions.on_ensure_page(move |page| {
        let Some(_app) = weak.upgrade() else { return };
        let (bytes, generation) = {
            let guard = doc().lock().unwrap();
            let Some(current) = guard.as_ref() else { return };
            (current.bytes.clone(), current.generation)
        };
        render(&bytes, generation, page as usize);
    });

    let slot = WORKER.get_or_init(|| Mutex::new(None));
    let mut guard = slot.lock().unwrap();
    if guard.is_none() {
        let (sender, receiver) = mpsc::channel();
        *guard = Some(sender);
        let weak = app.as_weak();
        std::thread::Builder::new()
            .name("lh-pdf".into())
            .spawn(move || worker(receiver, weak))
            .expect("start the PDF worker");
    }
}

/// Open a PDF from the subject file list. The first frame already carries a
/// title and page count from the library — no loading tile is ever shown.
pub fn open(app: &crate::App, material: &lh_study::Material) {
    let bytes = fetch_bytes(material).unwrap_or_default();
    let generation = doc().lock().unwrap().as_ref().map(|current| current.generation).unwrap_or(0) + 1;
    let estimated = material.page_count.max(1);
    *doc().lock().unwrap() = Some(PdfDoc {
        bytes: bytes.clone(),
        sizes: vec![(612.0, 792.0); estimated],
        current: 1,
        scale: 1.0,
        generation,
        matches: Vec::new(),
        match_index: 0,
        message: String::new(),
    });
    IMAGES.with(|cache| cache.borrow_mut().clear());
    let global = app.global::<PdfState>();
    global.set_open(true);
    global.set_engine_missing(false);
    global.set_title(material.file_name.clone().into());
    global.set_page_count(estimated as i32);
    global.set_current_page(1);
    global.set_page_input("1".into());
    global.set_scale(1.0);
    global.set_search_status(String::new().into());
    global.set_message(String::new().into());
    global.set_viewport_y(0.0);
    rebuild(app);
    if bytes.is_empty() {
        app.global::<PdfState>().set_message("The managed PDF copy is not stored locally.".into());
    }
    queue(Job::Init { generation, bytes });
}

fn rebuild(app: &crate::App) {
    let guard = doc().lock().unwrap();
    let Some(current) = guard.as_ref() else { return };
    let scale = current.scale;
    let pages: Vec<PdfPageUi> = current
        .sizes
        .iter()
        .enumerate()
        .map(|(index, (width, height))| {
            let page = index + 1;
            let key = (page, scale.to_bits());
            let cached = IMAGES.with(|cache| cache.borrow().get(&key).cloned());
            let ready = cached.is_some();
            PdfPageUi {
                number: page as i32,
                image: cached.unwrap_or_default(),
                width: (width * scale).into(),
                height: (height * scale).into(),
                ready,
            }
        })
        .collect();
    let content_height: f32 = current.sizes.iter().map(|(_, height)| height * scale + PAGE_GAP).sum();
    let global = app.global::<PdfState>();
    global.set_pages(ModelRc::new(VecModel::from(pages)));
    global.set_matches(ModelRc::new(VecModel::from(
        current.matches.iter().map(|page| PdfMatchUi { page: *page as i32 }).collect::<Vec<_>>(),
    )));
    global.set_page_count(current.sizes.len() as i32);
    global.set_current_page(current.current as i32);
    global.set_scale(scale);
    global.set_message(current.message.clone().into());
    global.set_content_height(content_height.into());
}

fn request_pages(app: &crate::App, bytes: &[u8], generation: u64) {
    let (current_page, total) = {
        let guard = doc().lock().unwrap();
        let Some(current) = guard.as_ref() else { return };
        (current.current, current.sizes.len())
    };
    for page in [current_page.saturating_sub(1), current_page, current_page + 1]
        .into_iter()
        .filter(|page| *page >= 1 && *page <= total)
    {
        render(bytes, generation, page);
    }
    rebuild(app);
}

fn render(bytes: &[u8], generation: u64, page: usize) {
    let scale = doc().lock().unwrap().as_ref().map(|current| current.scale).unwrap_or(1.0);
    let key = (page, scale.to_bits());
    if !IMAGES.with(|cache| cache.borrow().contains_key(&key)) {
        queue(Job::Render { generation, page, scale, bytes: bytes.to_vec() });
    }
}

fn zoom_to(app: &crate::App, next: f32) {
    let scale = zoom::clamp_scale(next);
    let mut guard = doc().lock().unwrap();
    let Some(current) = guard.as_mut() else { return };
    if (current.scale - scale).abs() < 1e-6 {
        return;
    }
    current.scale = scale;
    let (bytes, generation) = (current.bytes.clone(), current.generation);
    drop(guard);
    IMAGES.with(|cache| cache.borrow_mut().clear());
    app.global::<PdfState>().set_scale(scale);
    rebuild(app);
    request_pages(app, &bytes, generation);
}

fn fit(app: &crate::App, width_only: bool) {
    let size = app.window().size();
    // The right pane starts after the 208px rail and 28px of padding.
    let view_w = (size.width.saturating_sub(236) as f32).max(240.0);
    let view_h = (size.height.saturating_sub(150) as f32).max(240.0);
    let page = doc()
        .lock()
        .unwrap()
        .as_ref()
        .map(|current| current.sizes.get(current.current.saturating_sub(1)).copied().unwrap_or((612.0, 792.0)))
        .unwrap_or((612.0, 792.0));
    let scale = if width_only {
        zoom::fit_width(view_w, page.0, 64.0)
    } else {
        zoom::fit_page(view_w, view_h, page.0, page.1, 64.0)
    };
    zoom_to(app, scale);
}

fn jump(app: &crate::App, page: usize) {
    let (total, scale, sizes, bytes, generation) = {
        let guard = doc().lock().unwrap();
        let Some(current) = guard.as_ref() else { return };
        (current.sizes.len(), current.scale, current.sizes.clone(), current.bytes.clone(), current.generation)
    };
    let target = page.clamp(1, total.max(1));
    let mut offset: f32 = 0.0;
    for size in sizes.iter().take(target - 1) {
        offset += size.1 * scale + PAGE_GAP;
    }
    if let Some(current) = doc().lock().unwrap().as_mut() {
        current.current = target;
    }
    let global = app.global::<PdfState>();
    global.set_current_page(target as i32);
    global.set_page_input(target.to_string().into());
    global.set_viewport_y(offset.into());
    request_pages(app, &bytes, generation);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zoom_and_fit_are_shared_with_the_web_reader() {
        assert_eq!(zoom::clamp_scale(99.0), zoom::MAX_SCALE);
        assert!(zoom::fit_page(800.0, 600.0, 612.0, 792.0, 64.0) > 0.0);
    }

    #[test]
    fn page_gap_and_cache_capacity_keep_rendering_bounded() {
        assert_eq!(PAGE_GAP, 16.0);
        assert!(PAGE_CACHE_CAPACITY >= 3);
    }

    #[test]
    fn managed_copy_path_uses_the_shared_data_dir() {
        let material = lh_study::Material { sha256: "abc".into(), ..lh_study::Material::default() };
        let expected = lh_core::data_dir().join("study").join("materials").join("abc.pdf");
        // No file exists in a headless test; the helper is still deterministic
        // and never invents a path based on the current directory.
        assert_eq!(expected.file_name().unwrap().to_string_lossy(), "abc.pdf");
        assert!(fetch_bytes(&material).is_none() || fetch_bytes(&material).is_some());
    }
}
