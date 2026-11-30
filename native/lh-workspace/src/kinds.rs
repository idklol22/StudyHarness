//! Tile contract: the closed set of kinds and the reference carried by a tile.
//! Mirrors `src/core/study-space/kinds.ts`.

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

/// The closed set of kinds the workspace can open.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TileKind {
    Pdf,
    Slides,
    Note,
    Chat,
    Generated,
}

/// Stable order used when registering placeholder renderers.
pub const TILE_KINDS: [TileKind; 5] = [
    TileKind::Pdf,
    TileKind::Slides,
    TileKind::Note,
    TileKind::Chat,
    TileKind::Generated,
];

pub fn is_tile_kind(value: &str) -> bool {
    TILE_KINDS.iter().any(|kind| kind.as_str() == value)
}

impl TileKind {
    pub fn as_str(self) -> &'static str {
        match self {
            TileKind::Pdf => "pdf",
            TileKind::Slides => "slides",
            TileKind::Note => "note",
            TileKind::Chat => "chat",
            TileKind::Generated => "generated",
        }
    }
}

/// Per-tile state bag. Renderer-owned values live here; only finite positive
/// `page` values are consumed by the pure context code. Insertion ordered,
/// matching the web's `{ ...state }` spread when a layout round-trips.
pub type TileState = IndexMap<String, Value>;

/// One open tile: a reference into the library plus its private state.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TileRef {
    pub id: String,
    pub kind: TileKind,
    pub subject_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chat_id: Option<String>,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<TileState>,
}

/// Insertion-ordered tile registry. Web `Object.keys` order is preserved while
/// parsing/repairing; only serialization sorts ids (as `JSON.stringify` does in
/// `serializeStudySpace`).
pub type TileMap = IndexMap<String, TileRef>;

/// Convenience constructor matching the web test helper `tile(id)`.
pub fn tile(id: &str) -> TileRef {
    TileRef {
        id: id.to_owned(),
        kind: TileKind::Pdf,
        subject_id: "s1".to_owned(),
        file_id: None,
        chat_id: None,
        title: format!("Tile {id}"),
        state: None,
    }
}

impl TileRef {
    pub fn state_str(&self, key: &str) -> Option<&str> {
        self.state.as_ref()?.get(key)?.as_str()
    }

    /// 1-based, floored: a finite `page` becomes at least 1.
    pub fn page(&self) -> Option<i64> {
        let value = self.state.as_ref()?.get("page")?.as_f64()?;
        if !value.is_finite() {
            return None;
        }
        Some(value.max(1.0).floor() as i64)
    }

    /// The stricter layout rule: only a finite positive integer is reported.
    pub fn positive_page(&self) -> Option<i64> {
        let value = self.state.as_ref()?.get("page")?.as_f64()?;
        if value.is_finite() && value.fract() == 0.0 && value > 0.0 {
            Some(value as i64)
        } else {
            None
        }
    }
}

/// One entry in the ordered description of what is currently visible.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VisibleContextEntry {
    pub kind: TileKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_id: Option<String>,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<i64>,
}

const ID_ALPHABET: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";

/// `tile_<timestamp36>_<6 random chars>` with injectable clock/random source.
pub fn make_tile_id(now_ms: i64, rand: &mut dyn FnMut() -> f64) -> String {
    let mut suffix = String::new();
    for _ in 0..6 {
        let raw = rand();
        let r = if raw.is_finite() { raw } else { 0.0 };
        let index = (r * 36.0).floor() as i64;
        let index = index.clamp(0, 35) as usize;
        suffix.push(ID_ALPHABET[index] as char);
    }
    let stamp = now_ms.max(0) as u64;
    format!("tile_{}_{}", radix36(stamp), suffix)
}

fn radix36(mut value: u64) -> String {
    if value == 0 {
        return "0".to_owned();
    }
    let mut out = Vec::new();
    while value > 0 {
        out.push(ID_ALPHABET[(value % 36) as usize] as char);
        value /= 36;
    }
    out.iter().rev().collect()
}

/// Describe `ids` in order. Unknown ids are skipped and repeats emitted once.
pub fn visible_context_of(tiles: &[TileRef], ids: &[String]) -> Vec<VisibleContextEntry> {
    let mut by_id: BTreeMap<&str, &TileRef> = BTreeMap::new();
    for item in tiles {
        by_id.entry(&item.id).or_insert(item);
    }
    let mut seen = std::collections::BTreeSet::new();
    let mut out = Vec::new();
    for id in ids {
        if !seen.insert(id.as_str()) {
            continue;
        }
        let Some(tile) = by_id.get(id.as_str()) else { continue };
        out.push(VisibleContextEntry {
            kind: tile.kind,
            file_id: tile.file_id.clone().filter(|s| !s.is_empty()),
            title: tile.title.clone(),
            page: tile.page(),
        });
    }
    out
}

/// Convert a JSON object to the tile state bag used by persisted layouts.
pub fn tile_state_from_json(value: &Value) -> Option<TileState> {
    let object = value.as_object()?;
    Some(object.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
}
