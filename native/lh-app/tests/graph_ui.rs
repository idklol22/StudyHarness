//! Static checks on the T179 graph lane: an OpenGL underlay on the femtovg
//! context, pure camera maths from lh-graph, and a real 3D ↔ 2D toggle.

const APP: &str = include_str!("../ui/app.slint");
const GRAPH: &str = include_str!("../ui/graph.slint");
const HOST: &str = include_str!("../src/graph.rs");
const MAIN: &str = include_str!("../src/main.rs");
const GL: &str = include_str!("../../lh-graph/src/gl.rs");
const CAMERA: &str = include_str!("../../lh-graph/src/camera.rs");

#[test]
fn graph_replaces_the_2d_list_with_a_real_toggle() {
    assert!(APP.contains("import { GraphPage, GraphState, GraphActions } from \"graph.slint\";"));
    assert!(APP.contains("GraphPage {"));
    assert!(APP.contains("GraphState.graph-view"));
    assert!(APP.contains("StudyState.in-subject"), "opening a subject still uses the existing page");
    assert!(GRAPH.contains("text: \"3D\"") && GRAPH.contains("text: \"List\""));
    assert!(GRAPH.contains("GraphState.graph-view = false;"));
    assert!(GRAPH.contains("GraphState.graph-view = true;"));
    assert!(GRAPH.contains("Fit"));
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
fn camera_motion_matches_the_web_constants() {
    assert!(CAMERA.contains("MOTION_MS: f64 = 700.0"), "700 ms ease-in-out glides");
    assert!(CAMERA.contains("AUTO_ROTATE_RESUME_MS: f64 = 3000.0"), "3 s drag pause");
    assert!(CAMERA.contains("AUTO_ROTATE_SPEED: f64 = 0.55 * 1.05"));
    assert!(CAMERA.contains("AUTO_ROTATE_RAMP_MS: f64 = 600.0"));
    assert!(CAMERA.contains("ease_in_out_cubic"));
    assert!(CAMERA.contains("FIT_RADIUS_FLOOR: f64 = 40.0"));
    assert!(CAMERA.contains("STUDY_FIT_MARGIN: f64 = 1.08"));
    assert!(MAIN.contains("Duration::from_millis(16)"), "60 fps frame budget");
    assert!(MAIN.contains("graph::tick(&app)"));
    assert!(GRAPH.contains("scroll-event(event)"), "wheel zoom is wired");
    assert!(GRAPH.contains("double-clicked"), "second click / double click opens");
}

#[test]
fn graph_colours_come_from_the_theme_and_the_view_has_no_loading_state() {
    assert!(GRAPH.contains("ThemeTokens.background"));
    assert!(GRAPH.contains("ThemeTokens.foreground"));
    assert!(GL.contains("set_dark"), "light/dark palette is applied to the underlay");
    for forbidden in ["Loading", "Spinner", "skeleton", "placeholder"] {
        assert!(!GRAPH.contains(forbidden), "graph.slint shows a loading state: {forbidden}");
    }
}
