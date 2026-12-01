//! Pure camera maths, motion and the idle-rotation state machine.
//! Ported from `src/core/graph-3d-{motion,rotation,focus}.ts` and the framing
//! helpers in `components/graph-3d-layout.ts` so the native graph moves exactly
//! like the web one: 700 ms ease-in-out glides and a 3 s drag pause.

use crate::layout::Vec3;

pub const MOTION_MS: f64 = 700.0;
pub const AUTO_ROTATE_SPEED: f64 = 0.55 * 1.05; // three.js OrbitControls units
pub const AUTO_ROTATE_RESUME_MS: f64 = 3000.0;
pub const AUTO_ROTATE_RAMP_MS: f64 = 600.0;
/// OrbitControls advances 2π/60/60 radians per frame at 60 fps, so the web's
/// speed unit converts to this angular velocity in radians/second.
pub const AUTO_ROTATE_RAD_PER_SEC: f64 = std::f64::consts::PI * 2.0 * AUTO_ROTATE_SPEED / 60.0;

pub const FIT_RADIUS_FLOOR: f64 = 40.0;
pub const STUDY_FIT_MARGIN: f64 = 1.08;
pub const DEFAULT_FIT_MARGIN: f64 = 0.92;
/// The web's Study framing uses a projected fit with a 10% margin.
pub const STUDY_FIT_MARGIN_PROJECTED: f64 = 1.1;
pub const FOV_Y: f64 = 50.0;
/// OrbitControls' `rotateSpeed` and wheel scale, ported from the web graph.
pub const ROTATE_SPEED: f64 = 0.75;
pub const WHEEL_NOTCH: f64 = 120.0;
pub const WHEEL_TOGGLE_FACTOR: f64 = 1.057;
pub const KEY_ZOOM_IN_FACTOR: f64 = 0.85;
pub const KEY_ZOOM_OUT_FACTOR: f64 = 1.18;
/// OrbitControls clamps the radius to `fitDist * 5`, never a fixed world size.
pub const FIT_MAX_DISTANCE_FACTOR: f64 = 5.0;
/// The web's initial Study camera direction: `dir.set(0.22, 1, 0.42)`.
pub const STUDY_VIEW_DIR: Vec3 = [0.22, 1.0, 0.42];

/// Radians turned per pixel for a viewport of `height` logical pixels — three.js
/// OrbitControls uses `2π * dx / clientHeight * rotateSpeed`, so sensitivity no
/// longer changes with the window size.
pub fn orbit_step(dx: f64, height: f64) -> f64 {
    std::f64::consts::PI * 2.0 * ROTATE_SPEED * dx / height.max(1.0)
}

/// The first frame's idle rotation is at most one 16 ms frame's worth: a clock
/// that jumps from zero to Unix-epoch milliseconds must never add ~10⁸ radians.
pub fn rotation_delta(now: f64, last: f64, frame_ms: f64) -> f64 {
    if last <= 0.0 {
        0.0
    } else {
        let elapsed = (now - last).clamp(0.0, frame_ms.max(0.0));
        AUTO_ROTATE_RAD_PER_SEC * elapsed / 1000.0
    }
}

/// Convert a view direction into the yaw/pitch pair the camera stores.
pub fn direction_to_yaw_pitch(direction: Vec3) -> (f64, f64) {
    let length = magnitude_vec(direction).max(1e-9);
    (direction[0].atan2(direction[2]), (direction[1] / length).clamp(-1.0, 1.0).asin())
}

fn magnitude_vec(v: Vec3) -> f64 {
    (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt()
}

pub const FRAME_FILL_SUBJECT: f64 = 0.7;
pub const FRAME_FILL_TOPIC: f64 = 0.6;
pub const FRAME_FILL_IDEA: f64 = 0.5;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FocusKind {
    Subject,
    Topic,
    Idea,
    Root,
}

impl FocusKind {
    pub fn fill(self) -> f64 {
        match self {
            Self::Subject | Self::Root => FRAME_FILL_SUBJECT,
            Self::Topic => FRAME_FILL_TOPIC,
            Self::Idea => FRAME_FILL_IDEA,
        }
    }

    pub fn min_fit(self) -> f64 {
        match self {
            Self::Subject | Self::Root => 0.45,
            Self::Topic => 0.3,
            Self::Idea => 0.2,
        }
    }
}

pub fn clamp01(value: f64) -> f64 {
    if value.is_nan() { 0.0 } else { value.clamp(0.0, 1.0) }
}

/// Camera distance that frames a sphere of `radius` with a margin.
pub fn fit_distance(radius: f64, fov_degrees: f64, aspect: f64, margin: f64) -> f64 {
    let half_v = fov_degrees * std::f64::consts::PI / 360.0;
    let half_h = (half_v.tan() * aspect.max(0.3)).atan();
    radius * margin / half_v.min(half_h).sin()
}

pub fn study_fit_distance(radius: f64, fov_degrees: f64, aspect: f64) -> f64 {
    fit_distance(radius, fov_degrees, aspect, STUDY_FIT_MARGIN)
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct FramingNode {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub radius: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct ClusterBounds {
    pub cx: f64,
    pub cy: f64,
    pub cz: f64,
    pub radius: f64,
}

/// Bounding sphere of node spheres: the centre is their mean position and the
/// radius reaches the furthest node's surface.
pub fn cluster_bounds(nodes: &[FramingNode]) -> ClusterBounds {
    if nodes.is_empty() {
        return ClusterBounds::default();
    }
    let mut centre = [0.0; 3];
    for node in nodes {
        centre[0] += node.x;
        centre[1] += node.y;
        centre[2] += node.z;
    }
    for value in &mut centre {
        *value /= nodes.len() as f64;
    }
    let mut radius = 0.0_f64;
    for node in nodes {
        radius = radius.max(
            ((node.x - centre[0]).powi(2) + (node.y - centre[1]).powi(2) + (node.z - centre[2]).powi(2)).sqrt()
                + node.radius.max(0.0),
        );
    }
    ClusterBounds { cx: centre[0], cy: centre[1], cz: centre[2], radius }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FitFrame {
    pub target: Vec3,
    pub radius: f64,
    pub dist: f64,
}

/// The one fit decision the renderer uses. The first Study view frames only
/// the subject hubs; every other fit frames the whole graph.
pub fn fit_target_frame(
    study: bool,
    first_view: bool,
    nodes: &[FramingNode],
    subjects: ClusterBounds,
    fov_degrees: f64,
    aspect: f64,
) -> FitFrame {
    let use_subjects = study && first_view;
    let bounds = if use_subjects {
        subjects
    } else {
        cluster_bounds(nodes)
    };
    let target = [bounds.cx, bounds.cy, bounds.cz];
    let radius = if use_subjects {
        FIT_RADIUS_FLOOR.max(bounds.radius)
    } else {
        nodes
            .iter()
            .map(|node| ((node.x - target[0]).powi(2) + (node.y - target[1]).powi(2) + (node.z - target[2]).powi(2)).sqrt())
            .fold(FIT_RADIUS_FLOOR, f64::max)
    };
    let margin = if study { STUDY_FIT_MARGIN } else { DEFAULT_FIT_MARGIN };
    FitFrame { target, radius, dist: fit_distance(radius, fov_degrees, aspect, margin) }
}

/// Distance at which a sphere of `radius` fills `fill` of the viewport height.
pub fn frame_distance(radius: f64, fov_y: f64, fill: f64) -> f64 {
    if radius <= 0.0 || fov_y <= 0.0 || fill <= 0.0 {
        return 0.0;
    }
    let k = fill * (fov_y * std::f64::consts::PI / 360.0).tan();
    radius * (1.0 + 1.0 / (k * k)).sqrt()
}

/// Focus dolly with the per-kind floor that keeps a tiny cluster readable.
pub fn focus_distance(kind: FocusKind, cluster_radius: f64, fit_dist: f64) -> f64 {
    if !fit_dist.is_finite() || fit_dist <= 0.0 {
        return 0.0;
    }
    let radius = if cluster_radius.is_finite() && cluster_radius > 0.0 { cluster_radius } else { 0.0 };
    frame_distance(radius, FOV_Y, kind.fill()).max(fit_dist * kind.min_fit())
}

/// Camera-plane fit (T121): a ring spread through depth wastes most of the
/// screen when fitted as a sphere, so fit its projected extent instead.
pub fn projected_fit(nodes: &[Vec3], view_dir: Vec3, up: Vec3, fov_degrees: f64, aspect: f64, margin: f64) -> (Vec3, f64) {
    let fov = if fov_degrees.is_finite() && fov_degrees > 0.0 && fov_degrees < 179.0 { fov_degrees } else { 50.0 };
    let ar = if aspect.is_finite() { aspect } else { 1.6 };
    let m = if margin.is_finite() && margin > 0.0 && margin < 1e6 { margin } else { STUDY_FIT_MARGIN_PROJECTED };
    let floor_distance = fit_distance(FIT_RADIUS_FLOOR, fov, ar, m);
    let fallback = || ([0.0, 0.0, 0.0], floor_distance);
    if nodes.is_empty() {
        return fallback();
    }
    let length = |v: Vec3| (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    let norm = |v: Vec3| {
        let len = length(v);
        if len < 1e-9 { [0.0, 0.0, 1.0] } else { [v[0] / len, v[1] / len, v[2] / len] }
    };
    let z = norm(view_dir);
    let mut x = [up[1] * z[2] - up[2] * z[1], up[2] * z[0] - up[0] * z[2], up[0] * z[1] - up[1] * z[0]];
    if length(x) < 1e-9 {
        return ([0.0, 0.0, 0.0], floor_distance);
    }
    x = norm(x);
    let y = norm([z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]]);
    let (mut min_r, mut max_r, mut min_u, mut max_u, mut sum_w) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY, 0.0);
    for node in nodes {
        if !node.iter().all(|value| value.is_finite()) {
            return fallback();
        }
        let r = node[0] * x[0] + node[1] * x[1] + node[2] * x[2];
        let u = node[0] * y[0] + node[1] * y[1] + node[2] * y[2];
        let w = node[0] * z[0] + node[1] * z[1] + node[2] * z[2];
        min_r = min_r.min(r);
        max_r = max_r.max(r);
        min_u = min_u.min(u);
        max_u = max_u.max(u);
        sum_w += w;
    }
    let (r_mid, u_mid, w_mid) = ((max_r + min_r) / 2.0, (max_u + min_u) / 2.0, sum_w / nodes.len() as f64);
    let target = [
        r_mid * x[0] + u_mid * y[0] + w_mid * z[0],
        r_mid * x[1] + u_mid * y[1] + w_mid * z[1],
        r_mid * x[2] + u_mid * y[2] + w_mid * z[2],
    ];
    if !target.iter().all(|value| value.is_finite()) {
        return fallback();
    }
    let v_half = fov * std::f64::consts::PI / 360.0;
    let tan_v = v_half.tan();
    let tan_h = (v_half.tan() * ar.max(0.3)).atan().tan();
    let mut dist = floor_distance;
    for node in nodes {
        let delta = [node[0] - target[0], node[1] - target[1], node[2] - target[2]];
        let r = delta[0] * x[0] + delta[1] * x[1] + delta[2] * x[2];
        let u = delta[0] * y[0] + delta[1] * y[1] + delta[2] * y[2];
        let w = delta[0] * z[0] + delta[1] * z[1] + delta[2] * z[2];
        dist = dist.max(w + u.abs() * m / tan_v).max(w + r.abs() * m / tan_h);
    }
    (target, if dist.is_finite() { dist } else { floor_distance })
}

/// The Study frame the web uses: a projected fit of the subject hubs on the
/// first view, or of the whole graph after the first interaction. The camera
/// looks down `STUDY_VIEW_DIR`, matching `dir.set(0.22, 1, 0.42)`.
pub fn fit_study_frame(
    first_view: bool,
    nodes: &[FramingNode],
    hubs: &[FramingNode],
    fov_degrees: f64,
    aspect: f64,
) -> FitFrame {
    let source: Vec<Vec3> = if first_view && !hubs.is_empty() {
        hubs.iter().map(|node| [node.x, node.y, node.z]).collect()
    } else {
        nodes.iter().map(|node| [node.x, node.y, node.z]).collect()
    };
    let (target, dist) = projected_fit(&source, STUDY_VIEW_DIR, [0.0, 1.0, 0.0], fov_degrees, aspect, STUDY_FIT_MARGIN_PROJECTED);
    let radius = if first_view && !hubs.is_empty() {
        FIT_RADIUS_FLOOR.max(cluster_bounds(hubs).radius)
    } else {
        FIT_RADIUS_FLOOR.max(cluster_bounds(nodes).radius)
    };
    FitFrame { target, radius, dist }
}

// ── Glide (700 ms ease-in-out cubic) ────────────────────────────────────────

pub fn ease_in_out_cubic(t: f64) -> f64 {
    let t = clamp01(t);
    if t < 0.5 { 4.0 * t * t * t } else { 1.0 - (-2.0 * t + 2.0).powi(3) / 2.0 }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Glide {
    pub start: f64,
    pub duration_ms: f64,
    pub from_pos: Vec3,
    pub to_pos: Vec3,
    pub from_target: Vec3,
    pub to_target: Vec3,
}

impl Glide {
    pub fn progress(&self, now: f64) -> f64 {
        if self.duration_ms <= 0.0 { 1.0 } else { ease_in_out_cubic((now - self.start) / self.duration_ms) }
    }

    pub fn done(&self, now: f64) -> bool {
        self.duration_ms <= 0.0 || now - self.start >= self.duration_ms
    }
}

pub fn start_glide(from_pos: Vec3, from_target: Vec3, to_pos: Vec3, to_target: Vec3, now: f64) -> Glide {
    Glide { start: now, duration_ms: MOTION_MS, from_pos, to_pos, from_target, to_target }
}

pub fn camera_at(glide: &Glide, now: f64) -> (Vec3, Vec3) {
    let t = glide.progress(now);
    let mix = |from: Vec3, to: Vec3| [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, from[2] + (to[2] - from[2]) * t];
    (mix(glide.from_pos, glide.to_pos), mix(glide.from_target, glide.to_target))
}

// ── Idle rotation: only a real drag pauses it; resumes after 3 s ────────────

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RotationState {
    pub dragging: bool,
    pub drag_ended_at: Option<f64>,
    pub locked: bool,
    pub battery: bool,
    pub reduced_motion: bool,
}

impl Default for RotationState {
    fn default() -> Self {
        Self { dragging: false, drag_ended_at: None, locked: false, battery: false, reduced_motion: false }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum RotationEvent {
    DragStart,
    DragEnd,
    Hover,
    Wheel,
    Focus,
    Lock(bool),
    Power(bool),
    ReducedMotion(bool),
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RotationOutput {
    pub auto_rotate: bool,
    /// Fraction of the web's full idle speed (ramps back up over 600 ms).
    pub speed: f64,
    pub resume_at: Option<f64>,
}

pub fn rotation_reducer(state: RotationState, event: RotationEvent, now: f64) -> RotationState {
    match event {
        RotationEvent::DragStart if !state.dragging => RotationState { dragging: true, ..state },
        RotationEvent::DragEnd if state.dragging => RotationState { dragging: false, drag_ended_at: Some(now), ..state },
        // Hover, wheel and focus never stop rotation or touch the pause timer.
        RotationEvent::Hover | RotationEvent::Wheel | RotationEvent::Focus => state,
        RotationEvent::Lock(locked) => RotationState {
            locked,
            drag_ended_at: if !locked && state.locked { Some(now) } else { state.drag_ended_at },
            ..state
        },
        RotationEvent::Power(battery) => RotationState {
            battery,
            drag_ended_at: if !battery && state.battery { Some(now) } else { state.drag_ended_at },
            ..state
        },
        RotationEvent::ReducedMotion(reduced) => RotationState {
            reduced_motion: reduced,
            drag_ended_at: if !reduced && state.reduced_motion { Some(now) } else { state.drag_ended_at },
            ..state
        },
        _ => state,
    }
}

pub fn rotation_output(state: RotationState, now: f64) -> RotationOutput {
    let blocked = state.locked || state.battery || state.reduced_motion || state.dragging;
    let resume_at = state.drag_ended_at.map(|ended| ended + AUTO_ROTATE_RESUME_MS);
    let auto_rotate = !blocked && resume_at.is_none_or(|at| now >= at);
    let speed = if auto_rotate {
        match resume_at {
            None => 1.0,
            Some(at) => ease_in_out_cubic((now - at) / AUTO_ROTATE_RAMP_MS),
        }
    } else {
        0.0
    };
    RotationOutput { auto_rotate, speed, resume_at }
}

/// First click focuses a subject/topic cluster; the second click of the same
/// still-focused id opens it. A double-click always opens.
pub fn focus_action(previous: Option<&str>, clicked: &str, double_click: bool) -> &'static str {
    if double_click || previous == Some(clicked) { "open" } else { "focus" }
}

// ── Orbit camera and matrices used by the GL renderer ───────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct Camera {
    pub target: Vec3,
    pub yaw: f64,
    pub pitch: f64,
    pub distance: f64,
    /// The web's `fitDist * 5` ceiling, refreshed whenever the graph is fitted.
    pub max_distance: f64,
}

impl Default for Camera {
    fn default() -> Self {
        let (yaw, pitch) = direction_to_yaw_pitch(STUDY_VIEW_DIR);
        Self { target: [0.0; 3], yaw, pitch, distance: 480.0, max_distance: 50_000.0 }
    }
}

impl Camera {
    pub fn position(&self) -> Vec3 {
        let cos_pitch = self.pitch.cos();
        [
            self.target[0] + self.distance * cos_pitch * self.yaw.sin(),
            self.target[1] + self.distance * self.pitch.sin(),
            self.target[2] + self.distance * cos_pitch * self.yaw.cos(),
        ]
    }

    /// Orbit by a pointer/keyboard delta, scaled by the viewport height as in
    /// three.js OrbitControls (a fixed rad/px made sensitivity window-dependent).
    pub fn orbit(&mut self, dx: f64, dy: f64, viewport_height: f64) {
        let step = orbit_step(1.0, viewport_height);
        self.yaw -= orbit_step(dx, viewport_height);
        self.pitch = (self.pitch + dy * step).clamp(-1.45, 1.45);
    }

    pub fn zoom(&mut self, factor: f64) {
        self.distance = (self.distance * factor).clamp(12.0, self.max_distance.max(12.0));
    }

    pub fn set_fit_distance(&mut self, fit_dist: f64) {
        if fit_dist.is_finite() && fit_dist > 0.0 {
            self.max_distance = fit_dist * FIT_MAX_DISTANCE_FACTOR;
        }
    }

    pub fn glide_to(&mut self, glide: &Glide, now: f64) {
        let (position, target) = camera_at(glide, now);
        let delta = [position[0] - target[0], position[1] - target[1], position[2] - target[2]];
        self.distance = (delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]).sqrt().max(12.0);
        self.target = target;
        self.yaw = delta[0].atan2(delta[2]);
        self.pitch = (delta[1] / self.distance).asin().clamp(-1.45, 1.45);
    }

    pub fn view_direction(&self) -> Vec3 {
        let position = self.position();
        [position[0] - self.target[0], position[1] - self.target[1], position[2] - self.target[2]]
    }
}

/// Column-major perspective matrix (the layout glMatrix convention).
pub fn perspective(fov_y_degrees: f64, aspect: f64, near: f64, far: f64) -> [f32; 16] {
    let f = 1.0 / (fov_y_degrees * std::f64::consts::PI / 360.0).tan();
    let mut out = [0.0_f32; 16];
    out[0] = (f / aspect.max(0.0001)) as f32;
    out[5] = f as f32;
    out[10] = ((far + near) / (near - far)) as f32;
    out[11] = -1.0;
    out[14] = (2.0 * far * near / (near - far)) as f32;
    out
}

/// Column-major look-at matrix.
pub fn look_at(eye: Vec3, target: Vec3, up: Vec3) -> [f32; 16] {
    let norm = |v: Vec3| {
        let length = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
        [v[0] / length, v[1] / length, v[2] / length]
    };
    let z = norm([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]]);
    let cross = |a: Vec3, b: Vec3| [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    let x = norm(cross(up, z));
    let y = cross(z, x);
    [
        x[0] as f32, y[0] as f32, z[0] as f32, 0.0,
        x[1] as f32, y[1] as f32, z[1] as f32, 0.0,
        x[2] as f32, y[2] as f32, z[2] as f32, 0.0,
        -(x[0] * eye[0] + x[1] * eye[1] + x[2] * eye[2]) as f32,
        -(y[0] * eye[0] + y[1] * eye[1] + y[2] * eye[2]) as f32,
        -(z[0] * eye[0] + z[1] * eye[1] + z[2] * eye[2]) as f32,
        1.0,
    ]
}

pub fn multiply(a: &[f32; 16], b: &[f32; 16]) -> [f32; 16] {
    let mut out = [0.0_f32; 16];
    for column in 0..4 {
        for row in 0..4 {
            out[column * 4 + row] = (0..4).map(|k| a[k * 4 + row] * b[column * 4 + k]).sum();
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fit_frame_uses_the_subject_bounds_on_first_view() {
        let nodes = [FramingNode { x: 300.0, y: 0.0, z: 0.0, radius: 10.0 }];
        let subjects = ClusterBounds { cx: 40.0, cy: 2.0, cz: -3.0, radius: 90.0 };
        let first = fit_target_frame(true, true, &nodes, subjects, FOV_Y, 1.6);
        assert_eq!(first.target, [40.0, 2.0, -3.0]);
        assert_eq!(first.radius, 90.0);
        assert!((first.dist - 90.0 * STUDY_FIT_MARGIN / (25.0_f64.to_radians().sin())).abs() < 1e-6);
        let later = fit_target_frame(true, false, &nodes, subjects, FOV_Y, 1.6);
        assert_eq!(later.target, [300.0, 0.0, 0.0]);
        assert_eq!(later.radius, FIT_RADIUS_FLOOR, "a single node still gets the radius floor");
        assert!(later.dist > 0.0);
    }

    #[test]
    fn framing_and_focus_are_finite_and_kind_aware() {
        assert_eq!(frame_distance(100.0, FOV_Y, FRAME_FILL_SUBJECT) < frame_distance(100.0, FOV_Y, FRAME_FILL_IDEA), true);
        assert_eq!(focus_distance(FocusKind::Subject, 0.0, 400.0), 400.0 * 0.45, "tiny cluster uses the floor");
        assert!(focus_distance(FocusKind::Idea, 100.0, 400.0) > 400.0 * 0.2);
        assert_eq!(focus_distance(FocusKind::Root, -1.0, 0.0), 0.0);
        let (target, dist) = projected_fit(&[[100.0, 0.0, 0.0], [-100.0, 0.0, 0.0]], [0.0, 0.0, 1.0], [0.0, 1.0, 0.0], FOV_Y, 1.6, STUDY_FIT_MARGIN_PROJECTED);
        assert!(dist.is_finite() && dist > 0.0);
        assert!(target[0].abs() < 1e-6 && target[1].abs() < 1e-6);
    }

    #[test]
    fn camera_glides_700ms_with_ease_in_out() {
        let glide = start_glide([0.0; 3], [0.0; 3], [100.0, 0.0, 0.0], [10.0, 0.0, 0.0], 1000.0);
        assert_eq!(glide.duration_ms, MOTION_MS);
        assert_eq!(ease_in_out_cubic(0.0), 0.0);
        assert_eq!(ease_in_out_cubic(1.0), 1.0);
        assert!((ease_in_out_cubic(0.25) - 0.0625).abs() < 1e-9, "cubic ease in");
        assert!((ease_in_out_cubic(0.75) - 0.9375).abs() < 1e-9, "cubic ease out");
        let half = camera_at(&glide, 1350.0);
        assert!((half.0[0] - 50.0).abs() < 1e-6);
        assert!((half.1[0] - 5.0).abs() < 1e-6);
        assert!(!glide.done(1699.0) && glide.done(1700.0));
        let mut camera = Camera::default();
        camera.glide_to(&glide, 1700.0);
        assert!((camera.target[0] - 10.0).abs() < 1e-6);
        assert!((camera.distance - 90.0).abs() < 1e-6);
    }

    #[test]
    fn rotation_pauses_only_on_drag_and_resumes_after_three_seconds() {
        let mut state = RotationState::default();
        assert!(rotation_output(state, 0.0).auto_rotate);
        state = rotation_reducer(state, RotationEvent::Hover, 100.0);
        state = rotation_reducer(state, RotationEvent::Wheel, 200.0);
        assert!(rotation_output(state, 200.0).auto_rotate, "hover and wheel do not pause");
        state = rotation_reducer(state, RotationEvent::DragStart, 300.0);
        assert!(!rotation_output(state, 400.0).auto_rotate, "dragging pauses");
        state = rotation_reducer(state, RotationEvent::DragEnd, 1000.0);
        let out = rotation_output(state, 3999.0);
        assert!(!out.auto_rotate && out.speed == 0.0);
        assert_eq!(out.resume_at, Some(4000.0));
        let resumed = rotation_output(state, 4000.0);
        assert!(resumed.auto_rotate && resumed.speed == 0.0, "resume starts at zero speed");
        let mid = rotation_output(state, 4300.0);
        assert!(mid.speed > 0.0 && mid.speed < 1.0, "600 ms ramp");
        assert_eq!(rotation_output(state, 4600.0).speed, 1.0);
        assert!((AUTO_ROTATE_SPEED - 0.5775).abs() < 1e-9);
        assert!(AUTO_ROTATE_RAD_PER_SEC > 0.0 && AUTO_ROTATE_RAD_PER_SEC < 0.1);
    }

    #[test]
    fn first_frame_rotation_is_at_most_one_frame_and_orbit_scales_with_height() {
        assert_eq!(rotation_delta(1.7e12, 0.0, 16.0), 0.0, "an epoch clock cannot jump the camera");
        let one_frame = rotation_delta(1.7e12 + 16.0, 1.7e12, 16.0);
        assert!(one_frame > 0.0 && one_frame <= AUTO_ROTATE_RAD_PER_SEC * 0.016 + 1e-9);
        assert_eq!(rotation_delta(1.7e12 + 1000.0, 1.7e12, 16.0), one_frame, "long gaps are capped");
        assert!((orbit_step(100.0, 1000.0) / orbit_step(100.0, 500.0) - 0.5).abs() < 1e-9);
        let mut camera = Camera::default();
        camera.set_fit_distance(400.0);
        assert_eq!(camera.max_distance, 400.0 * FIT_MAX_DISTANCE_FACTOR);
        camera.zoom(1_000.0);
        assert_eq!(camera.distance, 400.0 * FIT_MAX_DISTANCE_FACTOR, "zoom stops at fitDist * 5");
        let (yaw, pitch) = direction_to_yaw_pitch(STUDY_VIEW_DIR);
        assert!((yaw - 0.22_f64.atan2(0.42)).abs() < 1e-9);
        assert!(pitch > 0.0 && pitch < 1.5, "the Study view looks down from above");
    }

    #[test]
    fn study_frame_is_projected_and_gates_on_first_view() {
        let hubs = [FramingNode { x: -300.0, y: 0.0, z: 0.0, radius: 7.5 }, FramingNode { x: 300.0, y: 0.0, z: 0.0, radius: 7.5 }];
        let nodes = [FramingNode { x: -300.0, y: 0.0, z: 0.0, radius: 7.5 }, FramingNode { x: 300.0, y: 0.0, z: 400.0, radius: 2.5 }];
        let first = fit_study_frame(true, &nodes, &hubs, FOV_Y, 1.6);
        let later = fit_study_frame(false, &nodes, &hubs, FOV_Y, 1.6);
        assert!(first.dist.is_finite() && later.dist.is_finite());
        assert!(first.dist > 0.0 && later.dist > 0.0);
        assert!((first.radius - FIT_RADIUS_FLOOR.max(cluster_bounds(&hubs).radius)).abs() < 1e-6);
        assert!((later.radius - FIT_RADIUS_FLOOR.max(cluster_bounds(&nodes).radius)).abs() < 1e-6);
    }

    #[test]
    fn matrices_are_column_major_and_focus_sequence_matches_the_web() {
        let view = look_at([0.0, 0.0, 10.0], [0.0; 3], [0.0, 1.0, 0.0]);
        assert!((view[12] - 0.0).abs() < 1e-6 && (view[14] + 10.0).abs() < 1e-6);
        let projection = perspective(FOV_Y, 1.0, 1.0, 100.0);
        assert!(projection[10] < -1.0 && projection[11] == -1.0);
        assert_eq!(focus_action(None, "s1", false), "focus");
        assert_eq!(focus_action(Some("s1"), "s1", false), "open");
        assert_eq!(focus_action(Some("other"), "s1", true), "open");
    }
}
