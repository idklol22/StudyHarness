//! T179 — the host side of `ui/graph.slint` and the GL rendering notifier.
//!
//! Slint allows one rendering notifier per window, so `main.rs` composes this
//! underlay with the existing first-frame metric. The renderer is created on
//! the femtovg OpenGL context in `RenderingSetup`, draws in `BeforeRendering`
//! and restores every GL binding before femtovg paints the Slint tree.

use crate::{App, GraphActions, GraphState, HubLabelUi, StudyActions, StudyState};
use lh_core::Snapshot;
use lh_graph::gl::{ClickAction, GraphRenderer, Viewport};
use lh_graph::model::GraphInput;
use slint::{ComponentHandle, Global, GraphicsAPI, ModelRc, RenderingState, VecModel, Weak};
use std::cell::RefCell;

struct Host {
    renderer: Option<GraphRenderer>,
    input: GraphInput,
    active: bool,
    dark: bool,
    reduced: bool,
    labels: Vec<(String, String, f32, f32)>,
}

impl Default for Host {
    fn default() -> Self {
        Self { renderer: None, input: GraphInput::default(), active: false, dark: true, reduced: false, labels: Vec::new() }
    }
}

thread_local! {
    static HOST: RefCell<Host> = RefCell::new(Host::default());
    static VIEWPORT: RefCell<Viewport> = RefCell::new(Viewport::default());
}

fn now_ms() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

/// Paint the graph from the cached map before the first frame; a quiet refresh
/// can replace it later without ever clearing the view.
pub fn apply_snapshot(app: &App, snapshot: &Snapshot) {
    let input = lh_graph::decode_study_map(snapshot.get("/api/study/map"));
    HOST.with(|slot| {
        let mut host = slot.borrow_mut();
        host.input = input;
        let input = host.input.clone();
        if let Some(renderer) = host.renderer.as_mut() {
            renderer.set_graph(input);
        }
    });
    let _ = app;
}

fn active(app: &App) -> bool {
    let graph = GraphState::get(app);
    let study = StudyState::get(app);
    app.get_page() == 1 && graph.get_graph_view() && !study.get_in_subject() && !study.get_in_reader()
}

fn viewport(app: &App) -> Viewport {
    VIEWPORT.with(|slot| {
        let mut rect = *slot.borrow();
        rect.scale = app.window().scale_factor() as f32;
        rect
    })
}

/// Called from the one rendering notifier, on the UI thread with the GL context
/// current. This never creates a second context: the proc-address loader is the
/// same one femtovg was given.
pub fn notify(state: RenderingState, api: &GraphicsAPI, app: &App) {
    match state {
        RenderingState::RenderingSetup => {
            let GraphicsAPI::NativeOpenGL { get_proc_address } = api else { return };
            let result = unsafe { GraphRenderer::new(get_proc_address) };
            match result {
                Ok(renderer) => HOST.with(|slot| {
                    let mut host = slot.borrow_mut();
                    host.dark = app.get_dark();
                    host.reduced = app.get_reduced_motion();
                    host.active = active(app);
                    let mut renderer = renderer;
                    renderer.set_dark(host.dark);
                    renderer.set_reduced_motion(host.reduced);
                    renderer.set_active(host.active);
                    renderer.set_graph(host.input.clone());
                    renderer.set_viewport(viewport(app));
                    renderer.fit(now_ms(), true);
                    host.renderer = Some(renderer);
                }),
                Err(error) => eprintln!("lh-app: 3D graph unavailable ({error}); the list toggle still works"),
            }
        }
        RenderingState::BeforeRendering => {
            let is_active = active(app);
            let dark = app.get_dark();
            let reduced = app.get_reduced_motion();
            let rect = viewport(app);
            HOST.with(|slot| {
                let mut host = slot.borrow_mut();
                host.active = is_active;
                host.dark = dark;
                host.reduced = reduced;
                if let Some(renderer) = host.renderer.as_mut() {
                    renderer.set_active(is_active);
                    renderer.set_dark(dark);
                    renderer.set_reduced_motion(reduced);
                    renderer.set_viewport(rect);
                    renderer.frame(now_ms());
                    unsafe { renderer.render() };
                }
            });
        }
        RenderingState::RenderingTeardown => HOST.with(|slot| slot.borrow_mut().renderer = None),
        _ => {}
    }
}

/// The 60 fps driver. Slint only renders on demand, so idle auto-rotation and
/// the 700 ms camera glides request frames while something is moving.
pub fn tick(app: &App) {
    let is_active = active(app);
    if !is_active {
        return;
    }
    let rect = viewport(app);
    let labels = HOST.with(|slot| {
        let mut host = slot.borrow_mut();
        let Some(renderer) = host.renderer.as_mut() else { return None };
        renderer.set_viewport(rect);
        let animating = renderer.frame(now_ms());
        if animating {
            app.window().request_redraw();
        }
        let labels = renderer.hub_labels();
        if labels != host.labels {
            host.labels = labels.clone();
            Some(labels)
        } else {
            None
        }
    });
    if let Some(labels) = labels {
        let rows: Vec<HubLabelUi> = labels
            .into_iter()
            .map(|(id, name, x, y)| HubLabelUi { id: id.into(), name: name.into(), x, y })
            .collect();
        GraphState::get(app).set_hub_labels(ModelRc::new(VecModel::from(rows)));
    }
}

/// Register the Slint callbacks. The graph view is a pure input surface: an
/// `Open` action delegates to the Subjects lane, so the second click opens the
/// very same subject page the 2D tile opens.
pub fn wire(app: &App) {
    let actions = GraphActions::get(app);
    actions.on_viewport(move |x, y, width, height| {
        VIEWPORT.with(|slot| {
            *slot.borrow_mut() = Viewport { x, y, width, height, scale: 1.0 };
        });
    });
    let weak: Weak<App> = app.as_weak();

    actions.on_pointer_down(move |x, y| {
        if let Some(app) = weak.upgrade() {
            if !active(&app) { return; }
            HOST.with(|slot| {
                if let Some(renderer) = slot.borrow_mut().renderer.as_mut() { renderer.pointer_down(x, y); }
            });
        }
    });
    let weak = app.as_weak();
    actions.on_pointer_move(move |x, y| {
        if let Some(app) = weak.upgrade() {
            if !active(&app) { return; }
            HOST.with(|slot| {
                if let Some(renderer) = slot.borrow_mut().renderer.as_mut() { renderer.pointer_move(x, y); }
            });
            app.window().request_redraw();
        }
    });
    let weak = app.as_weak();
    actions.on_pointer_up(move || {
        if let Some(app) = weak.upgrade() {
            HOST.with(|slot| {
                if let Some(renderer) = slot.borrow_mut().renderer.as_mut() { renderer.pointer_up(); }
            });
            app.window().request_redraw();
        }
    });
    let weak = app.as_weak();
    actions.on_wheel(move |delta| {
        if let Some(app) = weak.upgrade() {
            if !active(&app) { return; }
            HOST.with(|slot| {
                if let Some(renderer) = slot.borrow_mut().renderer.as_mut() { renderer.wheel(delta); }
            });
            app.window().request_redraw();
        }
    });
    let weak = app.as_weak();
    actions.on_click(move |x, y| {
        let Some(app) = weak.upgrade() else { return };
        if !active(&app) { return; }
        let action = HOST.with(|slot| slot.borrow_mut().renderer.as_mut().and_then(|renderer| renderer.click(x, y, false)));
        open_if_requested(&app, action);
        app.window().request_redraw();
    });
    let weak = app.as_weak();
    actions.on_double_click(move |x, y| {
        let Some(app) = weak.upgrade() else { return };
        if !active(&app) { return; }
        let action = HOST.with(|slot| slot.borrow_mut().renderer.as_mut().and_then(|renderer| renderer.click(x, y, true)));
        open_if_requested(&app, action);
        app.window().request_redraw();
    });
    let weak = app.as_weak();
    actions.on_fit(move || {
        if let Some(app) = weak.upgrade() {
            HOST.with(|slot| {
                if let Some(renderer) = slot.borrow_mut().renderer.as_mut() { renderer.fit(now_ms(), false); }
            });
            app.window().request_redraw();
        }
    });
}

fn open_if_requested(app: &App, action: Option<ClickAction>) {
    if let Some(ClickAction::Open { subject_id }) = action {
        StudyActions::get(app).invoke_open_subject(subject_id.into());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn graph_host_defaults_to_no_renderer_and_empty_labels() {
        // The host lives on the UI thread; tests only touch pure state.
        HOST.with(|slot| {
            let host = slot.borrow();
            assert!(host.renderer.is_none());
            assert!(host.input.is_empty());
            assert!(host.labels.is_empty());
        });
    }
}
