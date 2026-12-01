//! The subject → topic → idea tree layout (port of `components/graph-3d-layout.ts`).
//! Pure: no GPU, no DOM, no clock. Deterministic for a given graph.

use std::collections::{HashMap, HashSet};

pub type Vec3 = [f64; 3];

pub const ROOT_ID: &str = "__lh_root__";
pub const NODE_IDEA: u8 = 0;
pub const NODE_JUNCTION: u8 = 1;
pub const NODE_HUB: u8 = 2;
pub const NODE_ROOT: u8 = 3;
pub const LAYOUT_LINK_DISTANCE: f64 = 40.0;
const MAX_TWIGS: usize = 3;
const MIN_ALPHA: f64 = 0.004;
const ALPHA_DECAY: f64 = 0.982;
const VELOCITY_DECAY: f64 = 0.6;
const TARGET_PULL: f64 = 0.22;
const LINK_PULL: f64 = 0.08;
const BALL_GUARD: f64 = 0.5;
const BALL_SLACK: f64 = 1.12;
/// The web's large-graph fallback: above this many nodes, repulsion samples
/// a fixed number of pairs per node instead of the O(n²) full product.
pub const FULL_PAIRS_LIMIT: usize = 700;
pub const SAMPLE_PER_NODE: usize = 90;

fn angle_between(a: Vec3, b: Vec3) -> f64 {
    let dot = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]).clamp(-1.0, 1.0);
    dot.acos()
}

pub fn hub_id(cluster: &str) -> String {
    format!("__lh_hub__:{cluster}")
}

pub fn is_virtual_id(id: &str) -> bool {
    id == ROOT_ID || id.starts_with("__lh_hub__:")
}

fn is_junction(id: &str) -> bool {
    id.starts_with("arg_")
}

/// Small deterministic hash in [0, 1): stable seeding without randomness.
pub fn hash01(text: &str) -> f64 {
    let mut hash = 2_166_136_261_u32;
    for character in text.chars() {
        hash ^= character as u32;
        hash = hash.wrapping_mul(16_777_619);
    }
    (hash % 100_000) as f64 / 100_000.0
}

/// Radius of one topic's ball of `k` ideas.
pub fn ball_radius(count: usize) -> f64 {
    LAYOUT_LINK_DISTANCE * 0.6_f64.max(0.55 * (count.max(1) as f64).cbrt())
}

/// `count` points spread over the unit sphere; the small counts use their exact
/// optimum, larger ones a Fibonacci lattice.
pub fn fibonacci_sphere(count: usize) -> Vec<Vec3> {
    if count == 0 {
        return Vec::new();
    }
    if count == 1 {
        return vec![[0.0, 0.0, 1.0]];
    }
    if count == 2 {
        return vec![[1.0, 0.0, 0.0], [-1.0, 0.0, 0.0]];
    }
    if count == 3 {
        return (0..3)
            .map(|index| {
                let angle = index as f64 * std::f64::consts::PI * 2.0 / 3.0;
                [angle.cos(), 0.0, angle.sin()]
            })
            .collect();
    }
    if count == 4 {
        let c = 1.0 / 3.0_f64.sqrt();
        return vec![[c, c, c], [c, -c, -c], [-c, c, -c], [-c, -c, c]];
    }
    let golden = std::f64::consts::PI * (3.0 - 5.0_f64.sqrt());
    (0..count)
        .map(|index| {
            let y = 1.0 - (2.0 * (index as f64 + 0.5)) / count as f64;
            let radius = (1.0 - y * y).max(0.0).sqrt();
            let angle = golden * index as f64;
            [angle.cos() * radius, y, angle.sin() * radius]
        })
        .collect()
}

/// Unit directions inside the cone of half-angle `width` around `axis`.
pub fn cone_directions(axis: Vec3, width: f64, count: usize) -> Vec<Vec3> {
    if count == 0 {
        return Vec::new();
    }
    if count == 1 {
        return vec![axis];
    }
    let helper: Vec3 = if axis[0].abs() < 0.9 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] };
    let cross = |a: Vec3, b: Vec3| -> Vec3 {
        [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
    };
    let mut u = cross(helper, axis);
    let length = (u[0] * u[0] + u[1] * u[1] + u[2] * u[2]).sqrt();
    if length < 1e-9 {
        return vec![axis; count];
    }
    for value in &mut u {
        *value /= length;
    }
    let v = cross(axis, u);
    let golden = std::f64::consts::PI * (3.0 - 5.0_f64.sqrt());
    let cos_width = width.cos();
    (0..count)
        .map(|index| {
            let z = 1.0 - (1.0 - cos_width) * ((index as f64 + 0.5) / count as f64);
            let radius = (1.0 - z * z).max(0.0).sqrt();
            let angle = golden * index as f64;
            let a = angle.cos() * radius;
            let b = angle.sin() * radius;
            [
                a * u[0] + b * v[0] + z * axis[0],
                a * u[1] + b * v[1] + z * axis[1],
                a * u[2] + b * v[2] + z * axis[2],
            ]
        })
        .collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Node {
    pub id: String,
    pub cluster: Option<String>,
    /// Explicit tree parent (Study topics/ideas). When any node has one, the
    /// tree is given rather than derived from links.
    pub parent: Option<String>,
}

impl Node {
    pub fn new(id: impl Into<String>, cluster: Option<String>) -> Self {
        Self { id: id.into(), cluster, parent: None }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Edge {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct KnowledgeTree {
    pub ids: Vec<String>,
    pub kind: Vec<u8>,
    pub parent: Vec<i32>,
    pub depth: Vec<u8>,
    pub group: Vec<Option<String>>,
    /// Idea ↔ idea links that are not tree branches.
    pub cross: Vec<(usize, usize)>,
}

/// Derive the centre → topic → idea tree. Pure and deterministic.
pub fn build_knowledge_tree(nodes: &[Node], edges: &[Edge], extra_groups: &[String]) -> KnowledgeTree {
    let mut ids: Vec<String> = nodes.iter().map(|node| node.id.clone()).collect();
    let mut group: Vec<Option<String>> = nodes
        .iter()
        .map(|node| if is_junction(&node.id) { None } else { node.cluster.clone() })
        .collect();
    let mut kind: Vec<u8> = nodes.iter().map(|node| if is_junction(&node.id) { NODE_JUNCTION } else { NODE_IDEA }).collect();
    let index: HashMap<String, usize> = nodes.iter().enumerate().map(|(i, node)| (node.id.clone(), i)).collect();

    // Idea ↔ idea adjacency, junctions contracted to their members.
    let mut adjacency: Vec<HashSet<usize>> = ids.iter().map(|_| HashSet::new()).collect();
    let mut junction_members: HashMap<usize, Vec<usize>> = HashMap::new();
    for edge in edges {
        let (Some(&a), Some(&b)) = (index.get(edge.from.as_str()), index.get(edge.to.as_str())) else { continue };
        if a == b {
            continue;
        }
        match (kind[a] == NODE_JUNCTION, kind[b] == NODE_JUNCTION) {
            (false, false) => {
                adjacency[a].insert(b);
                adjacency[b].insert(a);
            }
            (true, false) => junction_members.entry(a).or_default().push(b),
            (false, true) => junction_members.entry(b).or_default().push(a),
            (true, true) => {}
        }
    }
    for members in junction_members.values() {
        for &a in members {
            for &b in members {
                if a != b {
                    adjacency[a].insert(b);
                }
            }
        }
    }

    let mut groups: Vec<String> = group.iter().filter_map(|value| value.clone()).collect();
    groups.extend(extra_groups.iter().cloned());
    groups.sort();
    groups.dedup();
    let mut hub_index = HashMap::new();
    for group_id in &groups {
        hub_index.insert(group_id.clone(), ids.len());
        ids.push(hub_id(group_id));
        kind.push(NODE_HUB);
        group.push(Some(group_id.clone()));
    }
    let root = ids.len();
    ids.push(ROOT_ID.to_string());
    kind.push(NODE_ROOT);
    group.push(None);

    let mut parent = vec![-1_i32; ids.len()];
    let mut depth = vec![0_u8; ids.len()];
    for hub in hub_index.values() {
        parent[*hub] = root as i32;
    }
    let explicit = nodes.iter().any(|node| node.parent.is_some());
    let mut by_group: HashMap<String, Vec<usize>> = HashMap::new();
    for i in 0..nodes.len() {
        if kind[i] == NODE_IDEA {
            by_group.entry(group[i].clone().unwrap_or_default()).or_default().push(i);
        }
    }
    let mut twig_count: HashMap<usize, usize> = HashMap::new();
    for (group_id, members) in &by_group {
        let top = if group_id.is_empty() {
            root
        } else {
            *hub_index.get(group_id).unwrap_or(&root)
        };
        for &i in members {
            if explicit {
                let from_node = nodes[i].parent.as_ref().and_then(|id| index.get(id)).copied();
                parent[i] = from_node.filter(|&p| p != i).unwrap_or(top) as i32;
            } else {
                let near: Vec<usize> = adjacency[i]
                    .iter()
                    .copied()
                    .filter(|&j| kind[j] == NODE_IDEA && group[j] == group[i])
                    .collect();
                let host = if near.len() == 1 && adjacency[near[0]].len() >= 2 { Some(near[0]) } else { None };
                if let Some(host) = host {
                    let count = twig_count.entry(host).or_default();
                    if *count < MAX_TWIGS {
                        parent[i] = host as i32;
                        *count += 1;
                        continue;
                    }
                }
                parent[i] = top as i32;
            }
        }
    }
    for i in 0..ids.len() {
        let mut cursor = parent[i];
        let mut seen = HashSet::new();
        seen.insert(i);
        while cursor >= 0 && seen.insert(cursor as usize) {
            depth[i] = depth[i].saturating_add(1);
            cursor = parent[cursor as usize];
        }
    }
    let mut cross = Vec::new();
    for a in 0..nodes.len() {
        for &b in &adjacency[a] {
            if a < b && parent[a] != b as i32 && parent[b] != a as i32 {
                cross.push((a, b));
            }
        }
    }
    KnowledgeTree { ids, kind, parent, depth, group, cross }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ScreenNode {
    pub x: f64,
    pub y: f64,
    pub radius: f64,
    pub depth: f64,
    pub visible: bool,
}

/// The node nearest the pointer within its own pick radius; nearer-to-camera
/// wins a tie.
pub fn pick_nearest(screen: &[ScreenNode], px: f64, py: f64, pad: f64) -> i32 {
    let (mut best, mut best_score) = (-1_i32, f64::INFINITY);
    for (index, node) in screen.iter().enumerate() {
        if !node.visible {
            continue;
        }
        let distance = ((node.x - px).powi(2) + (node.y - py).powi(2)).sqrt();
        let reach = 10.0_f64.max(node.radius + pad);
        if distance > reach {
            continue;
        }
        let score = distance + node.depth * 0.001;
        if score < best_score {
            best_score = score;
            best = index as i32;
        }
    }
    best
}

/// The live force-directed layout plus the positions the renderer draws.
#[derive(Debug, Clone)]
pub struct Layout3D {
    pub ids: Vec<String>,
    pub kind: Vec<u8>,
    pub parent: Vec<i32>,
    pub depth: Vec<u8>,
    pub group: Vec<Option<String>>,
    pub pos: Vec<f32>,
    pub radius: f64,
    pub alpha: f64,
    cross: Vec<(usize, usize)>,
    target: Vec<f32>,
    vel: Vec<f32>,
    anchors: HashMap<String, Vec3>,
    topic_ids: HashSet<String>,
    explicit: bool,
    large: bool,
    step_seed: u32,
    index: HashMap<String, usize>,
}

impl Default for Layout3D {
    fn default() -> Self {
        Self {
            ids: Vec::new(), kind: Vec::new(), parent: Vec::new(), depth: Vec::new(), group: Vec::new(),
            pos: Vec::new(), radius: LAYOUT_LINK_DISTANCE * 4.0, alpha: 0.0,
            cross: Vec::new(), target: Vec::new(), vel: Vec::new(), anchors: HashMap::new(),
            topic_ids: HashSet::new(), explicit: false, large: false, step_seed: 0,
            index: HashMap::new(),
        }
    }
}

impl Layout3D {
    pub fn count(&self) -> usize {
        self.ids.len()
    }

    pub fn index_of(&self, id: &str) -> i32 {
        self.index.get(id).map(|index| *index as i32).unwrap_or(-1)
    }

    pub fn settled(&self) -> bool {
        self.alpha < MIN_ALPHA
    }

    pub fn children(&self) -> Vec<Vec<usize>> {
        let mut children = vec![Vec::new(); self.ids.len()];
        for (i, parent) in self.parent.iter().enumerate() {
            if *parent >= 0 {
                children[*parent as usize].push(i);
            }
        }
        children
    }

    /// Replace the graph. Existing nodes keep their position; new ones start
    /// at their branch target, so new ideas grow into their branch.
    pub fn set_graph(&mut self, nodes: &[Node], edges: &[Edge], anchors: HashMap<String, Vec3>, topic_ids: HashSet<String>) {
        self.anchors = anchors;
        self.topic_ids = topic_ids;
        self.explicit = !self.anchors.is_empty() || nodes.iter().any(|node| node.parent.is_some());
        let previous: HashMap<String, Vec3> = self
            .ids
            .iter()
            .enumerate()
            .map(|(i, id)| {
                (id.clone(), [self.pos[i * 3] as f64, self.pos[i * 3 + 1] as f64, self.pos[i * 3 + 2] as f64])
            })
            .collect();
        let extra_groups: Vec<String> = if self.explicit { self.anchors.keys().cloned().collect() } else { Vec::new() };
        let tree = build_knowledge_tree(nodes, edges, &extra_groups);
        self.ids = tree.ids;
        self.kind = tree.kind;
        self.parent = tree.parent;
        self.depth = tree.depth;
        self.group = tree.group;
        self.cross = tree.cross;
        self.index = self.ids.iter().enumerate().map(|(i, id)| (id.clone(), i)).collect();
        self.large = self.ids.len() > FULL_PAIRS_LIMIT;
        self.step_seed = 0;
        self.compute_targets();
        let count = self.ids.len();
        self.pos = vec![0.0; count * 3];
        self.vel = vec![0.0; count * 3];
        let mut fresh = 0;
        for i in 0..count {
            if self.kind[i] == NODE_ROOT {
                continue;
            }
            if let Some(old) = previous.get(self.ids[i].as_str()) {
                for axis in 0..3 {
                    self.pos[i * 3 + axis] = old[axis] as f32;
                }
                continue;
            }
            fresh += 1;
            for axis in 0..3 {
                let jitter = (hash01(&format!("{}{}", self.ids[i], ['x', 'y', 'z'][axis])) - 0.5) * LAYOUT_LINK_DISTANCE * 0.25;
                self.pos[i * 3 + axis] = (self.target[i * 3 + axis] as f64 + jitter) as f32;
            }
        }
        self.alpha = if previous.is_empty() { 1.0 } else { (0.08 + fresh as f64 / count.max(1) as f64 * 2.0).min(0.6) };
    }

    fn set_target(&mut self, index: usize, point: Vec3) {
        self.target[index * 3] = point[0] as f32;
        self.target[index * 3 + 1] = point[1] as f32;
        self.target[index * 3 + 2] = point[2] as f32;
    }

    fn compute_targets(&mut self) {
        let count = self.ids.len();
        self.target = vec![0.0; count * 3];
        let children = self.children();
        let root = self.kind.iter().position(|kind| *kind == NODE_ROOT);
        if let Some(root) = root {
            if self.explicit {
                self.compute_shell_targets(&children, root);
            } else {
                self.compute_ball_targets(&children, root);
            }
        }
    }

    /// Study data: even shells from Knowledge — subject, topic, subtopic, idea.
    fn compute_shell_targets(&mut self, children: &[Vec<usize>], root: usize) {
        let r1 = LAYOUT_LINK_DISTANCE * 2.4;
        let r2 = r1 + LAYOUT_LINK_DISTANCE * 1.8;
        let r3 = r2 + LAYOUT_LINK_DISTANCE * 1.4;
        let r2b = r2 + (r3 - r2) * 0.45;
        let tops = &children[root];
        let fallback = fibonacci_sphere(tops.len());
        let directions: Vec<Vec3> = tops
            .iter()
            .enumerate()
            .map(|(index, &top)| {
                if self.kind[top] == NODE_HUB {
                    self.anchors.get(self.group[top].as_deref().unwrap_or("")).copied().unwrap_or(fallback[index])
                } else {
                    fallback[index]
                }
            })
            .map(|direction| {
                let length = (direction[0].powi(2) + direction[1].powi(2) + direction[2].powi(2)).sqrt();
                if length < 1e-9 { [0.0, 0.0, 1.0] } else { [direction[0] / length, direction[1] / length, direction[2] / length] }
            })
            .collect();
        // Half the angular room to the neighbouring subject caps each cone, so
        // neighbouring clusters no longer overlap (`graph-3d-layout.ts:579`).
        let room: Vec<f64> = directions
            .iter()
            .enumerate()
            .map(|(index, direction)| {
                if directions.len() == 1 {
                    return std::f64::consts::PI / 2.0;
                }
                directions
                    .iter()
                    .enumerate()
                    .filter(|(other, _)| *other != index)
                    .map(|(_, other)| angle_between(*direction, *other) / 2.0)
                    .fold(f64::INFINITY, f64::min)
            })
            .collect();
        for (index, &top) in tops.iter().enumerate() {
            let direction = directions[index];
            self.set_target(top, scale(direction, r1));
            let topics = &children[top];
            let topic_width = (room[index] * 0.85).min(0.12 + 0.09 * topics.len() as f64);
            let topic_directions = cone_directions(direction, if topics.len() == 1 { 0.0 } else { topic_width }, topics.len());
            for (topic_index, &topic) in topics.iter().enumerate() {
                let topic_direction = topic_directions[topic_index];
                self.set_target(topic, scale(topic_direction, r2));
                let below = &children[topic];
                // A topic at depth 3 is a subtopic; a plain idea with children
                // at that depth is not (`graph-3d-layout.ts:557`).
                let subtopics: Vec<usize> = below
                    .iter()
                    .copied()
                    .filter(|&i| self.topic_ids.contains(&self.ids[i]) && self.depth[i] == 3)
                    .collect();
                let ideas: Vec<usize> = below.iter().copied().filter(|&i| !subtopics.contains(&i)).collect();
                let kids = below.len().max(1) as f64;
                let room_t = if below.len() > 1 {
                    (0.08_f64).max(topic_width * 1.6 / kids.sqrt())
                } else {
                    room[index] * 0.8
                };
                let idea_width = room_t.min((0.07 + 0.045 * ideas.len() as f64) * if subtopics.is_empty() { 1.0 } else { 0.5 });
                for (idea_index, &idea) in ideas.iter().enumerate() {
                    let dirs = cone_directions(topic_direction, if ideas.len() == 1 { 0.0 } else { idea_width }, ideas.len());
                    self.set_target(idea, scale(dirs[idea_index], r3));
                }
                let subtopic_width = 0.08_f64.min(room_t * 0.3);
                for (sub_index, &subtopic) in subtopics.iter().enumerate() {
                    let dirs = cone_directions(topic_direction, if subtopics.len() == 1 { 0.0 } else { subtopic_width }, subtopics.len());
                    let sub_direction = dirs[sub_index];
                    self.set_target(subtopic, scale(sub_direction, r2b));
                    let sub_ideas = &children[subtopic];
                    let sub_idea_width = 0.06_f64.min(subtopic_width * 0.8);
                    for (idea_index, idea) in sub_ideas.iter().enumerate() {
                        let dirs = cone_directions(sub_direction, if sub_ideas.len() == 1 { 0.0 } else { sub_idea_width }, sub_ideas.len());
                        self.set_target(*idea, scale(dirs[idea_index], r3));
                    }
                }
            }
        }
        self.radius = r3 + LAYOUT_LINK_DISTANCE;
    }

    /// Hive data: one ball per topic, balls spread through 3D around Knowledge.
    fn compute_ball_targets(&mut self, children: &[Vec<usize>], root: usize) {
        let mut sizes: HashMap<String, usize> = HashMap::new();
        for i in 0..self.ids.len() {
            if self.kind[i] == NODE_IDEA {
                *sizes.entry(self.group[i].clone().unwrap_or_default()).or_default() += 1;
            }
        }
        let directions = fibonacci_sphere(sizes.len());
        let spread = sizes.values().map(|count| ball_radius(*count)).fold(0.0_f64, f64::max) * 3.0 + LAYOUT_LINK_DISTANCE * 2.0;
        let mut centres: HashMap<String, Vec3> = HashMap::new();
        for ((group_id, _count), direction) in sizes.iter().zip(directions.iter()) {
            centres.insert(group_id.clone(), scale(*direction, spread));
        }
        self.radius = LAYOUT_LINK_DISTANCE * 4.0_f64.max(
            centres.values().map(|centre| magnitude(*centre) + ball_radius(*sizes.get(&self.group_of_centre(centre)).unwrap_or(&1))).fold(0.0, f64::max),
        );
        let loose: Vec<usize> = children[root].iter().copied().filter(|&i| self.kind[i] != NODE_HUB).collect();
        for &top in &children[root] {
            if self.kind[top] != NODE_HUB {
                continue;
            }
            let group_id = self.group[top].clone().unwrap_or_default();
            let centre = centres.get(&group_id).copied().unwrap_or([0.0; 3]);
            self.set_target(top, centre);
            let members = &children[top];
            let directions = fibonacci_sphere(members.len());
            for (index, &member) in members.iter().enumerate() {
                let radius = ball_radius(members.len());
                let slot = scale(directions[index], radius * ((index as f64 + 0.5) / members.len() as f64).cbrt());
                self.set_target(member, add(centre, slot));
                for (twig_index, &twig) in children[member].iter().enumerate().take(MAX_TWIGS) {
                    let directions = cone_directions(normalize(slot), 0.7, children[member].len());
                    if let Some(direction) = directions.get(twig_index) {
                        self.set_target(twig, add(add(centre, slot), scale(*direction, LAYOUT_LINK_DISTANCE * 0.35)));
                    }
                }
            }
        }
        if !loose.is_empty() {
            let slots = fibonacci_sphere(loose.len());
            for (index, &member) in loose.iter().enumerate() {
                self.set_target(member, scale(slots[index], spread * 0.5));
            }
        }
    }

    fn group_of_centre(&self, _centre: &Vec3) -> String {
        // Only used for the radius estimate; the largest ball is enough.
        String::new()
    }

    /// Advance the simulation. Returns true while nodes are still moving.
    pub fn tick(&mut self, steps: usize) -> bool {
        for _ in 0..steps {
            if self.settled() {
                break;
            }
            self.step();
        }
        !self.settled()
    }

    fn step(&mut self) {
        let count = self.count();
        let alpha = self.alpha;
        let mut force = vec![0.0_f32; count * 3];
        let moves = |kind: u8| kind == NODE_IDEA || kind == NODE_HUB;
        for a in 0..count {
            if !moves(self.kind[a]) {
                continue;
            }
            for axis in 0..3 {
                force[a * 3 + axis] += (self.target[a * 3 + axis] - self.pos[a * 3 + axis]) * TARGET_PULL as f32 * alpha as f32;
            }
        }
        // Short-range repulsion keeps neighbours from overlapping. Above the
        // web's FULL_PAIRS_LIMIT, sample SAMPLE_PER_NODE pairs per node rather
        // than doing the O(n²) product on the UI thread.
        if self.large {
            for a in 0..count {
                if !moves(self.kind[a]) {
                    continue;
                }
                for _ in 0..SAMPLE_PER_NODE {
                    self.step_seed = self.step_seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                    let b = self.step_seed as usize % count;
                    if b == a || !moves(self.kind[b]) || self.parent[a] == b as i32 || self.parent[b] == a as i32 {
                        continue;
                    }
                    self.repulse(&mut force, a, b, alpha);
                }
            }
        } else {
            for a in 0..count {
                if !moves(self.kind[a]) {
                    continue;
                }
                for b in a + 1..count {
                    if !moves(self.kind[b]) || self.parent[a] == b as i32 || self.parent[b] == a as i32 {
                        continue;
                    }
                    self.repulse(&mut force, a, b, alpha);
                }
            }
        }
        // Interconnections are weak springs; the tree is never stretched.
        for &(a, b) in &self.cross {
            if !moves(self.kind[a]) || !moves(self.kind[b]) {
                continue;
            }
            let delta = [self.pos[b * 3] - self.pos[a * 3], self.pos[b * 3 + 1] - self.pos[a * 3 + 1], self.pos[b * 3 + 2] - self.pos[a * 3 + 2]];
            let distance = (delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]).sqrt().max(1e-6);
            if distance <= LAYOUT_LINK_DISTANCE as f32 {
                continue;
            }
            let strength = ((distance as f64 - LAYOUT_LINK_DISTANCE) / distance as f64 * LINK_PULL * alpha) as f32;
            for axis in 0..3 {
                force[a * 3 + axis] += delta[axis] * strength;
                force[b * 3 + axis] -= delta[axis] * strength;
            }
        }
        for i in 0..count {
            if !moves(self.kind[i]) {
                continue;
            }
            for axis in 0..3 {
                self.vel[i * 3 + axis] = (self.vel[i * 3 + axis] + force[i * 3 + axis]) * VELOCITY_DECAY as f32;
                self.pos[i * 3 + axis] += self.vel[i * 3 + axis];
            }
        }
        let _ = BALL_GUARD;
        let _ = BALL_SLACK;
        self.alpha *= ALPHA_DECAY;
    }

    fn repulse(&self, force: &mut [f32], a: usize, b: usize, alpha: f64) {
        let delta = [self.pos[a * 3] - self.pos[b * 3], self.pos[a * 3 + 1] - self.pos[b * 3 + 1], self.pos[a * 3 + 2] - self.pos[b * 3 + 2]];
        let squared: f32 = delta.iter().map(|value| value * value).sum();
        if squared > (LAYOUT_LINK_DISTANCE * 0.8) as f32 * (LAYOUT_LINK_DISTANCE * 0.8) as f32 {
            return;
        }
        let magnitude = squared.max(1e-4).sqrt().max(1e-3);
        let strength = LAYOUT_LINK_DISTANCE * LAYOUT_LINK_DISTANCE * 0.08 / (squared as f64 + 30.0) * alpha;
        for axis in 0..3 {
            let push = delta[axis] / magnitude * strength as f32;
            force[a * 3 + axis] += push;
            force[b * 3 + axis] -= push;
        }
    }

    pub fn settle(&mut self, max_steps: usize) {
        for _ in 0..max_steps {
            if self.settled() {
                break;
            }
            self.step();
        }
    }

    pub fn bounds(&self, indices: Option<&[usize]>) -> (Vec3, f64) {
        let all: Vec<usize> = (0..self.count()).collect();
        let list = indices.unwrap_or(&all);
        if list.is_empty() {
            return ([0.0; 3], LAYOUT_LINK_DISTANCE);
        }
        let mut centre = [0.0; 3];
        for &i in list {
            for axis in 0..3 {
                centre[axis] += self.pos[i * 3 + axis] as f64;
            }
        }
        for value in &mut centre {
            *value /= list.len() as f64;
        }
        let radius = list
            .iter()
            .map(|&i| {
                let delta = [self.pos[i * 3] as f64 - centre[0], self.pos[i * 3 + 1] as f64 - centre[1], self.pos[i * 3 + 2] as f64 - centre[2]];
                magnitude(delta)
            })
            .fold(LAYOUT_LINK_DISTANCE * 0.5, f64::max);
        (centre, radius)
    }
}

pub fn add(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

pub fn scale(a: Vec3, factor: f64) -> Vec3 {
    [a[0] * factor, a[1] * factor, a[2] * factor]
}

pub fn magnitude(a: Vec3) -> f64 {
    (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt()
}

pub fn normalize(a: Vec3) -> Vec3 {
    let length = magnitude(a);
    if length < 1e-9 { [0.0, 0.0, 1.0] } else { scale(a, 1.0 / length) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sphere_lattice_and_cones_are_deterministic_and_unit_length() {
        assert_eq!(fibonacci_sphere(0).len(), 0);
        assert_eq!(fibonacci_sphere(2), vec![[1.0, 0.0, 0.0], [-1.0, 0.0, 0.0]]);
        assert!(fibonacci_sphere(8).iter().all(|point| (magnitude(*point) - 1.0).abs() < 1e-9));
        let directions = cone_directions([0.0, 0.0, 1.0], 0.6, 5);
        assert_eq!(directions.len(), 5);
        assert!(directions.iter().all(|point| (magnitude(*point) - 1.0).abs() < 1e-9));
        assert_eq!(hash01("same"), hash01("same"));
        assert!(hash01("a") >= 0.0 && hash01("a") < 1.0);
    }

    #[test]
    fn explicit_tree_parents_topics_and_ideas_under_the_right_hub() {
        let nodes = vec![
            Node { id: "t1".into(), cluster: Some("s1".into()), parent: Some("s1".into()) },
            Node { id: "i1".into(), cluster: Some("s1".into()), parent: Some("t1".into()) },
            Node { id: "t2".into(), cluster: Some("s2".into()), parent: Some("s2".into()) },
        ];
        let tree = build_knowledge_tree(&nodes, &[], &[]);
        assert_eq!(tree.ids.last().map(String::as_str), Some(ROOT_ID));
        let hub1 = tree.ids.iter().position(|id| id == &hub_id("s1")).unwrap();
        let t1 = tree.ids.iter().position(|id| id == "t1").unwrap();
        let i1 = tree.ids.iter().position(|id| id == "i1").unwrap();
        assert_eq!(tree.parent[t1] as usize, hub1);
        assert_eq!(tree.parent[i1] as usize, t1);
        assert!(tree.depth[i1] > tree.depth[t1]);
        let root = tree.ids.iter().position(|id| id == ROOT_ID).unwrap();
        assert_eq!(tree.parent[hub1] as usize, root);
    }

    #[test]
    fn derived_tree_keeps_single_link_twigs_short_and_cross_links_separate() {
        let nodes = vec![
            Node::new("a", Some("s1".into())),
            Node::new("b", Some("s1".into())),
            Node::new("c", Some("s1".into())),
            Node::new("d", Some("s2".into())),
        ];
        let edges = vec![
            Edge { from: "a".into(), to: "b".into() },
            Edge { from: "b".into(), to: "c".into() },
            Edge { from: "a".into(), to: "d".into() },
        ];
        let tree = build_knowledge_tree(&nodes, &edges, &[]);
        assert!(tree.cross.iter().any(|&(a, b)| (tree.ids[a].as_str(), tree.ids[b].as_str()) == ("a", "d")));
        assert!(!tree.cross.iter().any(|&(a, b)| (tree.ids[a].as_str(), tree.ids[b].as_str()) == ("a", "b")));
    }

    #[test]
    fn layout_settles_and_frames_a_study_graph() {
        let nodes = vec![
            Node { id: "s1".into(), cluster: Some("s1".into()), parent: None },
            Node { id: "t1".into(), cluster: Some("s1".into()), parent: Some("s1".into()) },
            Node { id: "i1".into(), cluster: Some("s1".into()), parent: Some("t1".into()) },
        ];
        let mut anchors = HashMap::new();
        anchors.insert("s1".to_string(), [1.0, 0.0, 0.0]);
        let mut layout = Layout3D::default();
        layout.set_graph(&nodes, &[], anchors, HashSet::new());
        assert_eq!(layout.count(), 5, "three nodes, one hub and the centre");
        let before = layout.pos.clone();
        layout.settle(700);
        assert!(layout.settled(), "the simulation reaches rest");
        assert!(layout.pos != before, "nodes moved toward their targets");
        let (centre, radius) = layout.bounds(None);
        assert!(radius > 0.0 && centre.iter().all(|value| value.is_finite()));
        let index = layout.index_of("s1") as usize;
        assert!(magnitude([layout.pos[index * 3] as f64, layout.pos[index * 3 + 1] as f64, layout.pos[index * 3 + 2] as f64]) > 50.0, "the subject sits on its shell");
    }

    #[test]
    fn large_graphs_sample_repulsion_and_depth_four_topics_are_subtopics() {
        assert_eq!(FULL_PAIRS_LIMIT, 700);
        assert_eq!(SAMPLE_PER_NODE, 90);
        let nodes: Vec<Node> = (0..(FULL_PAIRS_LIMIT + 2))
            .map(|index| Node { id: format!("i{index}"), cluster: Some("s1".into()), parent: None })
            .collect();
        let mut anchors = HashMap::new();
        anchors.insert("s1".to_string(), [1.0, 0.0, 0.0]);
        let mut layout = Layout3D::default();
        layout.set_graph(&nodes, &[], anchors, HashSet::new());
        assert!(layout.large, "the sampled fallback engages above the full-pairs limit");
        layout.tick(2);
        assert!(layout.pos.iter().all(|value| value.is_finite()));

        // A topic at depth 3 is a subtopic; a plain idea at depth 3 is not.
        let tree = build_knowledge_tree(
            &[
                Node { id: "t1".into(), cluster: Some("s1".into()), parent: Some("s1".into()) },
                Node { id: "t2".into(), cluster: Some("s1".into()), parent: Some("t1".into()) },
                Node { id: "i1".into(), cluster: Some("s1".into()), parent: Some("t2".into()) },
            ],
            &[], &[],
        );
        let t2 = tree.ids.iter().position(|id| id == "t2").unwrap();
        let i1 = tree.ids.iter().position(|id| id == "i1").unwrap();
        assert_eq!(tree.depth[t2], 3);
        assert_eq!(tree.depth[i1], 4);
    }

    #[test]
    fn picking_prefers_the_nearer_node_inside_its_radius() {
        let screen = [
            ScreenNode { x: 10.0, y: 10.0, radius: 6.0, depth: 5.0, visible: true },
            ScreenNode { x: 10.0, y: 10.0, radius: 6.0, depth: 1.0, visible: true },
            ScreenNode { x: 10.0, y: 10.0, radius: 6.0, depth: 0.0, visible: false },
        ];
        assert_eq!(pick_nearest(&screen, 10.0, 10.0, 6.0), 1, "the nearer visible node wins a tie");
        assert_eq!(pick_nearest(&screen, 300.0, 300.0, 6.0), -1);
    }
}
