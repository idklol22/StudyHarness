//! Fold `GET /api/study/map` into the renderer's graph. This ports
//! `src/core/study/knowledge-graph.ts`: subjects become hubs, topics and ideas
//! hang off them, same-named ideas and explicit links add interconnections.

use crate::layout::{fibonacci_sphere, normalize, Node, Vec3, NODE_HUB, NODE_IDEA};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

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
    let directions = fibonacci_sphere(subjects.len());
    for (index, subject) in subjects.iter().enumerate() {
        let subject_id = text(subject, "id");
        if subject_id.is_empty() {
            continue;
        }
        input.subject_names.insert(subject_id.clone(), text(subject, "name"));
        input.anchors.insert(subject_id.clone(), normalize(directions[index]));
        input.hues.insert(
            subject_id.clone(),
            subject
                .get("color")
                .and_then(Value::as_f64)
                .unwrap_or_else(|| (index as f64 * 137.5 + 205.0) % 360.0),
        );
        input.nodes.push(GraphNode {
            id: subject_id.clone(),
            label: text(subject, "name"),
            kind: GraphNodeKind::Subject,
            subject_id: subject_id.clone(),
        });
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
        assert_eq!(graph.nodes.len(), 7, "two subjects, two topics and three ideas");
        assert_eq!(graph.edges.iter().filter(|edge| edge.kind == "tree").count(), 5);
        assert!(graph.topic_ids.contains("t1"));
        assert!(graph.anchors.values().all(|anchor| (crate::layout::magnitude(*anchor) - 1.0).abs() < 1e-9));
        assert_eq!(graph.hues.get("s1"), Some(&150.0));
        assert_eq!(graph.subject_names.get("s2").map(String::as_str), Some("Chemistry"));
        assert_eq!(graph.clusters.iter().find(|(id, _)| id == "s1").unwrap().1.len(), 3);
        let layout_nodes = graph.layout_nodes();
        assert_eq!(layout_nodes[1].parent.as_deref(), Some("s1"));
        assert_eq!(layout_nodes[2].parent.as_deref(), Some("t1"));
    }

    #[test]
    fn cross_subject_ideas_and_links_become_interconnections() {
        let graph = decode_study_map(Some(&fixture()));
        assert!(graph.edges.iter().any(|edge| edge.kind == "auto" && edge.from == "i2" && edge.to == "i3"));
        assert!(graph.edges.iter().any(|edge| edge.kind == "link" && edge.from == "s1" && edge.to == "s2"));
    }

    #[test]
    fn missing_map_is_an_empty_graph_and_hues_are_deterministic() {
        assert!(decode_study_map(None).is_empty());
        assert_eq!(cluster_hue("abc"), cluster_hue("abc"));
        assert!(cluster_hue("abc") < 360.0);
    }
}
