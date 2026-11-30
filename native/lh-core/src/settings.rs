//! Pure Settings view models: record diff/save, key masking, and decoders for
//! `/api/settings*`, `/api/keys`, `/api/themes`, `/api/models` and `/api/usage`.
//! Secrets never enter a Debug/Display implementation or the snapshot.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::fmt;

/// The `appearance` values the native panel binds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppearanceView {
    pub theme: String,
    pub style: String,
    pub reduced_motion: bool,
}

pub fn appearance_of(record: &Value) -> AppearanceView {
    // Accepts either the full record or the appearance section itself.
    let appearance = Some(record.get("appearance").unwrap_or(record));
    let glass_panels = appearance.and_then(|value| value.get("glassPanels")).and_then(Value::as_bool);
    AppearanceView {
        theme: appearance
            .and_then(|value| value.get("theme"))
            .and_then(Value::as_str)
            .unwrap_or("default")
            .to_string(),
        // Absent = Glass, exactly like the web app's `glassPanelAttr`.
        style: if glass_panels == Some(false) { "minimal" } else { "glass" }.to_string(),
        reduced_motion: appearance
            .and_then(|value| value.get("reducedMotion"))
            .and_then(Value::as_bool)
            .unwrap_or(false),
    }
}

/// The whole settings record plus the sections staged by the user. Writes are
/// replace-whole per section (the web contract); `changed_sections` emits only
/// what actually changed so a click never clobbers a sibling section.
#[derive(Debug, Clone)]
pub struct SettingsDraft {
    baseline: Value,
    staged: BTreeMap<String, Value>,
}

impl SettingsDraft {
    pub fn new(record: Value) -> Self {
        Self { baseline: record, staged: BTreeMap::new() }
    }

    /// GET /api/settings wraps the record in `{settings: …}`.
    pub fn from_envelope(value: &Value) -> Result<Self, serde_json::Error> {
        let record = unwrap_settings(value);
        if !record.is_object() {
            return Err(serde_json::from_str::<Value>("null").unwrap_err());
        }
        Ok(Self::new(record.clone()))
    }

    fn section(&self, name: &str) -> Value {
        self.staged
            .get(name)
            .cloned()
            .or_else(|| self.baseline.get(name).cloned())
            .unwrap_or_else(|| Value::Object(Map::new()))
    }

    fn stage(&mut self, name: &str, section: Value) {
        self.staged.insert(name.to_string(), section);
    }

    pub fn appearance(&self) -> AppearanceView {
        appearance_of(&self.section("appearance"))
    }

    pub fn set_theme(&mut self, theme: &str) {
        let mut appearance = self.section("appearance");
        object(&mut appearance).insert("theme".into(), Value::String(theme.to_string()));
        self.stage("appearance", appearance);
    }

    pub fn set_style(&mut self, style: &str) {
        let mut appearance = self.section("appearance");
        object(&mut appearance).insert("glassPanels".into(), Value::Bool(style != "minimal"));
        self.stage("appearance", appearance);
    }

    pub fn set_reduced_motion(&mut self, reduced: bool) {
        let mut appearance = self.section("appearance");
        object(&mut appearance).insert("reducedMotion".into(), Value::Bool(reduced));
        self.stage("appearance", appearance);
    }

    /// Configure one model slot (`strong`, `cheap`, `vision`).
    pub fn set_model(&mut self, slot: &str, provider: &str, id: &str) {
        let mut models = self.section("models");
        let mut entry = models
            .get(slot)
            .cloned()
            .unwrap_or_else(|| Value::Object(Map::new()));
        object(&mut entry).insert(
            "model".into(),
            serde_json::json!({"provider": provider, "id": id}),
        );
        object(&mut models).insert(slot.to_string(), entry);
        self.stage("models", models);
    }

    /// A prompt override switch lives in `agent.prompts`.
    pub fn set_prompt(&mut self, path: &str, enabled: bool) {
        let mut agent = self.section("agent");
        let mut prompts = agent
            .get("prompts")
            .cloned()
            .unwrap_or_else(|| Value::Object(Map::new()));
        object(&mut prompts).insert(path.to_string(), Value::Bool(enabled));
        object(&mut agent).insert("prompts".into(), prompts);
        self.stage("agent", agent);
    }

    /// Section name → replace-whole body for `PUT /api/settings/:section`.
    pub fn changed_sections(&self) -> BTreeMap<String, Value> {
        self.staged
            .iter()
            .filter(|(name, section)| self.baseline.get(name.as_str()) != Some(*section))
            .map(|(name, section)| (name.clone(), section.clone()))
            .collect()
    }

    /// The acknowledged record becomes the new baseline. A late acknowledgement
    /// can therefore never roll back a newer staged change.
    pub fn acknowledge(&mut self, value: &Value) {
        let record = unwrap_settings(value);
        if record.is_object() {
            self.baseline = record.clone();
            self.staged.retain(|name, section| self.baseline.get(name.as_str()) != Some(section));
        }
    }

    pub fn record(&self) -> &Value {
        &self.baseline
    }
}

fn object(value: &mut Value) -> &mut Map<String, Value> {
    if !value.is_object() {
        *value = Value::Object(Map::new());
    }
    value.as_object_mut().expect("object")
}

fn unwrap_settings(value: &Value) -> &Value {
    value.get("settings").unwrap_or(value)
}

// ── Keys: masking is the only representation the UI ever sees ───────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyInfo {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub docs_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyStatus {
    pub id: String,
    #[serde(default)]
    pub info: Option<KeyInfo>,
    #[serde(default)]
    pub present: bool,
    #[serde(default)]
    pub masked: Option<String>,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub shadowed_by_env: bool,
}

impl KeyStatus {
    /// Never trust a mask from the wire: rebuild it from length only, so an
    /// accidental suffix in an upstream response cannot leak here.
    pub fn sanitized(mut self) -> Self {
        self.masked = self.masked.map(|mask| sanitize_mask(&mask));
        self
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInfo {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub env_var: String,
    #[serde(default)]
    pub label: String,
}

pub fn decode_keys(value: &Value) -> Result<(Vec<KeyStatus>, Vec<ProviderInfo>), serde_json::Error> {
    let keys = value
        .get("keys")
        .cloned()
        .unwrap_or_else(|| Value::Array(Vec::new()));
    let providers = value
        .get("providers")
        .cloned()
        .unwrap_or_else(|| Value::Array(Vec::new()));
    Ok((
        serde_json::from_value::<Vec<KeyStatus>>(keys)?
            .into_iter()
            .map(KeyStatus::sanitized)
            .collect(),
        serde_json::from_value(providers)?,
    ))
}

/// Mask a value typed into the native key editor. Only its length survives;
/// custom/endpoint binding credentials are fully redacted at every length.
pub fn mask_key(id: &str, value: &str) -> String {
    if value.trim().is_empty() || id.contains("CUSTOM") || id.ends_with("_BINDING") {
        return "••••".to_string();
    }
    format!("•••••• ({} chars)", value.trim().chars().count())
}

/// Keep only the length of an upstream mask, never its characters.
pub fn sanitize_mask(mask: &str) -> String {
    let length = mask
        .split_once('(')
        .and_then(|(_, tail)| tail.split_once(" chars"))
        .and_then(|(digits, _)| digits.trim().parse::<usize>().ok());
    match length {
        Some(n) => mask_key("key", &"•".repeat(n)),
        None => "••••".to_string(),
    }
}

/// The plaintext lives only inside this in-memory draft. Its `Debug` output
/// contains the mask, so an accidental log line cannot print a credential.
pub struct KeyDraft {
    id: String,
    value: String,
}

impl KeyDraft {
    pub fn new(id: impl Into<String>, value: impl Into<String>) -> Self {
        Self { id: id.into(), value: value.into() }
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn masked(&self) -> String {
        mask_key(&self.id, &self.value)
    }

    pub fn body(&self) -> Value {
        serde_json::json!({"value": self.value})
    }
}

impl fmt::Debug for KeyDraft {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("KeyDraft")
            .field("id", &self.id)
            .field("masked", &self.masked())
            .finish()
    }
}

// ── Catalogs and usage ──────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeInfo {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub mode: String,
    #[serde(default)]
    pub builtin: bool,
}

pub fn decode_themes(value: &Value) -> Result<Vec<ThemeInfo>, serde_json::Error> {
    serde_json::from_value(value.get("themes").cloned().unwrap_or_else(|| Value::Array(Vec::new())))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub provider: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelProvider {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub key_present: bool,
}

pub fn decode_models(value: &Value) -> Result<(Vec<ModelInfo>, Vec<ModelProvider>), serde_json::Error> {
    let models = serde_json::from_value(value.get("models").cloned().unwrap_or_else(|| Value::Array(Vec::new())))?;
    let providers = serde_json::from_value(value.get("providers").cloned().unwrap_or_else(|| Value::Array(Vec::new())))?;
    Ok((models, providers))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptSegment {
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub shared: bool,
}

pub fn decode_prompts(value: &Value) -> Result<BTreeMap<String, Vec<PromptSegment>>, serde_json::Error> {
    let mut out = BTreeMap::new();
    for (name, segments) in value.as_object().ok_or_else(|| serde_json::from_str::<Value>("null").unwrap_err())? {
        if segments.is_array() {
            out.insert(name.clone(), serde_json::from_value(segments.clone())?);
        }
    }
    Ok(out)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UsageTotals {
    #[serde(default)]
    pub calls: u64,
    #[serde(default)]
    pub input: u64,
    #[serde(default)]
    pub output: u64,
    #[serde(default)]
    pub cache_read: u64,
    #[serde(default)]
    pub cache_write: u64,
    #[serde(default)]
    pub cost_usd: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageReport {
    #[serde(default)]
    pub days: u32,
    #[serde(default)]
    pub total: UsageTotals,
}

impl UsageReport {
    pub fn decode(value: &Value) -> Result<Self, serde_json::Error> {
        serde_json::from_value(value.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixtures;

    fn json(text: &str) -> Value {
        serde_json::from_str(text).unwrap()
    }

    #[test]
    fn decodes_every_endpoint_fixture() {
        let settings = json(fixtures::SETTINGS);
        let draft = SettingsDraft::from_envelope(&settings).unwrap();
        assert_eq!(draft.appearance(), AppearanceView {
            theme: "default".into(),
            style: "glass".into(),
            reduced_motion: false,
        });

        let prompts = decode_prompts(&json(fixtures::SETTINGS_PROMPTS)).unwrap();
        assert_eq!(prompts["teacher"].len(), 2);
        assert_eq!(prompts["teacher"][1].path, "shared/base.md");

        let (keys, providers) = decode_keys(&json(fixtures::KEYS)).unwrap();
        assert_eq!(keys.len(), 2);
        assert_eq!(providers.len(), 2);
        assert!(keys[0].masked.as_deref().unwrap().starts_with("••••"));

        let themes = decode_themes(&json(fixtures::THEMES)).unwrap();
        assert_eq!(themes.len(), 2);
        assert_eq!(themes[1].mode, "light");

        let (models, model_providers) = decode_models(&json(fixtures::MODELS)).unwrap();
        assert_eq!(models.len(), 2);
        assert_eq!(model_providers[0].id, "openrouter");

        let usage = UsageReport::decode(&json(fixtures::USAGE)).unwrap();
        assert_eq!(usage.total.calls, 42);
        assert_eq!(usage.days, 7);

        let write = serde_json::from_value::<crate::today::TodayWriteResponse>(json(fixtures::TASK_WRITE)).unwrap();
        assert_eq!(write.task.id, "task_new");
        let pictures = serde_json::from_value::<Vec<String>>(json(fixtures::WIDGET_PICTURES)["pictures"].clone()).unwrap();
        assert_eq!(pictures.len(), 2);
        let status = serde_json::from_value::<KeyStatus>(json(fixtures::KEY_STATUS)["status"].clone()).unwrap();
        assert_eq!(status.id, "DEEPGRAM_API_KEY");
        let ack = SettingsDraft::from_envelope(&json(fixtures::SETTINGS_ACK)).unwrap();
        assert!(ack.changed_sections().is_empty());
    }

    #[test]
    fn settings_diff_writes_only_changed_sections_and_keeps_siblings() {
        let mut draft = SettingsDraft::from_envelope(&json(fixtures::SETTINGS)).unwrap();
        draft.set_style("minimal");
        draft.set_reduced_motion(true);
        let changes = draft.changed_sections();
        assert_eq!(changes.len(), 1, "both appearance edits are one section write");
        let appearance = &changes["appearance"];
        assert_eq!(appearance["glassPanels"], false);
        assert_eq!(appearance["reducedMotion"], true);
        assert_eq!(appearance["theme"], "default", "sibling fields ride along");
        assert!(changes.get("models").is_none());

        draft.set_model("strong", "openrouter", "new/model");
        draft.set_prompt("teacher/55-images.md", false);
        assert_eq!(draft.changed_sections().len(), 3);
        assert_eq!(draft.changed_sections()["models"]["strong"]["model"]["id"], "new/model");
        assert_eq!(draft.changed_sections()["agent"]["prompts"]["teacher/55-images.md"], false);
    }

    #[test]
    fn acknowledgement_becomes_the_new_baseline() {
        let mut draft = SettingsDraft::from_envelope(&json(fixtures::SETTINGS)).unwrap();
        draft.set_style("minimal");
        let mut ack = json(fixtures::SETTINGS);
        ack["settings"]["appearance"]["glassPanels"] = Value::Bool(false);
        draft.acknowledge(&ack);
        assert!(draft.changed_sections().is_empty());
        assert_eq!(draft.appearance().style, "minimal");
    }

    #[test]
    fn key_masking_never_exposes_a_key() {
        let secret = "sk-live-9f8e7d6c5b4a3210";
        let mask = mask_key("OPENROUTER_API_KEY", secret);
        assert!(!mask.contains(secret));
        assert!(!mask.contains("3210"));
        assert!(!mask.contains('k'));
        assert_eq!(mask, "•••••• (24 chars)");
        assert_eq!(mask_key("LH_CUSTOM_AUTH_BINDING", secret), "••••");
        assert_eq!(mask_key("OPENROUTER_API_KEY", ""), "••••");

        let draft = KeyDraft::new("OPENROUTER_API_KEY", secret);
        let debug = format!("{draft:?}");
        assert!(!debug.contains(secret));
        assert!(debug.contains("••••••"));
        let body = draft.body();
        assert_eq!(body["value"], secret, "the plaintext is only sent to the sidecar");
    }

    #[test]
    fn upstream_masks_are_sanitized_before_display() {
        let leaked = json(fixtures::KEYS);
        let (keys, _) = decode_keys(&leaked).unwrap();
        for key in keys {
            let Some(mask) = key.masked else { continue };
            assert!(!mask.contains("HUB_TOKEN"));
            assert!(mask.starts_with("••••"));
        }
        assert_eq!(sanitize_mask("sk-live-1234 (17 chars)"), "•••••• (17 chars)");
        assert_eq!(sanitize_mask("plaintext"), "••••");
    }
}
