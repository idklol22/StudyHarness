//! Representative `/api/study/*` data for offline runs and tests (T173).
//! Shapes mirror `app/api/study/**/route.ts` and `src/core/study/model.ts`.
//! Suggestion actions are applied with the same pure rules as `lh-study`.

use lh_study::{Action, Library};
#[cfg(test)]
use lh_study::Suggestion;
use serde_json::{json, Value};

pub const NOTE_ID: &str = "mat_md_guide";

pub fn library() -> Value {
    json!({
        "version": 1,
        "subjects": [
            {"id": "s_bio", "name": "Biology", "createdAt": "2026-01-04T09:00:00Z", "context": "", "color": 140,
             "ideas": [{"id": "idea_osm", "name": "Osmosis", "summary": "Water across a membrane", "files": [], "chats": []}]},
            {"id": "s_phys", "name": "Physics", "createdAt": "2026-01-05T09:00:00Z", "context": ""},
            {"id": "s_hist", "name": "History", "createdAt": "2026-01-06T09:00:00Z", "context": ""}
        ],
        "topics": [
            {"id": "t_cells", "subjectId": "s_bio", "name": "Cell structure", "parentId": null, "order": 0, "createdAt": "", "context": "", "ideas": []},
            {"id": "t_membranes", "subjectId": "s_bio", "name": "Membranes", "parentId": "t_cells", "order": 1, "createdAt": "", "context": "", "ideas": []},
            {"id": "t_transport", "subjectId": "s_bio", "name": "Transport", "parentId": "t_membranes", "order": 2, "createdAt": "", "context": "", "ideas": []},
            {"id": "t_osmosis", "subjectId": "s_bio", "name": "Osmosis", "parentId": "t_transport", "order": 3, "createdAt": "", "context": "", "ideas": [], "promotedFrom": "idea_osm"},
            {"id": "t_genetics", "subjectId": "s_bio", "name": "Genetics", "parentId": null, "order": 4, "createdAt": "", "context": "", "ideas": []},
            {"id": "t_waves", "subjectId": "s_phys", "name": "Waves", "parentId": null, "order": 0, "createdAt": "", "context": "", "ideas": []}
        ],
        "materials": [
            {"id": NOTE_ID, "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
             "fileName": "Study guide.md", "pageCount": 2, "bytes": 2048, "scope": {"subjectId": "s_bio"},
             "addedAt": "2026-01-07T09:00:00Z", "kind": "text",
             "meta": {"title": "Cell biology study guide", "kind": "other", "lecture": 1}},
            {"id": "mat_pdf_intro", "sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
             "fileName": "Lecture 1.pdf", "pageCount": 12, "bytes": 900_000, "scope": {"subjectId": "s_bio", "topicId": "t_cells"},
             "addedAt": "2026-01-08T09:00:00Z", "meta": {"lecture": 1, "kind": "slides", "title": "Intro"}},
            {"id": "mat_audio_note", "sha256": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
             "fileName": "Voice memo.m4a", "pageCount": 1, "bytes": 120_000, "scope": {"subjectId": "s_bio"},
             "addedAt": "2026-01-09T09:00:00Z",
             "phone": {"mime": "audio/mp4", "durationSec": 94, "messageId": "m1", "sentAt": "2026-01-09T09:00:00Z"}}
        ],
        "suggestions": [
            {"id": "sug_active", "materialId": NOTE_ID, "createdAt": "2026-01-10T09:00:00Z", "topics": [
                {"name": "Active transport", "parentTopicId": "t_membranes", "pages": {"from": 1, "to": 2},
                 "summary": "Pumps and gradients move ions against their gradient",
                 "ideas": [{"name": "ATP", "summary": "Energy currency", "pages": "p. 2"}],
                 "linkTo": {"kind": "topic", "id": "t_waves"}}
            ]},
            {"id": "sug_signal", "materialId": NOTE_ID, "createdAt": "2026-01-11T09:00:00Z", "topics": [
                {"name": "Signalling", "pages": {"from": 2, "to": 2}, "summary": "",
                 "ideas": [{"name": "Receptors", "summary": ""}]}
            ]}
        ],
        "links": [
            {"id": "link_1", "a": {"kind": "topic", "id": "t_genetics"}, "b": {"kind": "topic", "id": "t_waves"}, "relation": "same"}
        ],
        "ideaRedirects": {"idea_osm": "t_osmosis"},
        "deadlines": []
    })
}

/// A tiny valid 1×1 PNG streamed for `/api/study/note-image` requests.
pub const NOTE_IMAGE_BASE64: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/// Virtual pages joined with `\n` exactly like `lib/note-text.ts`. The
/// fixture note exercises every block type; any other Markdown material gets
/// a small deterministic page so a non-fixture note is readable too.
pub fn note_page(material_id: &str, page: usize) -> Option<Value> {
    if page < 1 || page > 8 {
        return None;
    }
    if material_id != NOTE_ID {
        return Some(json!({
            "version": 1,
            "text": format!("# {material_id}\n\nPage {page} of a note that was not a fixture.\n")
        }));
    }
    if page > 2 {
        return None;
    }
    let text = if page == 1 {
        concat!(
            "# Cell biology study guide\n\n",
            "Welcome to **cell biology** with *marks*, `inline code` and a [reference](https://example.com).\n\n",
            "## Key ideas\n\n",
            "- Membranes\n",
            "  - Transport\n",
            "    - Osmosis\n",
            "- [x] Read chapter 1\n",
            "- [ ] Watch the lecture\n\n",
            "> A quote about gradients and equilibrium.\n\n",
            "```text\nfn diffusion() -> bool { true }\n```\n"
        )
    } else {
        concat!(
            "| Topic | Pages |\n",
            "| --- | --- |\n",
            "| Membranes | 3-9 |\n",
            "| Transport | 10-14 |\n\n",
            "![diagram](diagram.png)\n\n",
            "![lecture](recording.mp3)\n\n",
            "---\n"
        )
    };
    Some(json!({"version": 1, "text": text}))
}

pub fn links() -> Value {
    let lib = library();
    json!({
        "version": 1,
        "links": lib["links"].clone(),
        "suggestions": []
    })
}

pub fn attachments() -> Value {
    json!({
        "version": 1,
        "attachments": [
            {"name": "diagram.png", "url": "/api/study/note-image/abc123"},
            {"name": "lecture-slide.jpg", "url": "/api/study/note-image/def456"}
        ]
    })
}

/// Apply the same suggestion actions the UI uses, keeping the fixture library
/// in memory for the lifetime of this sidecar process.
pub fn apply_library_action(current: &Value, body: &Value) -> Value {
    let action = body.get("action").and_then(Value::as_str).unwrap_or_default();
    let id = body.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
    let subject_id = body.get("subjectId").and_then(Value::as_str).map(str::to_string);
    let library: Library = Library::from_json(Some(current));
    if action == "set-meta" {
        let mut next = library.clone();
        let patch = body.get("meta").cloned().unwrap_or(Value::Null);
        let Some(material) = next.materials.iter_mut().find(|material| material.id == id) else {
            return json!({"version": 1, "error": "That file no longer exists."});
        };
        let mut meta = material.meta.clone().unwrap_or_default();
        if let Some(title) = patch.get("title").and_then(Value::as_str) {
            meta.title = Some(title.to_string());
        }
        if let Some(kind) = patch.get("kind").and_then(Value::as_str) {
            meta.kind = Some(kind.to_string());
        }
        if let Some(date) = patch.get("date").and_then(Value::as_str) {
            meta.date = Some(date.to_string());
        }
        material.meta = Some(meta);
        return json!({"version": 1, "library": serde_json::to_value(next).unwrap_or(Value::Null)});
    }
    if action == "remove-material" {
        let mut next = library.clone();
        let before = next.materials.len();
        next.materials.retain(|material| material.id != id);
        if next.materials.len() == before {
            return json!({"version": 1, "error": "That file no longer exists."});
        }
        return json!({"version": 1, "library": serde_json::to_value(next).unwrap_or(Value::Null)});
    }
    let action = match action {
        "accept-suggestion" => Action::Accept { id },
        "dismiss-suggestion" => Action::Dismiss { id },
        "accept-all-suggestions" => Action::AcceptAll { subject_id },
        "dismiss-all-suggestions" => Action::DismissAll { subject_id },
        _ => return json!({"version": 1, "error": "Unknown action."}),
    };
    match lh_study::apply_action(&library, &action) {
        Ok(next) => {
            let topics: Vec<Value> = match &action {
                Action::Accept { .. } | Action::AcceptAll { .. } => next
                    .topics
                    .iter()
                    .map(|t| json!({"id": t.id, "name": t.name}))
                    .collect(),
                _ => Vec::new(),
            };
            json!({"version": 1, "library": serde_json::to_value(next).unwrap_or(Value::Null), "topics": topics})
        }
        Err(error) => json!({"version": 1, "error": error}),
    }
}

/// T177: POST /api/study/note {action:"create", ...} — one atomic create in
/// the in-memory fixture library, returning the same shape as the web route.
pub fn create_note(current: &Value, body: &Value) -> Value {
    let subject_id = body.get("subjectId").and_then(Value::as_str).unwrap_or_default().to_string();
    let name = body.get("name").and_then(Value::as_str).unwrap_or("New note").to_string();
    if subject_id.is_empty() {
        return json!({"error": "A subjectId is required."});
    }
    let mut next = current.clone();
    let count = next.get("materials").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
    let id = format!("mat_created_{count}");
    let material = json!({
        "id": id,
        "sha256": format!("created{count:064}"),
        "fileName": format!("{name}.md"),
        "pageCount": 1,
        "bytes": 0,
        "scope": {"subjectId": subject_id},
        "addedAt": "2026-11-30T12:00:00Z",
        "kind": "text",
    });
    if let Some(materials) = next.get_mut("materials").and_then(Value::as_array_mut) {
        materials.push(material);
    }
    json!({"material": {"id": id}, "library": next, "fileName": format!("{name}.md"), "folder": "notes", "duplicate": false})
}

/// T177: POST /api/study/materials/:id/text {text} — acknowledged in memory.
pub fn save_note_text(current: &Value, material_id: &str, body: &Value) -> Value {
    if body.get("text").and_then(Value::as_str).is_none() {
        return json!({"error": "The note text must be text."});
    }
    let exists = current
        .get("materials")
        .and_then(Value::as_array)
        .is_some_and(|items| items.iter().any(|m| m.get("id").and_then(Value::as_str) == Some(material_id)));
    if !exists {
        return json!({"error": "That file no longer exists."});
    }
    json!({"library": current.clone()})
}

/// The fixture suggestions, exposed for protocol tests.
#[cfg(test)]
pub fn suggestions() -> Vec<Suggestion> {
    let lib: Library = Library::from_json(Some(&library()));
    lib.suggestions
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fixture_suggestions_have_a_subtopic_parent_and_a_cross_subject_link() {
        let list = suggestions();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].topics[0].parent_topic_id.as_deref(), Some("t_membranes"));
        assert_eq!(list[0].topics[0].link_to.as_ref().unwrap().id, "t_waves");
    }

    #[test]
    fn note_pages_cover_every_reader_block() {
        let first = note_page(NOTE_ID, 1).unwrap();
        let second = note_page(NOTE_ID, 2).unwrap();
        let text = format!("{}\n{}", first["text"].as_str().unwrap(), second["text"].as_str().unwrap());
        for marker in ["# ", "**", "*", "`", "[", "- ", "- [x]", "- [ ]", ">", "```", "| ", "![", "---"] {
            assert!(text.contains(marker), "fixture Markdown is missing {marker}");
        }
        assert!(note_page(NOTE_ID, 3).is_none());
        let other = note_page("some_other_note", 1).unwrap();
        assert!(other["text"].as_str().unwrap().contains("some_other_note"), "any material can be read");
    }

    #[test]
    fn t177_file_actions_mutate_the_fixture_library() {
        let mut current = library();
        let created = create_note(&current, &json!({"subjectId": "s_bio", "name": "Fresh note", "text": "# Fresh note\n"}));
        assert!(created.get("error").is_none());
        let id = created["material"]["id"].as_str().unwrap();
        assert!(created["library"]["materials"].as_array().unwrap().iter().any(|m| m["id"].as_str() == Some(id)));
        current = created["library"].clone();

        let saved = save_note_text(&current, id, &json!({"text": "# Renamed body"}));
        assert!(saved.get("error").is_none());
        let renamed = apply_library_action(&current, &json!({"action": "set-meta", "id": id, "meta": {"title": "Fresh renamed"}}));
        assert_eq!(renamed["library"]["materials"].as_array().unwrap().iter().find(|m| m["id"].as_str() == Some(id)).unwrap()["meta"]["title"], "Fresh renamed");
        current = renamed["library"].clone();

        let removed = apply_library_action(&current, &json!({"action": "remove-material", "id": id}));
        assert!(removed.get("error").is_none());
        assert!(!removed["library"]["materials"].as_array().unwrap().iter().any(|m| m["id"].as_str() == Some(id)));
    }

    #[test]
    fn suggestion_actions_mutate_the_fixture_library() {
        let mut current = library();
        let accepted = apply_library_action(&current, &json!({"action": "accept-suggestion", "id": "sug_active"}));
        assert!(accepted.get("error").is_none());
        assert!(accepted["library"]["topics"].as_array().unwrap().iter().any(|t| t["name"] == "Active transport"));
        current = accepted["library"].clone();
        let dismissed = apply_library_action(&current, &json!({"action": "dismiss-suggestion", "id": "sug_signal"}));
        assert_eq!(dismissed["library"]["suggestions"].as_array().unwrap().len(), 0);
    }
}
