//! Checks on the T179 graph lane: an OpenGL underlay on the femtovg context,
//! pure camera maths from lh-graph, and a real, reversible 3D ↔ 2D toggle.
//! Behaviour-level maths has unit tests in lh-graph; these protect the UI glue.

const APP: &str = include_str!("../ui/app.slint");
const GRAPH: &str = include_str!("../ui/graph.slint");
const HOST: &str = include_str!("../src/graph.rs");
const MAIN: &str = include_str!("../src/main.rs");
const GL: &str = include_str!("../../lh-graph/src/gl.rs");
const CAMERA: &str = include_str!("../../lh-graph/src/camera.rs");
const MODEL: &str = include_str!("../../lh-graph/src/model.rs");
const LAYOUT: &str = include_str!("../../lh-graph/src/layout.rs");

#[test]
fn graph_replaces_the_2d_list_with_a_reversible_toggle() {
    assert!(APP.contains("import { GraphPage, GraphToggle, GraphState, GraphActions } from \"graph.slint\";"));
    assert!(APP.contains("GraphPage {"));
    assert!(APP.contains("GraphState.graph-view"));
    assert!(APP.contains("StudyState.in-subject"), "opening a subject still uses the existing page");
    assert!(GRAPH.contains("text: \"3D\"") && GRAPH.contains("text: \"List\""));
    assert!(GRAPH.contains("GraphState.graph-view = false;"));
    assert!(GRAPH.contains("GraphState.graph-view = true;"));
    assert!(GRAPH.contains("Fit"));
    // The list mode keeps a persistent toggle, so 3D is never a one-way trap.
    assert!(APP.contains("GraphToggle {"), "a persistent toggle must stay visible in list mode");
    assert!(GRAPH.contains("export component GraphToggle"));
    // Pointer events are dispatched front-to-back: the full-surface TouchArea
    // is declared before the labels and controls so the buttons stay clickable.
    let graph = GRAPH.replace("\r\n", "\n");
    let touch = graph.find("ta := TouchArea").expect("full-surface touch area");
    let labels = graph.find("for label in GraphState.hub-labels").expect("hub labels");
    let controls = graph.find("HorizontalLayout {\n            alignment: start").expect("control row");
    assert!(touch < labels && labels < controls, "the surface is behind the labels and buttons");
}

#[test]
fn the_underlay_uses_one_composed_rendering_notifier() {
    assert_eq!(MAIN.matches("set_rendering_notifier").count(), 1, "Slint allows one notifier per window");
    assert!(MAIN.contains("graph::notify(state.clone(), graphics_api, &app)"));
    assert!(HOST.contains("RenderingSetup") && HOST.contains("BeforeRendering"));
    assert!(HOST.contains("GraphicsAPI::NativeOpenGL"), "the femtovg GL context is reused");
    assert!(HOST.contains("GraphRenderer::new(get_proc_address)"));
    assert!(GL.contains("glow::Context::from_loader_function_cstr"));
    assert!(GL.contains("saved_viewport") && GL.contains("previous_program"), "GL state is restored for femtovg");
    assert!(GL.contains("glow::LINES") && GL.contains("glow::POINTS"));
}

#[test]
fn the_clear_colour_is_painted_because_the_slint_items_are_transparent() {
    assert!(APP.contains("GraphState.underlay-active ? transparent : ThemeTokens.background"), "content area hides the underlay");
    assert!(GRAPH.contains("GraphState.underlay-active ? transparent : ThemeTokens.background"), "GraphPage hides the underlay");
    assert!(HOST.contains("set_underlay_active(is_active)"));
    assert!(GL.contains("gl.clear_color") && GL.contains("glow::COLOR_BUFFER_BIT"), "GL paints the base colour");
    assert!(GL.contains("gl.scissor"), "the clear is confined to the graph rect");
}

#[test]
fn pointer_hits_and_labels_use_one_coordinate_space() {
    // The window origin is reported once for gl.viewport; screen positions and
    // hits stay graph-local.
    assert!(GRAPH.contains("GraphActions.viewport(area.absolute-position.x / 1px"));
    assert!(GL.contains("Graph-local pixels: the window origin is applied only in gl.viewport."));
    assert!(!GL.contains("self.viewport.x as f64 + (ndc[0]"), "screen positions must not include the window origin");
    assert!(GRAPH.contains("GraphActions.click(label.x, label.y)"), "labels use the same activateNode path");
}

#[test]
fn camera_motion_matches_the_web_constants_and_wiring() {
    assert!(CAMERA.contains("MOTION_MS: f64 = 700.0"), "700 ms ease-in-out glides");
    assert!(CAMERA.contains("AUTO_ROTATE_RESUME_MS: f64 = 3000.0"), "3 s drag pause");
    assert!(CAMERA.contains("AUTO_ROTATE_SPEED: f64 = 0.55 * 1.05"));
    assert!(CAMERA.contains("AUTO_ROTATE_RAMP_MS: f64 = 600.0"));
    assert!(CAMERA.contains("ease_in_out_cubic"));
    assert!(CAMERA.contains("ROTATE_SPEED: f64 = 0.75"));
    assert!(CAMERA.contains("WHEEL_TOGGLE_FACTOR: f64 = 1.057"));
    assert!(CAMERA.contains("KEY_ZOOM_IN_FACTOR: f64 = 0.85"));
    assert!(CAMERA.contains("FIT_MAX_DISTANCE_FACTOR: f64 = 5.0"));
    assert!(CAMERA.contains("STUDY_VIEW_DIR: Vec3 = [0.22, 1.0, 0.42]"));
    assert!(MAIN.contains("Duration::from_millis(16)"), "60 fps frame budget");
    assert!(MAIN.contains("graph::tick(&app)"));
    assert!(GRAPH.contains("scroll-event(event)"), "wheel zoom is wired");
    assert!(GRAPH.contains("double-clicked"), "second click / double click opens");
}

#[test]
fn keyboard_rotation_and_drag_threshold_are_wired() {
    for key in ["Key.LeftArrow", "Key.RightArrow", "Key.UpArrow", "Key.DownArrow", "Key.Home", "Key.Escape", "\"=\"", "\"_\""] {
        assert!(GRAPH.contains(key), "missing keyboard binding {key}");
    }
    assert!(GRAPH.contains("GraphActions.orbit("), "arrows use a direct orbit action, not pointer-move");
    assert!(GRAPH.contains("GraphActions.zoom-key("));
    assert!(GRAPH.contains("GraphActions.clear-focus()"));
    assert!(GL.contains("DRAG_THRESHOLD_PX: f32 = 5.0"));
    assert!(GL.contains("if travelled > DRAG_THRESHOLD_PX"), "a plain click must not pause rotation");
}

#[test]
fn one_animation_step_per_frame_and_safe_gl_state() {
    assert!(HOST.contains("renderer.advance(now_ms())"), "the timer advances pure state once");
    assert!(!HOST.contains("renderer.frame("), "the notifier must not advance a second time");
    assert!(HOST.contains("renderer.prepare_and_render(now_ms())"), "only the notifier uploads and draws");
    assert!(GL.contains("blend_func_separate"), "femtovg's separate alpha factors are restored");
    assert!(GL.contains("SCISSOR_BOX"));
    assert!(GL.contains("gl_PointSize = clamp(a_size * u_point_size"), "nodes are visible, sized points");
    assert!(GL.contains("pub fn point_pixels"), "picking and point sizes share the projected radius");
    assert!(LAYOUT.contains("FULL_PAIRS_LIMIT: usize = 700"));
    assert!(LAYOUT.contains("SAMPLE_PER_NODE: usize = 90"));
}

#[test]
fn subjects_are_hubs_only_and_graph_colours_follow_theme() {
    assert!(MODEL.contains("subjects are hubs, not duplicate inner nodes"));
    assert!(MODEL.contains("subject_directions"), "field ordering is ported");
    assert!(GL.contains("strip_prefix(\"__lh_hub__:\")"), "hub labels and bounds use hub nodes");
    assert!(GRAPH.contains("ThemeTokens.background"));
    assert!(GRAPH.contains("ThemeTokens.foreground"));
    assert!(GL.contains("set_theme_saturation"));
    assert!(GL.contains("self.hovered_id.is_some() || self.focused_id.is_some()"), "interconnections light on hover/focus");
    for forbidden in ["Loading", "Spinner", "skeleton", "placeholder"] {
        assert!(!GRAPH.contains(forbidden), "graph.slint shows a loading state: {forbidden}");
    }
}
