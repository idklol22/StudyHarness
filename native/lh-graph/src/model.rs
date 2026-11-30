//! Fold `GET /api/study/map` into the renderer's graph. This ports
//! `src/core/study/knowledge-graph.ts`: subjects become hubs, topics and ideas
//! hang off them, same-named ideas and explicit links add interconnections.

use crate::layout::{normalize, Node, Vec3, NODE_HUB, NODE_IDEA};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// Broad fields in the web's `FIELDS` order: neighbouring fields sit next to
/// each other on the sphere (`src/core/study/fields.ts`).
const FIELDS: [&str; 10] = [
    "computing", "mathematics", "engineering", "natural sciences", "health",
    "business", "social sciences", "humanities", "languages", "arts",
];

const FIELD_KEYWORDS: [(&str, &[&str]); 10] = [
    ("computing", &["algorithm", "comput", "program", "software", "operating system", "network", "database", "machine learning", "artificial intelligence", "cyber", "compiler", "cloud", "coding"]),
    ("mathematics", &["math", "algebra", "calculus", "geometry", "statistic", "probabilit", "linear", "discrete", "topology", "number theory", "optim"]),
    ("engineering", &["engineer", "electrical", "electronic", "mechanic", "circuit", "signal", "control system", "robot", "civil", "thermodynamic", "materials"]),
    ("natural sciences", &["physics", "chemistry", "biology", "astronom", "geolog", "ecolog", "genetic", "quantum", "organic", "science"]),
    ("health", &["medic", "anatom", "physiolog", "nurs", "pharma", "health", "clinical", "neuro", "patholog"]),
    ("business", &["business", "econom", "financ", "account", "market", "management", "strateg", "entrepreneur"]),
    ("social sciences", &["psycholog", "sociolog", "politic", "law", "anthropolog", "government", "education", "criminolog"]),
    ("humanities", &["history", "philosoph", "religio", "ethic", "classics", "literature", "archaeolog", "culture"]),
    ("languages", &["english", "french", "spanish", "german", "hindi", "japanese", "chinese", "mandarin", "latin", "grammar", "language", "linguistic", "vocabulary", "writing"]),
    ("arts", &["art", "music", "design", "drawing", "paint", "film", "theat", "photograph", "architecture", "dance"]),
];

fn field_of(name: &str, field: &str) -> Option<&'static str> {
    if FIELDS.contains(&field) {
        return FIELDS.iter().find(|candidate| **candidate == field).copied();
    }
    let lower = name.to_lowercase();
    for (field, keywords) in FIELD_KEYWORDS {
        if keywords.iter().any(|keyword| lower.contains(keyword)) {
            return Some(field);
        }
    }
    None
}

/// `evenSphere` from the web's `knowledge-graph.ts`: exact for 1–4 points and
/// a Fibonacci lattice beyond. Three subjects get the tilted ring.
pub fn even_sphere(count: usize) -> Vec<Vec3> {
    if count <= 1 {
        return vec![[0.35, 0.5, 0.79]];
    }
    if count == 2 {
        return vec![[1.0, 0.0, 0.0], [-1.0, 0.0, 0.0]];
    }
    if count == 3 {
        return (0..3)
            .map(|index| {
                let angle = index as f64 * std::f64::consts::PI * 2.0 / 3.0;
                let point = [angle.cos() * 0.94, (index as f64 - 1.0) * 0.34, angle.sin() * 0.94];
                normalize(point)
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

/// Port of `subjectDirections`: order subjects by field rank, walk a sphere of
/// one point per "gap" so related fields end up as neighbours and unrelated
/// fields leave empty points between them.
pub fn subject_directions(subjects: &[Value]) -> HashMap<String, Vec3> {
    let mut ordered: Vec<(String, String, Option<&'static str>)> = subjects
        .iter()
        .map(|subject| {
            let name = text(subject, "name");
            let id = text(subject, "id");
            let field = field_of(&name, &text(subject, "field"));
            (id, name, field)
        })
        .filter(|(id, _, _)| !id.is_empty())
        .collect();
    let rank = |field: Option<&str>| field.map(|field| FIELDS.iter().position(|name| *name == field).unwrap_or(FIELDS.len())).unwrap_or(FIELDS.len());
    ordered.sort_by(|a, b| rank(a.2).cmp(&rank(b.2)).then_with(|| a.1.to_lowercase().cmp(&b.1.to_lowercase())));
    let gap = |a: Option<&str>, b: Option<&str>| match (a, b) {
        (Some(a), Some(b)) if a == b => 1,
        (Some(a), Some(b)) => {
            let distance = FIELDS.iter().position(|name| *name == a).unwrap_or(FIELDS.len()).abs_diff(FIELDS.iter().position(|name| *name == b).unwrap_or(FIELDS.len()));
            1 + distance.min(FIELDS.len() - distance)
        }
        _ => 3,
    };
    let steps: Vec<usize> = ordered
        .iter()
        .enumerate()
        .map(|(index, row)| gap(row.2, ordered[(index + 1) % ordered.len()].2))
        .collect();
    let total = if ordered.len() > 1 { steps.iter().sum() } else { 1 };
    let points = even_sphere(total.max(1));
    let mut used: HashSet<usize> = HashSet::new();
    let mut out = HashMap::new();
    let mut at = 0usize;
    used.insert(0);
    for (index, row) in ordered.iter().enumerate() {
        out.insert(row.0.clone(), points[at]);
        for _ in 0..steps[index] {
            if used.len() >= points.len() {
                break;
            }
            let mut best = None;
            let mut best_distance = f64::INFINITY;
            for (candidate, point) in points.iter().enumerate() {
                if used.contains(&candidate) {
                    continue;
                }
                let distance = crate::layout::magnitude([
                    point[0] - points[at][0], point[1] - points[at][1], point[2] - points[at][2],
                ]);
                if distance < best_distance {
                    best_distance = distance;
                    best = Some(candidate);
                }
            }
            if let Some(next) = best {
                used.insert(next);
                at = next;
            } else {
                break;
            }
        }
    }
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GraphNodeKind {
    Subject,
    Topic,
    Idea,
}

#[derive(Debug, Clone, PartialEq)]
pub struct GraphNode {
    pub id: String,
    pub label: String,
    pub kind: GraphNodeKind,
    pub subject_id: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct GraphEdge {
    pub from: String,
    pub to: String,
    pub kind: &'static str,
}

#[derive(Debug, Clone, PartialEq)]
pub struct GraphInput {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
    pub clusters: Vec<(String, Vec<String>)>,
    pub anchors: HashMap<String, Vec3>,
    pub hues: HashMap<String, f64>,
    pub subject_names: HashMap<String, String>,
    pub topic_ids: HashSet<String>,
}

impl Default for GraphInput {
    fn default() -> Self {
        Self {
            nodes: Vec::new(), edges: Vec::new(), clusters: Vec::new(), anchors: HashMap::new(),
            hues: HashMap::new(), subject_names: HashMap::new(), topic_ids: HashSet::new(),
        }
    }
}

impl GraphInput {
    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }

    /// Layout nodes with the explicit subject → topic → idea tree.
    pub fn layout_nodes(&self) -> Vec<Node> {
        self.nodes
            .iter()
            .map(|node| Node {
                id: node.id.clone(),
                cluster: Some(node.subject_id.clone()),
                parent: self.parent_of(&node.id).map(str::to_string),
            })
            .collect()
    }

    pub fn layout_edges(&self) -> Vec<crate::layout::Edge> {
        self.edges
            .iter()
            .map(|edge| crate::layout::Edge { from: edge.from.clone(), to: edge.to.clone() })
            .collect()
    }

    fn parent_of(&self, id: &str) -> Option<&str> {
        self.edges
            .iter()
            .find(|edge| edge.kind == "tree" && edge.to == id)
            .map(|edge| edge.from.as_str())
    }

    /// Everything belonging to one subject cluster (the focus group).
    pub fn group_of(&self, subject_id: &str) -> Vec<usize> {
        self.nodes
            .iter()
            .enumerate()
            .filter(|(_, node)| node.subject_id == subject_id)
            .map(|(index, _)| index)
            .collect()
    }
}

fn text(value: &Value, key: &str) -> String {
    value.get(key).and_then(Value::as_str).unwrap_or("").to_string()
}

/// Content-hash hue exactly like `components/cluster-geometry.ts`.
pub fn cluster_hue(id: &str) -> f64 {
    let mut hash = 0_u64;
    for character in id.chars() {
        hash = (hash.wrapping_mul(31).wrapping_add(character as u64)) % 360;
    }
    hash as f64
}

/// Decode `{map: StudyMap}`. A missing or malformed map is an empty graph,
/// never a spinner: the subjects page keeps its honest empty copy.
pub fn decode_study_map(value: Option<&Value>) -> GraphInput {
    let Some(subjects) = value
        .and_then(|value| value.get("map"))
        .and_then(|map| map.get("subjects"))
        .and_then(Value::as_array)
    else {
        return GraphInput::default();
    };
    let mut input = GraphInput::default();
    let directions = subject_directions(subjects);
    for (index, subject) in subjects.iter().enumerate() {
        let subject_id = text(subject, "id");
        if subject_id.is_empty() {
            continue;
        }
        input.subject_names.insert(subject_id.clone(), text(subject, "name"));
        input.anchors.insert(
            subject_id.clone(),
            directions.get(&subject_id).copied().unwrap_or_else(|| normalize([0.35, 0.5, 0.79])),
        );
        input.hues.insert(
            subject_id.clone(),
            subject
                .get("color")
                .and_then(Value::as_f64)
                .unwrap_or_else(|| (index as f64 * 137.5 + 205.0) % 360.0),
        );
        // The web emits only topics/ideas as nodes; each subject becomes one
        // virtual hub in `build_knowledge_tree`, never a duplicate inner node.
        let mut members = Vec::new();
        let topics = subject.get("topics").and_then(Value::as_array);
        for topic in topics.into_iter().flatten() {
            let topic_id = text(topic, "id");
            if topic_id.is_empty() {
                continue;
            }
            members.push(topic_id.clone());
            input.topic_ids.insert(topic_id.clone());
            input.nodes.push(GraphNode {
                id: topic_id.clone(),
                label: text(topic, "name"),
                kind: GraphNodeKind::Topic,
                subject_id: subject_id.clone(),
            });
            let parent = text(topic, "parentId");
            input.edges.push(GraphEdge {
                from: if parent.is_empty() { subject_id.clone() } else { parent },
                to: topic_id.clone(),
                kind: "tree",
            });
            let ideas = topic.get("ideas").and_then(Value::as_array);
            for idea in ideas.into_iter().flatten() {
                let idea_id = text(idea, "id");
                if idea_id.is_empty() {
                    continue;
                }
                members.push(idea_id.clone());
                input.nodes.push(GraphNode {
                    id: idea_id.clone(),
                    label: text(idea, "name"),
                    kind: GraphNodeKind::Idea,
                    subject_id: subject_id.clone(),
                });
                input.edges.push(GraphEdge { from: topic_id.clone(), to: idea_id, kind: "tree" });
            }
        }
        let ideas = subject.get("ideas").and_then(Value::as_array);
        for idea in ideas.into_iter().flatten() {
            let idea_id = text(idea, "id");
            if idea_id.is_empty() {
                continue;
            }
            members.push(idea_id.clone());
            input.nodes.push(GraphNode {
                id: idea_id.clone(),
                label: text(idea, "name"),
                kind: GraphNodeKind::Idea,
                subject_id: subject_id.clone(),
            });
            input.edges.push(GraphEdge { from: subject_id.clone(), to: idea_id, kind: "tree" });
        }
        input.clusters.push((subject_id, members));
    }
    // Same-named ideas in different subjects are weak interconnections.
    let mut by_name: HashMap<String, Vec<String>> = HashMap::new();
    for node in &input.nodes {
        if node.kind == GraphNodeKind::Idea {
            by_name.entry(node.label.to_lowercase()).or_default().push(node.id.clone());
        }
    }
    for ids in by_name.values() {
        for (index, from) in ids.iter().enumerate() {
            for to in ids.iter().skip(index + 1) {
                if input.subject_of(from) != input.subject_of(to) {
                    input.edges.push(GraphEdge { from: from.clone(), to: to.clone(), kind: "auto" });
                }
            }
        }
    }
    let links = value
        .and_then(|value| value.get("map"))
        .and_then(|map| map.get("links"))
        .and_then(Value::as_array);
    for link in links.into_iter().flatten() {
        let (a, b) = (text(link, "a"), text(link, "b"));
        if !a.is_empty() && !b.is_empty() && a != b {
            input.edges.push(GraphEdge { from: a, to: b, kind: "link" });
        }
    }
    input
}

impl GraphInput {
    fn subject_of(&self, id: &str) -> Option<&str> {
        self.nodes.iter().find(|node| node.id == id).map(|node| node.subject_id.as_str())
    }

    /// Layout kinds for the renderer (subject hubs are hubs, everything else
    /// is an idea so the shell targets apply).
    pub fn layout_kinds(&self) -> Vec<u8> {
        self.nodes
            .iter()
            .map(|node| if node.kind == GraphNodeKind::Subject { NODE_HUB } else { NODE_IDEA })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixture() -> Value {
        json!({"map": {
            "subjects": [
                {"id": "s1", "name": "Biology", "color": 150, "topics": [
                    {"id": "t1", "name": "Cells", "ideas": [
                        {"id": "i1", "name": "Membrane"}, {"id": "i2", "name": "Energy"}
                    ]}
                ], "ideas": []},
                {"id": "s2", "name": "Chemistry", "topics": [
                    {"id": "t2", "name": "Bonds", "ideas": [{"id": "i3", "name": "Energy"}]}
                ], "ideas": []}
            ],
            "links": [{"a": "s1", "b": "s2", "weight": 1, "ideas": []}]
        }})
    }

    #[test]
    fn study_map_folds_into_a_subject_topic_idea_tree() {
        let graph = decode_study_map(Some(&fixture()));
        assert_eq!(graph.nodes.len(), 5, "subjects are hubs, not duplicate inner nodes");
        assert!(graph.nodes.iter().all(|node| node.kind != GraphNodeKind::Subject));
        assert_eq!(graph.edges.iter().filter(|edge| edge.kind == "tree").count(), 5);
        assert!(graph.topic_ids.contains("t1"));
        assert!(graph.anchors.values().all(|anchor| (crate::layout::magnitude(*anchor) - 1.0).abs() < 1e-9));
        assert_eq!(graph.hues.get("s1"), Some(&150.0));
        assert_eq!(graph.subject_names.get("s2").map(String::as_str), Some("Chemistry"));
        assert_eq!(graph.clusters.iter().find(|(id, _)| id == "s1").unwrap().1.len(), 3);
        let layout_nodes = graph.layout_nodes();
        assert_eq!(layout_nodes[0].parent.as_deref(), Some("s1"));
        assert_eq!(layout_nodes[1].parent.as_deref(), Some("t1"));
    }

    #[test]
    fn cross_subject_ideas_and_links_become_interconnections() {
        let graph = decode_study_map(Some(&fixture()));
        assert!(graph.edges.iter().any(|edge| edge.kind == "auto" && edge.from == "i2" && edge.to == "i3"));
        assert!(graph.edges.iter().any(|edge| edge.kind == "link" && edge.from == "s1" && edge.to == "s2"));
    }

    #[test]
    fn subject_anchors_use_field_order_and_the_tilted_three_subject_ring() {
        let subjects = vec![
            json!({"id": "bio", "name": "Biology", "field": "natural sciences"}),
            json!({"id": "hist", "name": "History", "field": "humanities"}),
            json!({"id": "cs", "name": "Computing", "field": "computing"}),
        ];
        let directions = subject_directions(&subjects);
        assert_eq!(directions.len(), 3);
        assert!(directions.values().all(|v| (crate::layout::magnitude(*v) - 1.0).abs() < 1e-9));
        // Ordering is by FIELDS rank first, so the result is deterministic.
        assert_eq!(subject_directions(&subjects), directions);
        // The web's evenSphere(3) is tilted: its three y values are distinct.
        let ys: Vec<f64> = directions.values().map(|v| v[1]).collect();
        assert!(ys.iter().any(|y| y.abs() > 0.1), "the three-subject ring is not flat");
        let three = even_sphere(3);
        assert_eq!(three.len(), 3);
        assert!((three[0][1] + 0.340136082).abs() < 1e-6);
    }

    #[test]
    fn missing_map_is_an_empty_graph_and_hues_are_deterministic() {
        assert!(decode_study_map(None).is_empty());
        assert_eq!(cluster_hue("abc"), cluster_hue("abc"));
        assert!(cluster_hue("abc") < 360.0);
    }
}
