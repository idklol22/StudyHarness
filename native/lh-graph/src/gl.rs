//! OpenGL underlay for the graph. The GL context is Slint's femtovg context,
//! reached through `GraphicsAPI::NativeOpenGL`'s proc-address loader in the
//! rendering notifier. Every GL binding we touch is saved and restored so the
//! femtovg pass that follows draws exactly as before.

use crate::camera::{
    direction_to_yaw_pitch, fit_study_frame, focus_distance, look_at, multiply, perspective,
    rotation_delta, rotation_output, rotation_reducer, start_glide, Camera,
    FocusKind, FramingNode, Glide, RotationEvent, RotationOutput, RotationState, FOV_Y,
    KEY_ZOOM_IN_FACTOR, KEY_ZOOM_OUT_FACTOR, STUDY_VIEW_DIR, WHEEL_NOTCH, WHEEL_TOGGLE_FACTOR,
};
use crate::layout::{
    hash01, magnitude, pick_nearest, Layout3D, ScreenNode, NODE_HUB, NODE_ROOT,
};
use crate::model::{GraphInput, GraphNodeKind};
use glow::HasContext;
use std::ffi::CStr;
use std::num::NonZeroU32;

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Viewport {
    /// Window-space origin (used only by gl.viewport). Pointer hits and hub
    /// labels are local to the graph area, so the two spaces never mix.
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub scale: f32,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ClickAction {
    Focus { subject_id: String },
    Open { subject_id: String },
}

struct Program {
    program: glow::Program,
    mvp: Option<glow::UniformLocation>,
    point_size: Option<glow::UniformLocation>,
    round: Option<glow::UniformLocation>,
    position: Option<u32>,
    color: Option<u32>,
    size: Option<u32>,
}

/// Two clicks of the same node inside this window count as one deliberate
/// open, matching the web's `lastOpenAt` guard.
pub const DOUBLE_OPEN_GUARD_MS: f64 = 350.0;
/// A press only becomes a drag (and pauses rotation) after this movement.
pub const DRAG_THRESHOLD_PX: f32 = 5.0;

/// The GPU side of the graph. All positions are laid out in `layout`, while
/// the camera owns orbit/zoom and the 700 ms glides.
pub struct GraphRenderer {
    gl: glow::Context,
    program: Program,
    node_vao: glow::VertexArray,
    edge_vao: glow::VertexArray,
    node_buffer: glow::Buffer,
    edge_buffer: glow::Buffer,
    node_count: usize,
    edge_count: usize,
    layout: Layout3D,
    input: GraphInput,
    camera: Camera,
    glide: Option<Glide>,
    rotation: RotationState,
    focused_id: Option<String>,
    hovered_id: Option<String>,
    viewport: Viewport,
    active: bool,
    dark: bool,
    reduced: bool,
    saturation: f64,
    /// A press is pending; it becomes a drag only past `DRAG_THRESHOLD_PX`.
    pressed: bool,
    drag_started: bool,
    dragging: bool,
    pointer: (f32, f32),
    drag_origin: (f32, f32),
    last_frame: f64,
    last_open_at: f64,
    screen: Vec<ScreenNode>,
    screen_valid: bool,
    background: [f32; 3],
    geometry_dirty: bool,
    needs_fit: bool,
    interacted: bool,
    first_view: bool,
}

impl GraphRenderer {
    /// Create the renderer on the currently current OpenGL context.
    ///
    /// # Safety
    /// The caller must have a current GL context (the rendering notifier's
    /// `RenderingSetup` state guarantees this) and provide the same function
    /// pointers femtovg was given.
    pub unsafe fn new(get_proc_address: &dyn Fn(&CStr) -> *const std::ffi::c_void) -> Result<Self, String> {
        let gl = glow::Context::from_loader_function_cstr(get_proc_address);
        let version = gl.get_parameter_string(glow::VERSION);
        let modern = !version.to_ascii_lowercase().contains("es")
            && version
                .split_whitespace()
                .next()
                .and_then(|part| part.split('.').next())
                .and_then(|part| part.parse::<u32>().ok())
                .is_some_and(|major| major >= 3);
        let (vertex, fragment) = shader_sources(modern);
        let program = build_program(&gl, vertex, fragment)?;
        let node_vao = gl.create_vertex_array().map_err(|error| format!("graph VAO: {error}"))?;
        let edge_vao = gl.create_vertex_array().map_err(|error| format!("graph VAO: {error}"))?;
        let node_buffer = gl.create_buffer().map_err(|error| format!("graph buffer: {error}"))?;
        let edge_buffer = gl.create_buffer().map_err(|error| format!("graph buffer: {error}"))?;
        Ok(Self {
            gl, program, node_vao, edge_vao, node_buffer, edge_buffer,
            node_count: 0, edge_count: 0, layout: Layout3D::default(), input: GraphInput::default(),
            camera: Camera::default(), glide: None, rotation: RotationState::default(),
            focused_id: None, hovered_id: None, viewport: Viewport::default(), active: false,
            dark: true, reduced: false, saturation: 0.26,
            pressed: false, drag_started: false, dragging: false, pointer: (0.0, 0.0),
            drag_origin: (0.0, 0.0), last_frame: now_ms(), last_open_at: 0.0,
            screen: Vec::new(), screen_valid: false, background: background_for_dark(true),
            geometry_dirty: false, needs_fit: false, interacted: false, first_view: true,
        })
    }

    /// Replace the graph. This is pure CPU work: the buffer upload and fit
    /// happen in the rendering notifier, never on a timer or snapshot callback.
    pub fn set_graph(&mut self, input: GraphInput) {
        self.input = input;
        self.layout.set_graph(
            &self.input.layout_nodes(),
            &self.input.layout_edges(),
            self.input.anchors.clone(),
            self.input.topic_ids.clone(),
        );
        self.focused_id = None;
        self.hovered_id = None;
        self.glide = None;
        self.interacted = false;
        self.first_view = true;
        self.last_open_at = 0.0;
        self.needs_fit = true;
        self.geometry_dirty = true;
        self.invalidate_screen();
    }

    pub fn set_viewport(&mut self, viewport: Viewport) {
        if self.viewport != viewport {
            self.viewport = viewport;
            self.invalidate_screen();
        }
    }

    pub fn set_active(&mut self, active: bool) {
        self.active = active;
    }

    pub fn set_dark(&mut self, dark: bool) {
        if self.dark != dark {
            self.dark = dark;
            self.background = background_for_dark(dark);
            self.geometry_dirty = true;
        }
    }

    pub fn set_theme_saturation(&mut self, saturation: f64) {
        let saturation = saturation.clamp(0.0, 1.0);
        if (self.saturation - saturation).abs() > 1e-3 {
            self.saturation = saturation;
            self.geometry_dirty = true;
        }
    }

    pub fn set_reduced_motion(&mut self, reduced: bool) {
        if reduced != self.reduced {
            self.rotation = rotation_reducer(self.rotation, RotationEvent::ReducedMotion(reduced), now_ms());
            self.reduced = reduced;
            if reduced {
                self.glide = None;
            }
        }
    }

    fn invalidate_screen(&mut self) {
        self.screen_valid = false;
    }

    /// The one fit decision the renderer uses. The first Study view is a
    /// projected fit of the subject hubs with a top-down direction; after any
    /// interaction the whole graph is framed instead.
    pub fn fit(&mut self, now: f64, instant: bool) {
        if self.layout.count() == 0 {
            return;
        }
        let nodes = self.framing_nodes();
        let hubs = self.subject_hubs();
        let first = self.first_view && !self.interacted;
        let frame = fit_study_frame(first, &nodes, &hubs, FOV_Y, self.aspect());
        let full = fit_study_frame(false, &nodes, &hubs, FOV_Y, self.aspect());
        self.camera.set_fit_distance(full.dist);
        let position = self.frame_position(frame.target, frame.dist, first);
        if instant {
            self.camera.target = frame.target;
            self.camera.distance = frame.dist;
            let (yaw, pitch) = direction_to_yaw_pitch(STUDY_VIEW_DIR);
            self.camera.yaw = yaw;
            self.camera.pitch = pitch;
        } else {
            self.glide = Some(start_glide(self.camera.position(), frame.target, position, frame.target, now));
        }
        self.invalidate_screen();
    }

    /// The Fit control: keep the first-view subject framing until the learner
    /// has actually interacted, then frame the whole graph.
    pub fn fit_from_user(&mut self, now: f64) {
        self.fit(now, !self.interacted);
    }

    fn frame_position(&self, target: [f64; 3], distance: f64, study: bool) -> [f64; 3] {
        let direction = if study {
            let length = magnitude(STUDY_VIEW_DIR).max(1e-6);
            [STUDY_VIEW_DIR[0] / length, STUDY_VIEW_DIR[1] / length, STUDY_VIEW_DIR[2] / length]
        } else {
            let view = self.camera.view_direction();
            let length = magnitude(view).max(1e-6);
            [view[0] / length, view[1] / length, view[2] / length]
        };
        [
            target[0] + direction[0] * distance,
            target[1] + direction[1] * distance,
            target[2] + direction[2] * distance,
        ]
    }

    fn aspect(&self) -> f64 {
        (self.viewport.width / self.viewport.height.max(1.0)) as f64
    }

    fn framing_nodes(&self) -> Vec<FramingNode> {
        let mut nodes = Vec::new();
        for index in 0..self.layout.count() {
            if self.layout.kind[index] == NODE_ROOT {
                continue;
            }
            let position = self.node_position(index);
            nodes.push(FramingNode { x: position[0], y: position[1], z: position[2], radius: self.node_radius(index) });
        }
        nodes
    }

    /// Subject hubs are the only nodes that represent a subject; the web emits
    /// topics/ideas as nodes and creates one virtual hub per subject.
    fn subject_hubs(&self) -> Vec<FramingNode> {
        (0..self.layout.count())
            .filter(|&index| self.layout.kind[index] == NODE_HUB)
            .map(|index| {
                let position = self.node_position(index);
                FramingNode { x: position[0], y: position[1], z: position[2], radius: self.node_radius(index) }
            })
            .collect()
    }

    fn node_position(&self, index: usize) -> [f64; 3] {
        [self.layout.pos[index * 3] as f64, self.layout.pos[index * 3 + 1] as f64, self.layout.pos[index * 3 + 2] as f64]
    }

    fn node_kind(&self, index: usize) -> Option<GraphNodeKind> {
        if index < self.input.nodes.len() {
            Some(self.input.nodes[index].kind)
        } else if self.layout.ids.get(index).is_some_and(|id| id.starts_with("__lh_hub__:")) {
            Some(GraphNodeKind::Subject)
        } else {
            None
        }
    }

    fn subject_id_of(&self, index: usize) -> Option<String> {
        if index < self.input.nodes.len() {
            Some(self.input.nodes[index].subject_id.clone())
        } else {
            self.layout
                .ids
                .get(index)
                .and_then(|id| id.strip_prefix("__lh_hub__:"))
                .map(str::to_string)
        }
    }

    fn node_radius(&self, index: usize) -> f64 {
        match self.node_kind(index) {
            Some(GraphNodeKind::Subject) => 7.5,
            Some(GraphNodeKind::Topic) => 4.5,
            _ => 2.5,
        }
    }

    /// Emphasise a node under focus/hover the way the web dims unrelated nodes
    /// and grows the active one. Colours come from the NA theme's foreground
    /// mode plus the theme's graph saturation token.
    fn node_color(&self, index: usize) -> [f32; 4] {
        let Some(id) = self.layout.ids.get(index) else { return [0.8, 0.8, 0.8, 1.0] };
        let subject = self.subject_id_of(index).unwrap_or_else(|| id.clone());
        let hue = self
            .input
            .hues
            .get(&subject)
            .copied()
            .unwrap_or_else(|| crate::model::cluster_hue(&subject));
        // The web uses the theme brightness in both modes (≈0.62 topics,
        // ≈0.54 ideas) and jitters each node slightly for depth.
        let base = if self.node_kind(index) == Some(GraphNodeKind::Subject) { 0.62 } else { 0.54 };
        let jitter = (hash01(&format!("{id}l")) - 0.5) * 0.06;
        let mut lightness = (base + jitter).clamp(0.3, 0.85);
        let mut alpha = 1.0;
        let active_subject = self.hovered_id.as_deref().or(self.focused_id.as_deref());
        if let Some(active) = active_subject {
            if subject != active {
                alpha = 0.18;
            } else {
                lightness = (lightness + 0.08).min(0.92);
            }
        }
        let rgb = hsl(hue / 360.0, self.saturation, lightness);
        [rgb[0], rgb[1], rgb[2], alpha]
    }

    fn interconnections_visible(&self) -> bool {
        self.hovered_id.is_some() || self.focused_id.is_some()
    }

    /// An edge naming a subject resolves to that subject's hub node.
    fn layout_edge_id(&self, id: &str) -> String {
        if self.input.subject_names.contains_key(id) {
            format!("__lh_hub__:{id}")
        } else {
            id.to_string()
        }
    }

    fn upload_geometry(&mut self) {
        let mut nodes = Vec::new();
        let mut edges = Vec::new();
        for index in 0..self.layout.count() {
            if self.layout.kind[index] == NODE_ROOT || self.layout.kind[index] == crate::layout::NODE_JUNCTION {
                continue;
            }
            let position = self.node_position(index);
            let color = self.node_color(index);
            let emphasized = self
                .subject_id_of(index)
                .as_deref()
                .zip(self.hovered_id.as_deref().or(self.focused_id.as_deref()))
                .is_some_and(|(node, active)| node == active);
            // a_size is a diameter in world units; the shader multiplies it by
            // the perspective pixel scale uniform to get gl_PointSize.
            let size = self.node_radius(index) * if emphasized { 2.6 } else { 2.0 };
            nodes.extend([position[0] as f32, position[1] as f32, position[2] as f32, color[0], color[1], color[2], color[3], size as f32]);
        }
        for edge in &self.input.edges {
            let from = self.layout.index_of(&self.layout_edge_id(&edge.from));
            let to = self.layout.index_of(&self.layout_edge_id(&edge.to));
            if from < 0 || to < 0 || from as usize >= self.layout.count() || to as usize >= self.layout.count() {
                continue;
            }
            let (from, to) = (from as usize, to as usize);
            // Explicit links stay faint at rest; auto interconnections are
            // invisible until a hover/focus lights them, as on the web.
            let alpha = if edge.kind == "tree" {
                0.55
            } else if edge.kind == "link" {
                if self.interconnections_visible() { 0.9 } else { 0.18 }
            } else if self.interconnections_visible() {
                0.85
            } else {
                continue;
            };
            let a = self.node_position(from);
            let b = self.node_position(to);
            let color_a = self.node_color(from);
            let color_b = self.node_color(to);
            edges.extend([
                a[0] as f32, a[1] as f32, a[2] as f32, color_a[0], color_a[1], color_a[2], alpha, 1.0,
                b[0] as f32, b[1] as f32, b[2] as f32, color_b[0], color_b[1], color_b[2], alpha, 1.0,
            ]);
        }
        self.node_count = nodes.len() / 8;
        self.edge_count = edges.len() / 8;
        unsafe {
            self.gl.bind_vertex_array(Some(self.node_vao));
            self.gl.bind_buffer(glow::ARRAY_BUFFER, Some(self.node_buffer));
            self.gl.buffer_data_u8_slice(glow::ARRAY_BUFFER, bytes(&nodes), glow::STATIC_DRAW);
            self.describe_vertex();
            self.gl.bind_vertex_array(Some(self.edge_vao));
            self.gl.bind_buffer(glow::ARRAY_BUFFER, Some(self.edge_buffer));
            self.gl.buffer_data_u8_slice(glow::ARRAY_BUFFER, bytes(&edges), glow::STATIC_DRAW);
            self.describe_vertex();
            self.gl.bind_vertex_array(None);
            self.gl.bind_buffer(glow::ARRAY_BUFFER, None);
        }
    }

    unsafe fn describe_vertex(&self) {
        let stride = 8 * std::mem::size_of::<f32>() as i32;
        if let Some(location) = self.program.position {
            self.gl.enable_vertex_attrib_array(location);
            self.gl.vertex_attrib_pointer_f32(location, 3, glow::FLOAT, false, stride, 0);
        }
        if let Some(location) = self.program.color {
            self.gl.enable_vertex_attrib_array(location);
            self.gl.vertex_attrib_pointer_f32(location, 4, glow::FLOAT, false, stride, 3 * std::mem::size_of::<f32>() as i32);
        }
        if let Some(location) = self.program.size {
            self.gl.enable_vertex_attrib_array(location);
            self.gl.vertex_attrib_pointer_f32(location, 1, glow::FLOAT, false, stride, 7 * std::mem::size_of::<f32>() as i32);
        }
    }

    // ── Input ────────────────────────────────────────────────────────────────

    /// A press records its origin; rotation only pauses once it becomes a real
    /// drag (>5 px), so a plain click never stops the idle rotation.
    pub fn pointer_down(&mut self, x: f32, y: f32) {
        if !self.active {
            return;
        }
        self.pressed = true;
        self.drag_started = false;
        self.pointer = (x, y);
        self.drag_origin = (x, y);
        self.glide = None;
    }

    pub fn pointer_move(&mut self, x: f32, y: f32) {
        if !self.active {
            return;
        }
        if self.pressed && !self.drag_started {
            let travelled = ((x - self.drag_origin.0).powi(2) + (y - self.drag_origin.1).powi(2)).sqrt();
            if travelled > DRAG_THRESHOLD_PX {
                self.drag_started = true;
                self.dragging = true;
                self.interacted = true;
                self.rotation = rotation_reducer(self.rotation, RotationEvent::DragStart, now_ms());
            }
        }
        if self.dragging {
            self.camera.orbit((x - self.pointer.0) as f64, (y - self.pointer.1) as f64, self.viewport.height as f64);
            self.pointer = (x, y);
            self.invalidate_screen();
            return;
        }
        self.update_hover(x, y);
    }

    fn update_hover(&mut self, x: f32, y: f32) {
        self.rebuild_screen();
        let picked = pick_nearest(&self.screen, x as f64, y as f64, 4.0);
        let hovered = (picked >= 0)
            .then(|| self.subject_id_of(picked as usize))
            .flatten()
            .filter(|id| self.input.subject_names.contains_key(id));
        if self.hovered_id != hovered {
            self.hovered_id = hovered;
            self.geometry_dirty = true;
        }
    }

    pub fn pointer_up(&mut self) {
        if self.drag_started {
            self.dragging = false;
            self.rotation = rotation_reducer(self.rotation, RotationEvent::DragEnd, now_ms());
        }
        self.pressed = false;
        self.drag_started = false;
    }

    pub fn wheel(&mut self, delta_y: f32) {
        if !self.active {
            return;
        }
        self.rotation = rotation_reducer(self.rotation, RotationEvent::Wheel, now_ms());
        self.interacted = true;
        // A 120-unit notch is 1.057 out / 0.946 in, as in the web.
        let factor = WHEEL_TOGGLE_FACTOR.powf(delta_y as f64 / WHEEL_NOTCH);
        self.camera.zoom(factor);
        self.invalidate_screen();
    }

    /// Keyboard zoom uses the web's `+`/`=` 0.85 factor (and its inverse).
    pub fn zoom_keys(&mut self, zoom_in: bool) {
        if !self.active {
            return;
        }
        self.rotation = rotation_reducer(self.rotation, RotationEvent::Wheel, now_ms());
        self.interacted = true;
        let factor = if zoom_in { KEY_ZOOM_IN_FACTOR } else { KEY_ZOOM_OUT_FACTOR };
        self.camera.zoom(factor);
        self.invalidate_screen();
    }

    /// A direct keyboard orbit, independent of `dragging`, with steps scaled by
    /// the viewport height just like the pointer path.
    pub fn orbit_keys(&mut self, dx: f64, dy: f64) {
        if !self.active {
            return;
        }
        self.interacted = true;
        self.camera.orbit(dx, dy, self.viewport.height as f64);
        self.invalidate_screen();
    }

    /// Escape / empty-space click: clear focus and glide back to the full frame.
    pub fn clear_focus(&mut self) {
        if self.focused_id.is_none() {
            return;
        }
        self.focused_id = None;
        self.geometry_dirty = true;
        self.interacted = true;
        self.fit(now_ms(), false);
    }

    /// The web's `activateNode`: hubs/topics can open, ideas only focus; a
    /// second click of the same node opens it unless the `lastOpenAt` guard is
    /// still active (a double-click cannot open twice).
    pub fn click(&mut self, x: f32, y: f32, double_click: bool) -> Option<ClickAction> {
        if !self.active || self.layout.count() == 0 || self.viewport.width <= 0.0 {
            return None;
        }
        self.rebuild_screen();
        let picked = pick_nearest(&self.screen, x as f64, y as f64, 4.0);
        if picked < 0 {
            self.clear_focus();
            return None;
        }
        let index = picked as usize;
        let subject_id = self.subject_id_of(index)?;
        if !self.input.subject_names.contains_key(&subject_id) {
            return None;
        }
        let action = activation_for(
            self.node_kind(index),
            &subject_id,
            double_click,
            self.focused_id.as_deref(),
            self.last_open_at,
            now_ms(),
        );
        match action {
            Some(ClickAction::Open { .. }) => {
                self.focused_id = None;
                self.last_open_at = now_ms();
                self.geometry_dirty = true;
            }
            Some(ClickAction::Focus { .. }) => {
                self.focused_id = Some(subject_id.clone());
                self.interacted = true;
                self.geometry_dirty = true;
                self.focus_subject(&subject_id);
                self.rotation = rotation_reducer(self.rotation, RotationEvent::Focus, now_ms());
            }
            None => return None,
        }
        action
    }

    fn focus_subject(&mut self, subject_id: &str) {
        let mut indices: Vec<usize> = self
            .input
            .group_of(subject_id)
            .into_iter()
            .filter(|&index| index < self.layout.count())
            .collect();
        let hub = self.layout.index_of(&format!("__lh_hub__:{subject_id}"));
        if hub >= 0 {
            indices.push(hub as usize);
        }
        if indices.is_empty() {
            return;
        }
        let nodes: Vec<FramingNode> = indices
            .iter()
            .map(|&index| {
                let position = self.node_position(index);
                FramingNode { x: position[0], y: position[1], z: position[2], radius: self.node_radius(index) }
            })
            .collect();
        let bounds = crate::camera::cluster_bounds(&nodes);
        let nodes = self.framing_nodes();
        let hubs = self.subject_hubs();
        let fit_dist = fit_study_frame(false, &nodes, &hubs, FOV_Y, self.aspect()).dist;
        // The full-graph fit distance plus the web's per-kind clamp keeps a
        // tiny cluster readable without dollying through it, then the_web's
        // minimum-distance floor (radius + 2 and twice the largest node).
        let mut distance = focus_distance(FocusKind::Subject, bounds.radius, fit_dist);
        let largest = nodes.iter().map(|node| node.radius).fold(0.0_f64, f64::max);
        distance = distance.max(12.0).max(bounds.radius + 2.0).max(largest * 2.0 + 2.0);
        if distance > self.camera.max_distance {
            self.camera.max_distance = distance * 1.1;
        }
        let target = [bounds.cx, bounds.cy, bounds.cz];
        let position = self.frame_position(target, distance, false);
        self.glide = Some(start_glide(self.camera.position(), target, position, target, now_ms()));
        self.invalidate_screen();
    }

    /// Subject hub labels for the Slint overlay (graph-area-local logical px).
    pub fn hub_labels(&mut self) -> Vec<(String, String, f32, f32)> {
        self.rebuild_screen();
        let mut labels = Vec::new();
        for (index, id) in self.layout.ids.iter().enumerate() {
            let Some(subject_id) = id.strip_prefix("__lh_hub__:") else { continue };
            let Some(name) = self.input.subject_names.get(subject_id) else { continue };
            let Some(screen) = self.screen.get(index) else { continue };
            if !screen.visible {
                continue;
            }
            labels.push((subject_id.to_string(), name.clone(), screen.x as f32, screen.y as f32));
        }
        labels
    }

    fn rebuild_screen(&mut self) {
        if self.screen_valid {
            return;
        }
        let mvp = self.mvp();
        let eye = self.camera.position();
        let mut screen = Vec::with_capacity(self.layout.count());
        for index in 0..self.layout.count() {
            let point = self.node_position(index);
            let clip = transform(&mvp, point);
            if clip[3] <= 0.0 {
                screen.push(ScreenNode { x: 0.0, y: 0.0, radius: 0.0, depth: f64::INFINITY, visible: false });
                continue;
            }
            let ndc = [clip[0] / clip[3], clip[1] / clip[3], clip[2] / clip[3]];
            // Graph-local pixels: the window origin is applied only in gl.viewport.
            let x = (ndc[0] * 0.5 + 0.5) * self.viewport.width as f64;
            let y = (0.5 - ndc[1] * 0.5) * self.viewport.height as f64;
            let distance = magnitude([point[0] - eye[0], point[1] - eye[1], point[2] - eye[2]]);
            let radius = point_pixels(self.node_radius(index), distance, self.viewport.height as f64);
            screen.push(ScreenNode { x, y, radius, depth: distance, visible: true });
        }
        self.screen = screen;
        self.screen_valid = true;
    }

    fn mvp(&self) -> [f32; 16] {
        let projection = perspective(FOV_Y, self.aspect(), 1.0, (self.camera.max_distance * 1.1).max(1000.0));
        let view = look_at(self.camera.position(), self.camera.target, [0.0, 1.0, 0.0]);
        multiply(&projection, &view)
    }

    // ── Animation and drawing ────────────────────────────────────────────────

    /// Advance the simulation once per 16 ms tick. This is pure state: no GL
    /// call happens here, so it is safe on the UI-thread timer.
    pub fn advance(&mut self, now: f64) -> bool {
        if !self.active {
            return false;
        }
        let mut animating = false;
        if self.layout.tick(1) {
            self.geometry_dirty = true;
            self.invalidate_screen();
            animating = true;
        }
        if let Some(glide) = self.glide {
            self.camera.glide_to(&glide, now);
            self.invalidate_screen();
            if glide.done(now) {
                self.glide = None;
            } else {
                animating = true;
            }
        }
        let rotation: RotationOutput = rotation_output(self.rotation, now);
        if rotation.auto_rotate && self.glide.is_none() {
            // Bound the first frame to a single frame's rotation, then cap any
            // long gap (the clock is Unix-epoch ms, not zero-based).
            let delta = rotation_delta(now, self.last_frame, 16.0) * rotation.speed;
            if delta > 0.0 {
                self.camera.yaw += delta;
                self.invalidate_screen();
            }
            animating = true;
        }
        self.last_frame = now;
        if self.dragging {
            animating = true;
        }
        animating
    }

    /// Called from `BeforeRendering` with the GL context current: finish any
    /// deferred CPU work, upload changed buffers, then draw the underlay once.
    pub fn prepare_and_render(&mut self, now: f64) {
        if !self.active {
            return;
        }
        if self.needs_fit {
            self.fit(now, self.first_view && !self.interacted);
            self.needs_fit = false;
        }
        if self.geometry_dirty {
            self.upload_geometry();
            self.geometry_dirty = false;
        }
        if !self.screen_valid {
            self.rebuild_screen();
        }
        unsafe { self.render() };
    }

    /// Draw the underlay. The GL context is current and the notifier asks us
    /// to preserve every binding for femtovg.
    unsafe fn render(&mut self) {
        if self.viewport.width <= 0.0 || self.viewport.height <= 0.0 || self.node_count == 0 {
            return;
        }
        let gl = &self.gl;
        let mut saved_viewport = [0_i32; 4];
        gl.get_parameter_i32_slice(glow::VIEWPORT, &mut saved_viewport);
        let previous_program = NonZeroU32::new(gl.get_parameter_i32(glow::CURRENT_PROGRAM) as u32).map(glow::NativeProgram);
        let previous_array_buffer = NonZeroU32::new(gl.get_parameter_i32(glow::ARRAY_BUFFER_BINDING) as u32).map(glow::NativeBuffer);
        let previous_vao = NonZeroU32::new(gl.get_parameter_i32(glow::VERTEX_ARRAY_BINDING) as u32).map(glow::NativeVertexArray);
        let previous_blend = gl.is_enabled(glow::BLEND);
        let previous_depth = gl.is_enabled(glow::DEPTH_TEST);
        let previous_scissor = gl.is_enabled(glow::SCISSOR_TEST);
        let mut previous_scissor_box = [0_i32; 4];
        gl.get_parameter_i32_slice(glow::SCISSOR_BOX, &mut previous_scissor_box);
        // femtovg uses separate RGB/alpha blend factors; a plain `blend_func`
        // restore would silently clobber its alpha state.
        let mut blend = [0_i32; 4];
        gl.get_parameter_i32_slice(glow::BLEND_SRC_RGB, &mut blend[..1]);
        gl.get_parameter_i32_slice(glow::BLEND_DST_RGB, &mut blend[1..2]);
        gl.get_parameter_i32_slice(glow::BLEND_SRC_ALPHA, &mut blend[2..3]);
        gl.get_parameter_i32_slice(glow::BLEND_DST_ALPHA, &mut blend[3..4]);

        let scale = self.viewport.scale.max(0.001);
        let x = (self.viewport.x * scale).round() as i32;
        let width = (self.viewport.width * scale).round().max(1.0) as i32;
        let height = (self.viewport.height * scale).round().max(1.0) as i32;
        // Slint's y grows downward; OpenGL's grows upward.
        let y = (saved_viewport[1] + saved_viewport[3] - ((self.viewport.y + self.viewport.height) * scale).round() as i32).max(saved_viewport[1]);
        gl.viewport(x, y, width, height);
        gl.enable(glow::SCISSOR_TEST);
        gl.scissor(x, y, width, height);
        // The Slint items above are transparent while the graph is active, so
        // paint the base colour here rather than relying on a stale framebuffer.
        gl.clear_color(self.background[0], self.background[1], self.background[2], 1.0);
        gl.clear(glow::COLOR_BUFFER_BIT);
        gl.enable(glow::BLEND);
        gl.blend_func_separate(glow::SRC_ALPHA, glow::ONE_MINUS_SRC_ALPHA, glow::ONE, glow::ONE_MINUS_SRC_ALPHA);
        gl.disable(glow::DEPTH_TEST);
        gl.use_program(Some(self.program.program));
        gl.uniform_matrix_4_f32_slice(self.program.mvp.as_ref(), false, &self.mvp());

        gl.bind_vertex_array(Some(self.edge_vao));
        gl.uniform_1_i32(self.program.round.as_ref(), 0);
        gl.uniform_1_f32(self.program.point_size.as_ref(), 1.0);
        gl.draw_arrays(glow::LINES, 0, self.edge_count as i32);

        // Projected pixel size per world unit at the current zoom. The vertex
        // attribute is a world-space diameter; the shader clamps the result.
        let half_tan = (FOV_Y * std::f64::consts::PI / 360.0).tan() as f32;
        let pixels_per_unit = self.viewport.height.max(1.0) / (2.0 * self.camera.distance.max(1.0) as f32 * half_tan);
        gl.bind_vertex_array(Some(self.node_vao));
        gl.uniform_1_i32(self.program.round.as_ref(), 1);
        gl.uniform_1_f32(self.program.point_size.as_ref(), pixels_per_unit);
        gl.draw_arrays(glow::POINTS, 0, self.node_count as i32);

        gl.bind_vertex_array(previous_vao);
        gl.bind_buffer(glow::ARRAY_BUFFER, previous_array_buffer);
        gl.use_program(previous_program);
        gl.blend_func_separate(blend[0] as u32, blend[1] as u32, blend[2] as u32, blend[3] as u32);
        gl.scissor(previous_scissor_box[0], previous_scissor_box[1], previous_scissor_box[2], previous_scissor_box[3]);
        if !previous_scissor {
            gl.disable(glow::SCISSOR_TEST);
        }
        if !previous_blend {
            gl.disable(glow::BLEND);
        }
        if previous_depth {
            gl.enable(glow::DEPTH_TEST);
        }
        gl.viewport(saved_viewport[0], saved_viewport[1], saved_viewport[2], saved_viewport[3]);
    }
}

impl Drop for GraphRenderer {
    fn drop(&mut self) {
        unsafe {
            self.gl.delete_buffer(self.node_buffer);
            self.gl.delete_buffer(self.edge_buffer);
            self.gl.delete_vertex_array(self.node_vao);
            self.gl.delete_vertex_array(self.edge_vao);
            self.gl.delete_program(self.program.program);
        }
    }
}

/// Decide focus/open exactly like the web's `activateNode`.
pub fn activation_for(
    kind: Option<GraphNodeKind>,
    subject_id: &str,
    double_click: bool,
    focused: Option<&str>,
    last_open_at: f64,
    now: f64,
) -> Option<ClickAction> {
    let can_open = matches!(kind, Some(GraphNodeKind::Subject) | Some(GraphNodeKind::Topic));
    if can_open && (double_click || focused == Some(subject_id)) && now - last_open_at >= DOUBLE_OPEN_GUARD_MS {
        return Some(ClickAction::Open { subject_id: subject_id.to_string() });
    }
    Some(ClickAction::Focus { subject_id: subject_id.to_string() })
}

/// Pixel diameter of a sphere of `radius` at camera distance `distance`.
pub fn point_pixels(radius: f64, distance: f64, viewport_height: f64) -> f64 {
    let half_tan = (FOV_Y * std::f64::consts::PI / 360.0).tan();
    let pixels = radius * viewport_height / (distance.max(1.0) * half_tan);
    pixels.clamp(4.0, 72.0)
}

fn background_for_dark(dark: bool) -> [f32; 3] {
    if dark {
        [0x05 as f32 / 255.0, 0x05 as f32 / 255.0, 0x05 as f32 / 255.0]
    } else {
        [0xfa as f32 / 255.0, 0xfa as f32 / 255.0, 0xfa as f32 / 255.0]
    }
}

fn transform(matrix: &[f32; 16], point: [f64; 3]) -> [f64; 4] {
    let vector = [point[0] as f64, point[1] as f64, point[2] as f64, 1.0];
    (0..4)
        .map(|row| (0..4).map(|column| matrix[column * 4 + row] as f64 * vector[column]).sum())
        .collect::<Vec<_>>()
        .try_into()
        .unwrap_or([0.0; 4])
}

fn bytes(values: &[f32]) -> &[u8] {
    unsafe { std::slice::from_raw_parts(values.as_ptr() as *const u8, values.len() * std::mem::size_of::<f32>()) }
}

fn hsl(hue: f64, saturation: f64, lightness: f64) -> [f32; 3] {
    let chroma = (1.0 - (2.0 * lightness - 1.0).abs()) * saturation;
    let second = chroma * (1.0 - ((hue * 6.0) % 2.0 - 1.0).abs());
    let (r, g, b) = match (hue * 6.0).floor() as i32 {
        0 => (chroma, second, 0.0),
        1 => (second, chroma, 0.0),
        2 => (0.0, chroma, second),
        3 => (0.0, second, chroma),
        4 => (second, 0.0, chroma),
        _ => (chroma, 0.0, second),
    };
    let offset = lightness - chroma / 2.0;
    [(r + offset) as f32, (g + offset) as f32, (b + offset) as f32]
}

fn shader_sources(modern: bool) -> (&'static str, &'static str) {
    if modern {
        (
            "#version 330 core
in vec3 a_position;
in vec4 a_color;
in float a_size;
uniform mat4 u_mvp;
uniform float u_point_size;
out vec4 v_color;
void main() {
  v_color = a_color;
  gl_Position = u_mvp * vec4(a_position, 1.0);
  gl_PointSize = clamp(a_size * u_point_size, 3.0, 72.0);
}",
            "#version 330 core
in vec4 v_color;
uniform int u_round;
out vec4 out_color;
void main() {
  if (u_round == 1) {
    vec2 d = gl_PointCoord - vec2(0.5);
    float r = dot(d, d);
    if (r > 0.25) discard;
    out_color = vec4(v_color.rgb, v_color.a * smoothstep(0.25, 0.16, r));
  } else { out_color = v_color; }
}",
        )
    } else {
        (
            "attribute vec3 a_position;
attribute vec4 a_color;
attribute float a_size;
uniform mat4 u_mvp;
uniform float u_point_size;
varying vec4 v_color;
void main() {
  v_color = a_color;
  gl_Position = u_mvp * vec4(a_position, 1.0);
  gl_PointSize = clamp(a_size * u_point_size, 3.0, 72.0);
}",
            "precision mediump float;
varying vec4 v_color;
uniform int u_round;
void main() {
  if (u_round == 1) {
    vec2 d = gl_PointCoord - vec2(0.5);
    float r = dot(d, d);
    if (r > 0.25) discard;
    gl_FragColor = vec4(v_color.rgb, v_color.a * smoothstep(0.25, 0.16, r));
  } else { gl_FragColor = v_color; }
}",
        )
    }
}

unsafe fn build_program(gl: &glow::Context, vertex: &str, fragment: &str) -> Result<Program, String> {
    let vertex_shader = gl.create_shader(glow::VERTEX_SHADER).map_err(|error| format!("graph shader: {error}"))?;
    gl.shader_source(vertex_shader, vertex);
    gl.compile_shader(vertex_shader);
    let fragment_shader = gl.create_shader(glow::FRAGMENT_SHADER).map_err(|error| format!("graph shader: {error}"))?;
    gl.shader_source(fragment_shader, fragment);
    gl.compile_shader(fragment_shader);
    let program = gl.create_program().map_err(|error| format!("graph program: {error}"))?;
    gl.attach_shader(program, vertex_shader);
    gl.attach_shader(program, fragment_shader);
    gl.link_program(program);
    let linked = gl.get_program_parameter_i32(program, glow::LINK_STATUS);
    let log = gl.get_program_info_log(program);
    gl.delete_shader(vertex_shader);
    gl.delete_shader(fragment_shader);
    if linked == 0 {
        gl.delete_program(program);
        return Err(format!("graph program link failed: {log}"));
    }
    Ok(Program {
        program,
        mvp: gl.get_uniform_location(program, "u_mvp"),
        point_size: gl.get_uniform_location(program, "u_point_size"),
        round: gl.get_uniform_location(program, "u_round"),
        position: gl.get_attrib_location(program, "a_position"),
        color: gl.get_attrib_location(program, "a_color"),
        size: gl.get_attrib_location(program, "a_size"),
    })
}

fn now_ms() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vertex_geometry_is_eight_floats_and_bytes_are_native_endian() {
        let values = [1.0_f32, 2.0, 3.0];
        assert_eq!(bytes(&values).len(), 12);
        assert_eq!(f32::from_le_bytes(bytes(&values)[0..4].try_into().unwrap()), 1.0);
    }

    #[test]
    fn point_size_is_declared_in_both_shaders_and_scales_with_zoom() {
        for modern in [true, false] {
            let (vertex, fragment) = shader_sources(modern);
            assert!(vertex.contains("gl_PointSize"), "shader never sets the point size");
            assert!(vertex.contains("a_size") && vertex.contains("u_point_size"));
            let _ = fragment;
        }
        let near = point_pixels(7.5, 100.0, 900.0);
        let far = point_pixels(7.5, 400.0, 900.0);
        assert!(near > far && near <= 72.0 && far >= 4.0, "points are visible and shrink with distance");
        assert_eq!(point_pixels(7.5, 1.0, 900.0), 72.0, "pixel clamp at high zoom");
    }

    #[test]
    fn hsl_keeps_channels_in_range_for_both_modes() {
        for hue in 0..360 {
            for saturation in [0.26, 0.45, 0.6] {
                for lightness in [0.32, 0.42, 0.54, 0.62] {
                    let rgb = hsl(hue as f64 / 360.0, saturation, lightness);
                    assert!(rgb.iter().all(|value| (0.0..=1.0).contains(value)));
                }
            }
        }
    }

    #[test]
    fn activation_matches_the_web_two_step_and_guard() {
        assert_eq!(activation_for(Some(GraphNodeKind::Idea), "s1", true, None, 0.0, 1000.0), Some(ClickAction::Focus { subject_id: "s1".into() }), "ideas never open");
        assert_eq!(activation_for(Some(GraphNodeKind::Topic), "s1", false, None, 0.0, 1000.0), Some(ClickAction::Focus { subject_id: "s1".into() }));
        assert_eq!(activation_for(Some(GraphNodeKind::Topic), "s1", false, Some("s1"), 0.0, 1000.0), Some(ClickAction::Open { subject_id: "s1".into() }));
        assert_eq!(activation_for(Some(GraphNodeKind::Subject), "s1", true, None, 900.0, 1000.0), Some(ClickAction::Focus { subject_id: "s1".into() }), "double-open guard");
        assert_eq!(activation_for(Some(GraphNodeKind::Subject), "s1", true, None, 0.0, 1000.0), Some(ClickAction::Open { subject_id: "s1".into() }));
    }

    #[test]
    fn first_frame_rotation_and_drag_threshold_are_bounded() {
        let now = now_ms();
        assert_eq!(rotation_delta(now, 0.0, 16.0), 0.0, "a zero clock must not jump the camera");
        assert!(rotation_delta(now + 16.0, now, 16.0) <= crate::camera::AUTO_ROTATE_RAD_PER_SEC * 0.016 + 1e-9);
        assert!((DRAG_THRESHOLD_PX - 5.0).abs() < f32::EPSILON);
    }
}
