//! Pure Subjects / subject-page view model for the native app (T173).
//!
//! The JSON shapes mirror `src/core/study/model.ts`, `ideas.ts` and `links.ts`.
//! This crate owns the hierarchy rules (parentId → rows, max three levels),
//! ghost-row placement, "same as …" chips and the optimistic suggestion
//! actions with an explicit rollback. No UI, async or IO dependencies.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

pub const MAX_TOPIC_DEPTH: usize = 3;

// ── API shapes ────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Scope {
    pub subject_id: String,
    pub topic_id: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Pages {
    pub from: usize,
    pub to: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IdeaFile {
    pub material_id: String,
    pub pages: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Idea {
    pub id: String,
    pub name: String,
    pub summary: String,
    pub files: Vec<IdeaFile>,
    pub chats: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Subject {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub context: String,
    pub ideas: Vec<Idea>,
    pub field: Option<String>,
    pub color: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Topic {
    pub id: String,
    pub subject_id: String,
    pub name: String,
    /// `None` (or a stale/foreign id) means top level.
    pub parent_id: Option<String>,
    pub order: i64,
    pub created_at: String,
    pub context: String,
    pub ideas: Vec<Idea>,
    /// The idea this topic was promoted from; the tree shows a badge for it.
    pub promoted_from: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Meta {
    pub lecture: Option<i64>,
    pub date: Option<String>,
    pub kind: Option<String>,
    pub title: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Phone {
    pub mime: String,
    pub duration_sec: Option<f64>,
    pub message_id: String,
    pub sent_at: String,
    pub transcript: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Material {
    pub id: String,
    pub sha256: String,
    pub file_name: String,
    pub page_count: usize,
    pub bytes: u64,
    pub scope: Scope,
    pub added_at: String,
    /// `"text"` for Markdown / plain-text notes; absent for PDFs.
    pub kind: Option<String>,
    pub meta: Option<Meta>,
    pub pages: Option<Pages>,
    pub phone: Option<Phone>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Endpoint {
    pub kind: String,
    pub id: String,
}

impl Endpoint {
    pub fn topic(id: impl Into<String>) -> Self {
        Self { kind: "topic".into(), id: id.into() }
    }

    pub fn key(&self) -> String {
        format!("{}:{}", self.kind, self.id)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SuggestedIdea {
    pub name: String,
    pub summary: String,
    pub pages: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SuggestedTopic {
    pub name: String,
    pub topic_id: Option<String>,
    pub parent_topic_id: Option<String>,
    pub pages: Pages,
    pub summary: String,
    pub ideas: Vec<SuggestedIdea>,
    pub link_to: Option<Endpoint>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Suggestion {
    pub id: String,
    pub material_id: String,
    pub created_at: String,
    pub topics: Vec<SuggestedTopic>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StudyLink {
    pub id: String,
    pub a: Endpoint,
    pub b: Endpoint,
    pub relation: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Deadline {
    pub id: String,
    pub subject_id: String,
    pub topic_id: Option<String>,
    pub title: String,
    pub due: String,
    pub kind: String,
    pub done: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Library {
    pub version: u32,
    pub subjects: Vec<Subject>,
    pub topics: Vec<Topic>,
    pub materials: Vec<Material>,
    pub suggestions: Vec<Suggestion>,
    pub deadlines: Vec<Deadline>,
    pub links: Vec<StudyLink>,
    pub idea_redirects: BTreeMap<String, String>,
}

impl Library {
    pub fn from_json(value: Option<&Value>) -> Library {
        let Some(value) = value else { return Library::default() };
        let wrapped = value.get("library").unwrap_or(value);
        serde_json::from_value(wrapped.clone()).unwrap_or_default()
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Attachment {
    pub name: String,
    pub url: String,
}

pub fn attachments_from_json(value: Option<&Value>) -> Vec<Attachment> {
    let Some(value) = value else { return Vec::new() };
    serde_json::from_value(value.get("attachments").cloned().unwrap_or(Value::Null)).unwrap_or_default()
}

pub fn links_from_json(value: Option<&Value>) -> Vec<StudyLink> {
    let Some(value) = value else { return Vec::new() };
    serde_json::from_value(value.get("links").cloned().unwrap_or(Value::Null)).unwrap_or_default()
}

// ── Lookups ───────────────────────────────────────────────────────────────────

pub fn subject<'a>(lib: &'a Library, id: &str) -> Option<&'a Subject> {
    lib.subjects.iter().find(|subject| subject.id == id)
}

pub fn topic_of<'a>(lib: &'a Library, id: &str) -> Option<&'a Topic> {
    lib.topics.iter().find(|topic| topic.id == id)
}

pub fn material_of<'a>(lib: &'a Library, id: &str) -> Option<&'a Material> {
    lib.materials.iter().find(|material| material.id == id)
}

/// Every file under the subject (rolled up from its topics), in name order.
pub fn subject_files<'a>(lib: &'a Library, subject_id: &str) -> Vec<&'a Material> {
    let mut files: Vec<_> = lib.materials.iter().filter(|m| m.scope.subject_id == subject_id).collect();
    files.sort_by(|a, b| a.file_name.cmp(&b.file_name).then_with(|| a.id.cmp(&b.id)));
    files
}

pub fn is_markdown(material: &Material) -> bool {
    material.kind.as_deref() == Some("text") && material.file_name.to_ascii_lowercase().ends_with(".md")
}

pub fn file_kind(material: &Material) -> &'static str {
    if is_markdown(material) {
        "markdown"
    } else if let Some(ext) = material.file_name.rsplit_once('.').map(|(_, ext)| ext.to_ascii_lowercase()) {
        match ext.as_str() {
            "png" | "jpg" | "jpeg" | "gif" | "webp" => "image",
            "mp3" | "m4a" | "aac" | "wav" | "ogg" | "opus" | "flac" => "audio",
            "pdf" => "pdf",
            _ => "text",
        }
    } else {
        "text"
    }
}

/// `"same as <Subject> › <Topic>"` (ideas append `› <Idea>`).
pub fn link_label(lib: &Library, target: &Endpoint) -> Option<String> {
    if target.kind == "topic" {
        let topic = topic_of(lib, &target.id)?;
        let subject = subject(lib, &topic.subject_id)?;
        return Some(format!("same as {} › {}", subject.name, topic.name));
    }
    for sub in &lib.subjects {
        if let Some(idea) = sub.ideas.iter().find(|idea| idea.id == target.id) {
            return Some(format!("same as {} › {}", sub.name, idea.name));
        }
        for topic in lib.topics.iter().filter(|t| t.subject_id == sub.id) {
            if let Some(idea) = topic.ideas.iter().find(|idea| idea.id == target.id) {
                return Some(format!("same as {} › {} › {}", sub.name, topic.name, idea.name));
            }
        }
    }
    None
}

/// Link chips for a topic: every resolved link touching it.
pub fn link_chips(lib: &Library, topic_id: &str) -> Vec<String> {
    let key = Endpoint::topic(topic_id).key();
    lib.links
        .iter()
        .filter(|link| link.a.key() == key || link.b.key() == key)
        .filter_map(|link| {
            let other = if link.a.key() == key { &link.b } else { &link.a };
            link_label(lib, other)
        })
        .collect()
}

// ── Topic tree ────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum RowKind {
    #[default]
    Topic,
    Ghost,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct TopicRow {
    pub id: String,
    pub kind: RowKind,
    pub name: String,
    /// Zero-based indentation (top level = 0, deepest = 2).
    pub depth: usize,
    pub parent_id: Option<String>,
    pub chat_count: usize,
    pub reason: String,
    /// The suggested summary (the web shows it under the ghost name).
    pub summary: String,
    /// Suggested idea names, also shown under the ghost row.
    pub ideas: Vec<String>,
    pub link_chip: String,
    pub promoted_from: String,
    pub suggestion_id: Option<String>,
    pub topic_id: Option<String>,
    pub checked: Option<bool>,
}

/// A parentId is only honoured when the parent exists, belongs to the same
/// subject and is not the topic itself or one of its descendants (a cycle).
/// Otherwise the topic falls back to top level, like the web's
/// `migrateTopicParents`.
pub fn normalized_parent<'a>(lib: &'a Library, subject_id: &str, topic: &'a Topic) -> Option<&'a str> {
    let raw = topic.parent_id.as_deref()?;
    let parent = topic_of(lib, raw)?;
    if parent.subject_id != subject_id || parent.id == topic.id {
        return None;
    }
    let mut current = parent;
    let mut seen = HashSet::new();
    seen.insert(topic.id.clone());
    loop {
        if !seen.insert(current.id.clone()) {
            return None;
        }
        let Some(next_id) = current.parent_id.as_deref() else { break };
        if next_id == topic.id {
            return None;
        }
        let Some(next) = topic_of(lib, next_id) else { break };
        current = next;
    }
    Some(raw)
}

/// 1-based topic depth through normalised parents, capped at three levels.
pub fn topic_depth(lib: &Library, topic_id: &str) -> usize {
    let Some(start) = topic_of(lib, topic_id) else { return 1 };
    let subject_id = &start.subject_id;
    let mut ids = HashSet::new();
    let mut current = start;
    let mut depth = 1;
    while depth < MAX_TOPIC_DEPTH && ids.insert(current.id.clone()) {
        let Some(parent_id) = normalized_parent(lib, subject_id, current) else { break };
        let Some(parent) = topic_of(lib, parent_id) else { break };
        current = parent;
        depth += 1;
    }
    depth.min(MAX_TOPIC_DEPTH)
}

/// A ghost's proposed parent is kept only when it is a real topic of this
/// subject with room for another level. Stale/foreign/deep ids fall back to
/// top level — never a silent reparent (same rule as `parentFor` in ideas.ts).
pub fn ghost_parent(lib: &Library, subject_id: &str, parent_topic_id: Option<&str>) -> Option<String> {
    let raw = parent_topic_id?;
    let topic = topic_of(lib, raw)?;
    (topic.subject_id == subject_id && topic_depth(lib, raw) < MAX_TOPIC_DEPTH).then(|| topic.id.clone())
}

/// Depth-first rows for one subject: a topic is immediately followed by its
/// own subtree before the next sibling (`A, A-child, B, B-child`). Each
/// parent's ghost suggestions follow its real children. Orphaned/foreign
/// parents fall back to top level, and depth is capped at three levels.
pub fn topic_rows(lib: &Library, subject_id: &str) -> Vec<TopicRow> {
    let mut topics: Vec<&Topic> = lib.topics.iter().filter(|t| t.subject_id == subject_id).collect();
    topics.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.name.cmp(&b.name)).then_with(|| a.id.cmp(&b.id)));

    let mut ghosts: Vec<(&Suggestion, usize, &SuggestedTopic)> = Vec::new();
    let mut suggestions: Vec<&Suggestion> = lib
        .suggestions
        .iter()
        .filter(|s| material_of(lib, &s.material_id).is_some_and(|m| m.scope.subject_id == subject_id))
        .collect();
    suggestions.sort_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)));
    for suggestion in suggestions {
        for (index, proposed) in suggestion.topics.iter().enumerate() {
            ghosts.push((suggestion, index, proposed));
        }
    }

    let mut rows = Vec::new();
    walk(lib, subject_id, &topics, &ghosts, None, 0, &mut rows, &mut HashSet::new());
    rows
}

fn walk(
    lib: &Library,
    subject_id: &str,
    topics: &[&Topic],
    ghosts: &[(&Suggestion, usize, &SuggestedTopic)],
    parent_id: Option<&str>,
    depth: usize,
    rows: &mut Vec<TopicRow>,
    seen: &mut HashSet<String>,
) {
    let here = depth.min(MAX_TOPIC_DEPTH - 1);
    let children: Vec<&&Topic> = topics
        .iter()
        .filter(|topic| {
            normalized_parent(lib, subject_id, topic) == parent_id && seen.insert(topic.id.clone())
        })
        .collect();

    for topic in children.iter() {
        let promoted_from = topic
            .promoted_from
            .as_ref()
            .and_then(|id| lib.idea_redirects.get(id).map(String::as_str).or(Some(id.as_str())))
            .and_then(|id| {
                topic_of(lib, id)
                    .map(|t| t.name.clone())
                    .or_else(|| lib.subjects.iter().flat_map(|s| s.ideas.iter()).find(|i| i.id == id).map(|i| i.name.clone()))
            })
            .unwrap_or_else(|| topic.promoted_from.clone().unwrap_or_default());
        rows.push(TopicRow {
            id: topic.id.clone(),
            kind: RowKind::Topic,
            name: topic.name.clone(),
            depth: here,
            parent_id: parent_id.map(str::to_string),
            chat_count: 0,
            reason: String::new(),
            summary: String::new(),
            ideas: Vec::new(),
            link_chip: link_chips(lib, &topic.id).first().cloned().unwrap_or_default(),
            promoted_from,
            suggestion_id: None,
            topic_id: Some(topic.id.clone()),
            checked: None,
        });
        // Depth-first: the child's own subtree (and its ghosts) comes before
        // the next sibling, never after every sibling has been emitted.
        walk(lib, subject_id, topics, ghosts, Some(&topic.id), depth + 1, rows, seen);
    }

    for (suggestion, index, proposed) in ghosts {
        let parent = ghost_parent(lib, subject_id, proposed.parent_topic_id.as_deref());
        if parent.as_deref() != parent_id {
            continue;
        }
        let file = material_of(lib, &suggestion.material_id);
        let reason = if proposed.summary.trim().is_empty() {
            format!("{} · pp. {}–{}", file.map(|f| f.file_name.as_str()).unwrap_or("file"), proposed.pages.from, proposed.pages.to)
        } else {
            proposed.summary.clone()
        };
        rows.push(TopicRow {
            id: format!("{}:{}", suggestion.id, index),
            kind: RowKind::Ghost,
            name: proposed.name.clone(),
            depth: here,
            parent_id: parent_id.map(str::to_string),
            chat_count: 0,
            reason,
            summary: proposed.summary.clone(),
            ideas: proposed.ideas.iter().filter(|idea| !idea.name.trim().is_empty()).map(|idea| idea.name.clone()).collect(),
            link_chip: proposed.link_to.as_ref().and_then(|target| link_label(lib, target)).unwrap_or_default(),
            promoted_from: String::new(),
            // The composite row id is only tree identity; actions use this
            // bare suggestion id.
            suggestion_id: Some(suggestion.id.clone()),
            topic_id: proposed.topic_id.clone(),
            checked: None,
        });
    }
}

// ── Optimistic suggestion actions ─────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub enum Action {
    Accept { id: String },
    Dismiss { id: String },
    AcceptAll { subject_id: Option<String> },
    DismissAll { subject_id: Option<String> },
}

/// The pair needed to paint first and reconcile later.
#[derive(Debug, Clone, PartialEq)]
pub struct Optimistic {
    pub previous: Library,
    pub proposed: Library,
}

impl Optimistic {
    /// Restore the exact library that was shown before the action.
    pub fn rollback(&self) -> Library {
        self.previous.clone()
    }

    /// Replace the optimistic result with the sidecar's answer.
    pub fn commit(&self, server: Library) -> Library {
        server
    }
}

/// Apply an action to a library without any IO.
pub fn apply_action(library: &Library, action: &Action) -> Result<Library, String> {
    match action {
        Action::Dismiss { id } => {
            if !library.suggestions.iter().any(|s| &s.id == id) {
                return Err("That suggestion is gone.".into());
            }
            let mut next = library.clone();
            next.suggestions.retain(|s| &s.id != id);
            Ok(next)
        }
        Action::Accept { id } => accept(library, id),
        Action::AcceptAll { subject_id } => {
            let mut next = library.clone();
            let ids: Vec<String> = next
                .suggestions
                .iter()
                .filter(|s| subject_id.as_ref().is_none_or(|sid| suggestion_subject(&next, s) == Some(sid.as_str())))
                .map(|s| s.id.clone())
                .collect();
            for id in ids {
                next = accept(&next, &id)?;
            }
            Ok(next)
        }
        Action::DismissAll { subject_id } => {
            let mut next = library.clone();
            let keep: HashSet<String> = next
                .suggestions
                .iter()
                .filter(|s| subject_id.as_ref().is_some_and(|sid| suggestion_subject(&next, s) != Some(sid.as_str())))
                .map(|s| s.id.clone())
                .collect();
            next.suggestions.retain(|s| keep.contains(&s.id));
            Ok(next)
        }
    }
}

fn suggestion_subject<'a>(lib: &'a Library, suggestion: &Suggestion) -> Option<&'a str> {
    material_of(lib, &suggestion.material_id).map(|m| m.scope.subject_id.as_str())
}

/// Optimistic pair: the UI repaints from `proposed`, then either commits the
/// server library or rolls back to `previous` when the POST fails.
pub fn optimistic(library: &Library, action: &Action) -> Result<Optimistic, String> {
    let proposed = apply_action(library, action)?;
    Ok(Optimistic { previous: library.clone(), proposed })
}

fn pair_key(a: &Endpoint, b: &Endpoint) -> String {
    let mut keys = [a.key(), b.key()];
    keys.sort();
    keys.join("|")
}

fn link_resolves(lib: &Library, target: &Endpoint) -> bool {
    if target.kind == "topic" {
        return topic_of(lib, &target.id).is_some();
    }
    lib.subjects.iter().any(|subject| {
        subject.ideas.iter().any(|idea| idea.id == target.id)
            || lib.topics.iter().filter(|topic| topic.subject_id == subject.id)
                .any(|topic| topic.ideas.iter().any(|idea| idea.id == target.id))
    })
}

fn is_note(material: &Material) -> bool {
    material.kind.as_deref() == Some("text") && material.file_name.to_ascii_lowercase().ends_with(".md")
}

/// Union of two page ranges (the web keeps one stored copy with a page range
/// per reference; reusing that reference merges the ranges).
fn merge_pages(existing: Option<&Pages>, incoming: Option<&Pages>) -> Option<Pages> {
    match (existing, incoming) {
        (None, None) => None,
        (Some(only), None) | (None, Some(only)) => Some(only.clone()),
        (Some(a), Some(b)) => Some(Pages {
            from: a.from.min(b.from),
            to: a.to.max(b.to),
        }),
    }
}

fn accept(library: &Library, id: &str) -> Result<Library, String> {
    let suggestion = library.suggestions.iter().find(|s| s.id == id).cloned().ok_or("That suggestion is gone.")?;
    let source = material_of(library, &suggestion.material_id).cloned().ok_or("That file no longer exists.")?;
    let subject_id = source.scope.subject_id.clone();
    let mut next = library.clone();
    next.suggestions.retain(|s| s.id != id);

    for (index, proposed) in suggestion.topics.iter().enumerate() {
        // A foreign proposed topic id is ignored: never file a file under a
        // topic from another subject (the web's `topicOf(...)?.subjectId`).
        let proposed_topic = proposed.topic_id.as_ref()
            .and_then(|topic_id| topic_of(&next, topic_id))
            .filter(|topic| topic.subject_id == subject_id);
        let topic_id = if let Some(existing) = proposed_topic {
            existing.id.clone()
        } else {
            let parent_id = ghost_parent(&next, &subject_id, proposed.parent_topic_id.as_deref());
            let existing = next.topics.iter().find(|topic| {
                normalized_parent(&next, &subject_id, topic) == parent_id.as_deref()
                    && topic.name.eq_ignore_ascii_case(&proposed.name)
            });
            if let Some(existing) = existing {
                existing.id.clone()
            } else {
                let new_topic = Topic {
                    id: format!("topic_{}_{}", suggestion.id, index),
                    subject_id: subject_id.clone(),
                    name: proposed.name.clone(),
                    parent_id,
                    order: next.topics.iter().filter(|t| t.subject_id == subject_id).map(|t| t.order).max().unwrap_or(-1) + 1,
                    created_at: suggestion.created_at.clone(),
                    context: String::new(),
                    ideas: Vec::new(),
                    promoted_from: None,
                };
                next.topics.push(new_topic.clone());
                new_topic.id
            }
        };
        if let Some(link_to) = &proposed.link_to {
            let pair = pair_key(&Endpoint::topic(&topic_id), link_to);
            let already = next.links.iter().any(|link| pair_key(&link.a, &link.b) == pair);
            if !already && link_resolves(&next, link_to) {
                next.links.push(StudyLink {
                    id: format!("link_{}_{}", suggestion.id, index),
                    a: Endpoint::topic(&topic_id),
                    b: link_to.clone(),
                    relation: "same".into(),
                });
            }
        }

        let pages = if suggestion.topics.len() == 1 { None } else { Some(proposed.pages.clone()) };
        let scope = Scope { subject_id: subject_id.clone(), topic_id: Some(topic_id.clone()) };
        let sample = Material {
            id: format!("{}_{}", source.id, index),
            sha256: source.sha256.clone(),
            file_name: source.file_name.clone(),
            scope: scope.clone(),
            ..Material::default()
        };
        // Notes are identified by name+scope, never by hash: a second topic
        // references the note with a fresh id. Uploaded files dedupe on the
        // exact sha+scope pair and share the single stored copy.
        let existing_material = if is_note(&source) {
            None
        } else {
            next.materials.iter().find(|material| {
                material.id != source.id
                    && material.sha256 == source.sha256
                    && material.scope.subject_id == scope.subject_id
                    && material.scope.topic_id == scope.topic_id
            }).cloned()
        };
        let material_id = if index == 0 {
            if existing_material.is_some() {
                next.materials.retain(|material| material.id != source.id);
            }
            if let Some(material) = next.materials.iter_mut().find(|m| m.id == source.id) {
                material.scope = scope;
                material.pages = merge_pages(material.pages.as_ref(), pages.as_ref());
            }
            existing_material.map(|material| {
                if let Some(kept) = next.materials.iter_mut().find(|m| m.id == material.id) {
                    kept.pages = merge_pages(kept.pages.as_ref(), pages.as_ref());
                }
                material.id
            }).unwrap_or_else(|| source.id.clone())
        } else if let Some(existing) = existing_material {
            if let Some(kept) = next.materials.iter_mut().find(|m| m.id == existing.id) {
                kept.pages = merge_pages(kept.pages.as_ref(), pages.as_ref());
            }
            existing.id
        } else {
            let mut copy = sample.clone();
            copy.pages = pages.clone();
            next.materials.push(copy);
            sample.id
        };

        if let Some(topic) = next.topics.iter_mut().find(|t| t.id == topic_id) {
            for idea in &proposed.ideas {
                if idea.name.trim().is_empty() {
                    continue;
                }
                if !topic.ideas.iter().any(|existing| existing.name.eq_ignore_ascii_case(&idea.name)) {
                    topic.ideas.push(Idea {
                        id: format!("idea_{}_{}", topic_id, topic.ideas.len()),
                        name: idea.name.clone(),
                        summary: idea.summary.clone(),
                        files: vec![IdeaFile { material_id: material_id.clone(), pages: idea.pages.clone() }],
                        chats: Vec::new(),
                    });
                }
            }
        }
    }
    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixture() -> Library {
        let raw = json!({
            "version": 1,
            "subjects": [
                {"id":"s1","name":"Biology","createdAt":"2026-01-01T00:00:00Z","context":""},
                {"id":"s2","name":"Physics","createdAt":"","context":""}
            ],
            "topics": [
                {"id":"t1","subjectId":"s1","name":"Cells","parentId":null,"order":0,"createdAt":"","context":"","ideas":[]},
                {"id":"t2","subjectId":"s1","name":"Membranes","parentId":"t1","order":0,"createdAt":"","context":"","ideas":[]},
                {"id":"t3","subjectId":"s1","name":"Transport","parentId":"t2","order":0,"createdAt":"","context":"","ideas":[]},
                {"id":"t4","subjectId":"s1","name":"Too deep","parentId":"t3","order":0,"createdAt":"","context":"","ideas":[]},
                {"id":"other","subjectId":"s2","name":"Foreign","parentId":null,"order":0,"createdAt":"","context":"","ideas":[]}
            ],
            "materials": [
                {"id":"m1","sha256":"abc","fileName":"notes.md","pageCount":2,"bytes":10,"scope":{"subjectId":"s1"},"addedAt":"","kind":"text"},
                {"id":"m2","sha256":"def","fileName":"other.md","pageCount":1,"bytes":10,"scope":{"subjectId":"s2"},"addedAt":"","kind":"text"}
            ],
            "suggestions": [
                {"id":"sug1","materialId":"m1","createdAt":"2026-01-01T00:00:00Z","topics":[
                    {"name":"Osmosis","parentTopicId":"t2","pages":{"from":1,"to":2},"summary":"Water movement","ideas":[{"name":"ATP","summary":"Energy currency","pages":"p. 2"}],"linkTo":{"kind":"topic","id":"t2"}}
                ]},
                {"id":"sug2","materialId":"m2","createdAt":"2026-01-01T00:00:00Z","topics":[
                    {"name":"Foreign ghost","pages":{"from":1,"to":1},"summary":"","ideas":[]}
                ]},
                {"id":"sug3","materialId":"m1","createdAt":"2026-01-02T00:00:00Z","topics":[
                    {"name":"Deep ghost","parentTopicId":"t3","pages":{"from":1,"to":1},"summary":"","ideas":[]}
                ]}
            ],
            "links": [
                {"id":"l1","a":{"kind":"topic","id":"t2"},"b":{"kind":"topic","id":"other"},"relation":"same"}
            ],
            "ideaRedirects": {"idea_old": "t2"}
        });
        Library::from_json(Some(&raw))
    }

    #[test]
    fn nests_from_parent_id_and_caps_at_three_levels() {
        let rows = topic_rows(&fixture(), "s1");
        let depth = |id: &str| rows.iter().find(|row| row.id == id).unwrap().depth;
        assert_eq!(depth("t1"), 0);
        assert_eq!(depth("t2"), 1);
        assert_eq!(depth("t3"), 2);
        assert_eq!(depth("t4"), 2, "a fourth level is capped and cannot loop");
        assert!(!rows.iter().any(|row| row.id == "other"));
    }

    #[test]
    fn ghosts_sit_under_their_parent_topic_and_invalid_parents_fall_back() {
        let rows = topic_rows(&fixture(), "s1");
        let find_ghost = |name: &str| rows.iter().find(|row| row.kind == RowKind::Ghost && row.name == name).unwrap().clone();
        let osmosis = find_ghost("Osmosis");
        assert_eq!(osmosis.parent_id.as_deref(), Some("t2"));
        assert_eq!(osmosis.depth, 2);
        assert_eq!(osmosis.link_chip, "same as Biology › Membranes");
        assert_eq!(osmosis.reason, "Water movement");
        let deep = find_ghost("Deep ghost");
        assert_eq!(deep.parent_id, None, "a depth-3 parent has no room below it");
        assert_eq!(deep.depth, 0);
        assert!(!rows.iter().any(|row| row.name == "Foreign ghost"), "another subject's ghost is never shown");
        let t2_at = rows.iter().position(|row| row.id == "t2").unwrap();
        let osmosis_at = rows.iter().position(|row| row.id == osmosis.id).unwrap();
        assert!(osmosis_at > t2_at, "the ghost follows its parent's row");
    }

    #[test]
    fn promoted_from_badge_and_link_chips() {
        let mut lib = fixture();
        lib.topics[1].promoted_from = Some("idea_old".into());
        let rows = topic_rows(&lib, "s1");
        assert_eq!(rows.iter().find(|r| r.id == "t2").unwrap().promoted_from, "Membranes");
        assert_eq!(link_chips(&lib, "t2"), vec!["same as Physics › Foreign"]);
    }

    #[test]
    fn accept_is_optimistic_and_rollback_restores_the_ghost() {
        let lib = fixture();
        let before: Vec<_> = topic_rows(&lib, "s1").iter().map(|r| r.name.clone()).collect();
        let pending = optimistic(&lib, &Action::Accept { id: "sug1".into() }).unwrap();
        let after = topic_rows(&pending.proposed, "s1");
        assert!(!after.iter().any(|row| row.kind == RowKind::Ghost && row.name == "Osmosis"), "the ghost is gone immediately");
        assert!(after.iter().any(|row| row.kind == RowKind::Topic && row.name == "Osmosis"), "accept creates the topic immediately");
        assert_eq!(pending.previous, lib);
        let rolled: Vec<_> = topic_rows(&pending.rollback(), "s1").iter().map(|r| r.name.clone()).collect();
        assert_eq!(rolled, before);
        let committed = pending.commit(lib.clone());
        assert_eq!(committed, lib);
    }

    #[test]
    fn dismiss_is_optimistic_and_bad_ids_do_not_touch_the_library() {
        let lib = fixture();
        let pending = optimistic(&lib, &Action::Dismiss { id: "sug3".into() }).unwrap();
        let rows = topic_rows(&pending.proposed, "s1");
        assert!(!rows.iter().any(|row| row.name == "Deep ghost"));
        assert_eq!(pending.rollback(), lib);
        assert!(optimistic(&lib, &Action::Accept { id: "missing".into() }).is_err());
        assert!(optimistic(&lib, &Action::Dismiss { id: "missing".into() }).is_err());
    }

    #[test]
    fn bulk_actions_only_touch_one_subject() {
        let lib = fixture();
        let next = apply_action(&lib, &Action::DismissAll { subject_id: Some("s1".into()) }).unwrap();
        assert_eq!(next.suggestions.len(), 1);
        assert_eq!(next.suggestions[0].id, "sug2");
        let next = apply_action(&lib, &Action::AcceptAll { subject_id: Some("s1".into()) }).unwrap();
        assert_eq!(next.suggestions.len(), 1);
        assert!(next.topics.iter().any(|t| t.name == "Osmosis"));
    }

    #[test]
    fn depth_first_order_and_orphan_fallback() {
        let mut lib = fixture();
        for (id, name, parent, order) in [
            ("t5", "Second root", None, 1),
            ("t6", "Second child", Some("t5"), 0),
            ("orphan", "Orphan", Some("missing"), 2),
        ] {
            lib.topics.push(Topic {
                id: id.into(), name: name.into(), subject_id: "s1".into(),
                parent_id: parent.map(str::to_string), order, ..Topic::default()
            });
        }
        let rows = topic_rows(&lib, "s1");
        let topic_ids: Vec<_> = rows.iter().filter(|row| row.kind == RowKind::Topic).map(|row| row.id.as_str()).collect();
        let at = |id: &str| topic_ids.iter().position(|found| *found == id).unwrap();
        assert!(at("t1") < at("t2") && at("t2") < at("t3"), "a child follows its parent: {topic_ids:?}");
        assert!(at("t3") < at("t5") && at("t5") < at("t6"), "siblings are walked depth-first: {topic_ids:?}");
        let orphan = rows.iter().find(|row| row.id == "orphan").unwrap();
        assert_eq!(orphan.parent_id, None, "a stale parentId falls back to top level");
        assert_eq!(orphan.depth, 0);
    }

    #[test]
    fn ghost_rows_keep_a_bare_suggestion_id_for_actions() {
        let rows = topic_rows(&fixture(), "s1");
        let ghost = rows.iter().find(|row| row.name == "Osmosis").unwrap();
        assert_eq!(ghost.id, "sug1:0", "the composite id is tree identity only");
        assert_eq!(ghost.suggestion_id.as_deref(), Some("sug1"));
        assert_eq!(ghost.summary, "Water movement");
        assert_eq!(ghost.ideas, vec!["ATP"]);
    }

    #[test]
    fn accept_creates_the_exact_link_pair_even_with_an_existing_neighbour_link() {
        let lib = fixture();
        let next = apply_action(&lib, &Action::Accept { id: "sug1".into() }).unwrap();
        let pair = pair_key(&Endpoint::topic("topic_sug1_0"), &Endpoint::topic("t2"));
        assert!(next.links.iter().any(|link| pair_key(&link.a, &link.b) == pair), "the accepted link is not blocked by t2 ↔ other: {:?}", next.links);
    }

    #[test]
    fn accept_never_files_under_a_foreign_topic_and_owns_the_new_material() {
        let mut lib = fixture();
        lib.suggestions.push(Suggestion {
            id: "sug_foreign".into(), material_id: "m1".into(), created_at: "2026-01-03T00:00:00Z".into(),
            topics: vec![SuggestedTopic {
                name: "Misfile me".into(), topic_id: Some("other".into()), parent_topic_id: None,
                pages: Pages { from: 1, to: 1 }, summary: String::new(),
                ideas: vec![SuggestedIdea { name: "An idea".into(), summary: String::new(), pages: Some("p. 1".into()) }],
                link_to: None,
            }],
        });
        let next = apply_action(&lib, &Action::Accept { id: "sug_foreign".into() }).unwrap();
        let topic = next.topics.iter().find(|topic| topic.name == "Misfile me").unwrap();
        assert_eq!(topic.subject_id, "s1", "a foreign proposed topicId cannot own the file");
        assert_eq!(material_of(&next, "m1").unwrap().scope.topic_id.as_deref(), Some(topic.id.as_str()));
        assert_eq!(topic.ideas[0].files[0].material_id, "m1", "ideas point at the material that was moved");
    }

    #[test]
    fn two_topic_accept_keeps_distinct_material_ids_and_merges_ranges() {
        let mut lib = fixture();
        lib.suggestions.push(Suggestion {
            id: "sug_two".into(), material_id: "m1".into(), created_at: "2026-01-04T00:00:00Z".into(),
            topics: vec![
                SuggestedTopic {
                    name: "First half".into(), topic_id: None, parent_topic_id: None,
                    pages: Pages { from: 1, to: 1 }, summary: String::new(),
                    ideas: vec![SuggestedIdea { name: "One".into(), summary: String::new(), pages: None }], link_to: None,
                },
                SuggestedTopic {
                    name: "Second half".into(), topic_id: None, parent_topic_id: None,
                    pages: Pages { from: 2, to: 2 }, summary: String::new(),
                    ideas: vec![SuggestedIdea { name: "Two".into(), summary: String::new(), pages: None }], link_to: None,
                },
            ],
        });
        let next = apply_action(&lib, &Action::Accept { id: "sug_two".into() }).unwrap();
        let first = material_of(&next, "m1").unwrap();
        let second = material_of(&next, "m1_1").expect("the second reference has its own id");
        assert_eq!(first.pages.as_ref(), Some(&Pages { from: 1, to: 1 }));
        assert_eq!(second.pages.as_ref(), Some(&Pages { from: 2, to: 2 }));
        let second_topic = next.topics.iter().find(|topic| topic.name == "Second half").unwrap();
        assert_eq!(second.scope.topic_id.as_deref(), Some(second_topic.id.as_str()));
        assert!(second_topic.ideas.iter().all(|idea| idea.files.iter().all(|file| file.material_id == "m1_1")));
    }

    #[test]
    fn accept_dedupes_an_uploaded_file_by_sha_and_scope() {
        let mut lib = fixture();
        for (id, topic) in [("m5", None), ("m6", Some("t1"))] {
            lib.materials.push(Material {
                id: id.into(), sha256: "same".into(), file_name: "upload.pdf".into(),
                scope: Scope { subject_id: "s1".into(), topic_id: topic.map(str::to_string) },
                ..Material::default()
            });
        }
        lib.suggestions.push(Suggestion {
            id: "sug_upload".into(), material_id: "m5".into(), created_at: "2026-01-05T00:00:00Z".into(),
            topics: vec![
                SuggestedTopic {
                    name: "Already there".into(), topic_id: Some("t1".into()), parent_topic_id: None,
                    pages: Pages { from: 2, to: 3 }, summary: String::new(), ideas: Vec::new(), link_to: None,
                },
                SuggestedTopic {
                    name: "Another".into(), topic_id: None, parent_topic_id: None,
                    pages: Pages { from: 4, to: 5 }, summary: String::new(), ideas: Vec::new(), link_to: None,
                },
            ],
        });
        let next = apply_action(&lib, &Action::Accept { id: "sug_upload".into() }).unwrap();
        assert!(material_of(&next, "m5").is_none(), "the duplicate reference is dropped: {:?}", next.materials.iter().map(|m| (&m.id, &m.sha256, &m.scope)).collect::<Vec<_>>());
        assert_eq!(material_of(&next, "m6").unwrap().pages.as_ref(), Some(&Pages { from: 2, to: 3 }));
    }

    #[test]
    fn malformed_json_is_an_empty_library_never_an_error() {
        assert_eq!(Library::from_json(Some(&json!({"library": {"subjects": []}}))).subjects.len(), 0);
        assert_eq!(Library::from_json(Some(&json!("nope"))).subjects.len(), 0);
        assert!(attachments_from_json(Some(&json!({"attachments":[{"name":"a.png","url":"/u"}]})))[0].name == "a.png");
        assert_eq!(is_markdown(&Material { kind: Some("text".into()), file_name: "A.MD".into(), ..Material::default() }), true);
    }
}
