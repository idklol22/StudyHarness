//! T172 adapters between the Slint globals and the pure lh-core view models.
//!
//! The first frame is painted synchronously from the lh-core snapshot (no
//! loading state). Writes are applied to the local model immediately, sent to
//! the sidecar quietly, and rolled back by id if the sidecar rejects them.
//! Key values exist only in a `KeyDraft` on their way to the wire; the UI ever
//! sees a length-only mask.

use crate::{AgendaRow, App, CalendarCell, KeyRow, ModelRow, PromptRow, ProviderRow, SettingsState, TaskRow, ThemeRow, TodayState, WidgetTile};
use lh_core::settings::{
    decode_keys, decode_models, decode_prompts, decode_themes, AppearanceView, KeyDraft, KeyInfo, KeyStatus,
    ModelInfo, ModelProvider, PromptSegment, ProviderInfo, SettingsDraft, ThemeInfo, UsageReport,
};
use lh_core::today::{build_calendar_cells, first_day_of_adjacent_month, format_long_date, month_title, task_heading, widget_tiles, TaskState, TodayResponse, TodayWriteResponse};
use lh_core::Snapshot;
use serde_json::{json, Value};
use slint::{ComponentHandle, Global, Image, ModelRc, SharedString, TimerMode, VecModel};
use std::path::{Path, PathBuf};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// One sidecar call from the UI thread. The runtime and client stay on the
/// background thread; only the method, path, body and a callback cross over.
pub struct Request {
    pub method: &'static str,
    pub path: String,
    pub body: Value,
    pub reply: Box<dyn FnOnce(Result<Value, lh_client::Error>) + Send>,
}

/// Lightweight, cloneable request handle passed to `wire`. It is not a client
/// and owns no runtime, so parallel native lanes cannot fight over the shell.
#[derive(Clone)]
pub struct RequestHandle {
    sender: tokio::sync::mpsc::UnboundedSender<Request>,
}

impl RequestHandle {
    pub fn new(sender: tokio::sync::mpsc::UnboundedSender<Request>) -> Self {
        Self { sender }
    }

    pub fn send(&self, method: &'static str, path: impl Into<String>, body: Value, reply: Box<dyn FnOnce(Result<Value, lh_client::Error>) + Send>) {
        let _ = self.sender.send(Request { method, path: path.into(), body, reply });
    }
}

#[derive(Clone)]
struct Ctx {
    requests: RequestHandle,
}

struct Focus {
    seconds: u32,
    running: bool,
}

struct ViewState {
    tasks: TaskState,
    today: TodayResponse,
    today_key: String,
    pictures: Vec<String>,
    picture_index: usize,
    settings: SettingsDraft,
}

impl ViewState {
    fn from_snapshot(snapshot: &Snapshot) -> Self {
        let today_key = today_iso();
        let today = snapshot
            .get("/api/today")
            .and_then(|value| TodayResponse::decode(value).ok())
            .unwrap_or_else(|| TodayResponse::empty(&today_key));
        let settings = snapshot
            .get("/api/settings")
            .and_then(|value| SettingsDraft::from_envelope(value).ok())
            .unwrap_or_else(|| SettingsDraft::new(json!({})));
        Self {
            tasks: TaskState::new(today.groups.clone()),
            today,
            today_key,
            pictures: Vec::new(),
            picture_index: 0,
            settings,
        }
    }
}

/// Catalog responses are pure caches; they are decoded from the same snapshot
/// and never fetched in a way that could leave a panel blank.
#[derive(Default)]
struct Catalogs {
    usage: Option<UsageReport>,
    keys: Vec<KeyStatus>,
    key_providers: Vec<ProviderInfo>,
    themes: Vec<ThemeInfo>,
    models: Vec<ModelInfo>,
    providers: Vec<ModelProvider>,
    prompts: BTreeMap<String, Vec<PromptSegment>>,
}

static CATALOGS: OnceLock<Mutex<Catalogs>> = OnceLock::new();

fn catalogs() -> MutexGuard<'static, Catalogs> {
    CATALOGS.get_or_init(|| Mutex::new(Catalogs::default())).lock().unwrap()
}

fn cached_usage() -> Option<UsageReport> {
    catalogs().usage.clone()
}

fn cached_keys() -> (Vec<KeyStatus>, Vec<ProviderInfo>) {
    let guard = catalogs();
    (guard.keys.clone(), guard.key_providers.clone())
}

fn cached_themes() -> Vec<ThemeInfo> {
    catalogs().themes.clone()
}

fn cached_models() -> (Vec<ModelInfo>, Vec<ModelProvider>) {
    let guard = catalogs();
    (guard.models.clone(), guard.providers.clone())
}

fn cached_prompts() -> BTreeMap<String, Vec<PromptSegment>> {
    catalogs().prompts.clone()
}

static SHARED: OnceLock<Arc<Mutex<ViewState>>> = OnceLock::new();
static CTX: OnceLock<Ctx> = OnceLock::new();
static FOCUS: OnceLock<Arc<Mutex<Focus>>> = OnceLock::new();
static APP_WEAK: OnceLock<slint::Weak<App>> = OnceLock::new();

fn app_handle() -> App {
    APP_WEAK.get().and_then(|weak| weak.upgrade()).expect("app handle alive while its callbacks run")
}

/// Slint 1.19 requires a component reference to reach a global. These macros
/// keep the single-statement call sites readable; multi-statement painters take
/// an explicit `app_handle()` so the borrowed handle outlives the global.
macro_rules! today_state {
    () => { TodayState::get(&app_handle()) };
}

macro_rules! settings_state {
    () => { SettingsState::get(&app_handle()) };
}


/// Paint everything that the cached snapshot already contains, before the
/// first frame. No spinner, skeleton, or blank panel is ever constructed.
pub fn apply_snapshot(app: &App, snapshot: &Snapshot, data_dir: &Path) {
    let _ = APP_WEAK.set(app.as_weak());
    let mut state = SHARED
        .get_or_init(|| Arc::new(Mutex::new(ViewState::from_snapshot(snapshot))))
        .lock()
        .unwrap();
    state.today_key = today_iso();
    if let Some(fresh) = snapshot.get("/api/today").and_then(|value| TodayResponse::decode(value).ok()) {
        state.today = fresh.clone();
        state.tasks.rebase(fresh.groups);
    }
    state.pictures = snapshot
        .get("/api/today/widget-pictures")
        .and_then(|value| value.get("pictures"))
        .and_then(Value::as_array)
        .map(|values| values.iter().filter_map(Value::as_str).filter(|name| safe_picture(name)).map(str::to_string).collect())
        .unwrap_or_default();
    state.settings = snapshot
        .get("/api/settings")
        .and_then(|value| SettingsDraft::from_envelope(value).ok())
        .unwrap_or_else(|| SettingsDraft::new(json!({})));

    {
        let mut cache = catalogs();
        cache.usage = snapshot.get("/api/usage").and_then(|value| UsageReport::decode(value).ok());
        if let Some(value) = snapshot.get("/api/keys") {
            if let Ok((keys, providers)) = decode_keys(value) {
                cache.keys = keys;
                cache.key_providers = providers;
            }
        }
        if let Some(value) = snapshot.get("/api/themes") {
            cache.themes = decode_themes(value).unwrap_or_default();
        }
        if let Some(value) = snapshot.get("/api/models") {
            let (models, providers) = decode_models(value).unwrap_or_default();
            cache.models = models;
            cache.providers = providers;
        }
        if let Some(value) = snapshot.get("/api/settings/prompts") {
            cache.prompts = decode_prompts(value).unwrap_or_default();
        }
    }

    let appearance = state.settings.appearance();
    apply_appearance(app, &appearance);
    today_state!().set_status_text(if snapshot.saved_at.is_empty() {
        "Cached snapshot".into()
    } else {
        format!("Snapshot {}", snapshot.saved_at).into()
    });
    paint_today(&state, data_dir);
    paint_settings(&state);
}

fn apply_appearance(app: &App, appearance: &AppearanceView) {
    app.set_glass(appearance.style != "minimal");
    app.set_dark(!appearance.theme.contains("light"));
    app.set_reduced_motion(appearance.reduced_motion);
}

/// Wire every panel callback once. `main` owns the Tokio runtime and the
/// sidecar on its background thread; a click only enqueues a request here, so
/// the UI thread never blocks and the shell wiring stays a few lines.
pub fn wire(app: &App, requests: RequestHandle, data_dir: PathBuf) {
    let _ = APP_WEAK.set(app.as_weak());
    let ctx = Ctx { requests };
    let shared = SHARED.get_or_init(|| Arc::new(Mutex::new(ViewState::from_snapshot(&Snapshot::default())))).clone();
    let _ = CTX.set(ctx.clone());
    let _ = FOCUS.set(Arc::new(Mutex::new(Focus { seconds: 1500, running: false })));

    let app_owned = app_handle();
    let today = TodayState::get(&app_owned);
    let shared_0 = shared.clone();
    let ctx_0 = ctx.clone();
    today.on_add_task(move || {
        let draft = today_state!().get_draft().to_string();
        if draft.trim().is_empty() {
            return;
        }
        let mut guard = shared_0.lock().unwrap();
        let temp_id = guard.tasks.add(&draft);
        let date = guard.today_key.clone();
        paint_tasks(&guard);
        drop(guard);
        today_state!().set_draft("".into());

        let ctx = ctx_0.clone();
        let shared = shared_0.clone();
        ctx.requests.send(
            "POST",
            "/api/today/tasks",
            json!({"title": draft.trim(), "date": date, "categoryId": null}),
            Box::new(move |result| {
                let ack = result.ok().and_then(|value| serde_json::from_value::<TodayWriteResponse>(value).ok());
                let _ = slint::invoke_from_event_loop(move || {
                    let mut guard = shared.lock().unwrap();
                    match ack {
                        Some(ack) => guard.tasks.confirm_add(&temp_id, ack.task),
                        None => guard.tasks.rollback(&temp_id),
                    }
                    paint_tasks(&guard);
                });
            }),
        );
    });

    let shared2 = shared.clone();
    let ctx2 = ctx.clone();
    today.on_toggle_task(move |id: SharedString| {
        let id = id.to_string();
        let mut guard = shared2.lock().unwrap();
        let Some(done) = guard.tasks.toggle(&id) else { return };
        paint_tasks(&guard);
        drop(guard);

        let ctx = ctx2.clone();
        let shared = shared2.clone();
        let path = format!("/api/today/tasks/{id}");
        ctx.requests.send(
            "PATCH",
            path,
            json!({ "done": done }),
            Box::new(move |result| {
                let ack = result.ok().and_then(|value| serde_json::from_value::<TodayWriteResponse>(value).ok());
                let _ = slint::invoke_from_event_loop(move || {
                    let mut guard = shared.lock().unwrap();
                    match ack {
                        Some(ack) => guard.tasks.confirm_toggle(&ack.task.id),
                        None => guard.tasks.rollback(&id),
                    }
                    paint_tasks(&guard);
                });
            }),
        );
    });

    let shared3 = shared.clone();
    let ctx3 = ctx.clone();
    today.on_delete_task(move |id: SharedString| {
        let id = id.to_string();
        let mut guard = shared3.lock().unwrap();
        if guard.tasks.delete(&id).is_none() {
            return;
        }
        paint_tasks(&guard);
        drop(guard);

        let ctx = ctx3.clone();
        let shared = shared3.clone();
        let path = format!("/api/today/tasks/{id}");
        ctx.requests.send("DELETE", path, Value::Null, Box::new(move |result| {
            let _ = slint::invoke_from_event_loop(move || {
                let mut guard = shared.lock().unwrap();
                match result {
                    Ok(_) => guard.tasks.confirm_delete(&id),
                    Err(_) => guard.tasks.rollback(&id),
                }
                paint_tasks(&guard);
            });
        }));
    });

    let shared4 = shared.clone();
    let ctx4 = ctx.clone();
    let dir4 = data_dir.clone();
    today.on_select_date(move |date: SharedString| select_date(&shared4, &ctx4, &dir4, &date.to_string()));

    let shared5 = shared.clone();
    let ctx5 = ctx.clone();
    let dir5 = data_dir.clone();
    today.on_previous_month(move || {
        let date = shared5.lock().unwrap().today_key.clone();
        select_date(&shared5, &ctx5, &dir5, &first_day_of_adjacent_month(&date, -1));
    });
    let shared6 = shared.clone();
    let ctx6 = ctx.clone();
    let dir6 = data_dir.clone();
    today.on_next_month(move || {
        let date = shared6.lock().unwrap().today_key.clone();
        select_date(&shared6, &ctx6, &dir6, &first_day_of_adjacent_month(&date, 1));
    });
    let shared7 = shared.clone();
    let ctx7 = ctx.clone();
    let dir7 = data_dir.clone();
    today.on_today(move || {
        let date = today_iso();
        select_date(&shared7, &ctx7, &dir7, &date);
    });

    today.on_open_search(move || {
        // The native shell has no command palette yet; say so honestly instead
        // of opening a spinner or an error dialog.
        today_state!().set_status_text("Search is available in the web app".into());
    });
    today.on_open_in_web(move |id: SharedString| {
        today_state!().set_status_text(format!("Open {} in the web app", id).into());
    });
    today.on_set_widget_page(move |page: i32| today_state!().set_widget_page(page));

    let focus = FOCUS.get().unwrap().clone();
    let focused = focus.clone();
    today.on_focus_toggle(move || {
        let mut guard = focused.lock().unwrap();
        guard.running = !guard.running;
        if guard.seconds == 0 && guard.running {
            guard.seconds = 1500;
        }
        today_state!().set_focus_text(format_timer(guard.seconds).into());
    });
    today.on_focus_reset(move || {
        let mut guard = focus.lock().unwrap();
        guard.running = false;
        guard.seconds = 1500;
        today_state!().set_focus_text("25:00".into());
    });

    let dir8 = data_dir.clone();
    let shared_8 = shared.clone();
    today.on_next_picture(move || {
        let mut guard = shared_8.lock().unwrap();
        if guard.pictures.is_empty() {
            today_state!().set_picture_label("No pictures".into());
            return;
        }
        guard.picture_index = (guard.picture_index + 1) % guard.pictures.len();
        let name = guard.pictures[guard.picture_index].clone();
        drop(guard);
        let image = Image::load_from_path(&dir8.join("widgets").join(&name)).ok().unwrap_or_default();
        today_state!().set_picture(image);
        today_state!().set_picture_label(name.into());
    });

    // The timer belongs to the UI thread: leak it for the process lifetime
    // instead of putting a non-Sync Slint object in a static OnceLock.
    let timer: &'static slint::Timer = Box::leak(Box::new(slint::Timer::default()));
    let ticking = FOCUS.get().unwrap().clone();
    timer.start(TimerMode::Repeated, Duration::from_secs(1), move || {
        let mut guard = ticking.lock().unwrap();
        if !guard.running || guard.seconds == 0 {
            return;
        }
        guard.seconds -= 1;
        if guard.seconds == 0 {
            guard.running = false;
        }
        today_state!().set_focus_text(format_timer(guard.seconds).into());
    });

    wire_settings(app, &ctx, &shared);
}

fn select_date(shared: &Arc<Mutex<ViewState>>, ctx: &Ctx, data_dir: &Path, date: &str) {
    {
        let mut guard = shared.lock().unwrap();
        guard.today_key = date.to_string();
        paint_today(&guard, data_dir);
    }
    let ctx = ctx.clone();
    let shared = shared.clone();
    let dir = data_dir.to_path_buf();
    let date = date.to_string();
    ctx.requests.send("GET", format!("/api/today?date={date}"), Value::Null, Box::new(move |result| {
        let fresh = result.ok().and_then(|value| serde_json::from_value::<TodayResponse>(value).ok());
        let _ = slint::invoke_from_event_loop(move || {
            let mut guard = shared.lock().unwrap();
            if let Some(fresh) = fresh {
                guard.today = fresh.clone();
                guard.tasks.rebase(fresh.groups);
                paint_today(&guard, &dir);
            }
        });
    }));
}

fn paint_tasks(state: &ViewState) {
    let rows: Vec<TaskRow> = state
        .tasks
        .groups
        .iter()
        .flat_map(|group| {
            group.tasks.iter().map(move |task| TaskRow {
                id: task.id.clone().into(),
                title: task.title.clone().into(),
                done: task.done,
                meta: task.meta.clone().into(),
                color: group.color.clone().into(),
                group: group.name.clone().into(),
            })
        })
        .collect();
    let app = app_handle();
    let global = TodayState::get(&app);
    global.set_tasks(ModelRc::new(VecModel::from(rows)));
    let total = state.tasks.count_tasks();
    let done = state.tasks.count_done();
    global.set_task_count(format!("{done} of {total}").into());
    global.set_synced(state.today.synced);
}

fn paint_today(state: &ViewState, data_dir: &Path) {
    paint_tasks(state);
    let app = app_handle();
    let global = TodayState::get(&app);
    global.set_greeting("Today".into());
    global.set_date_label(format_long_date(&state.today_key).into());
    global.set_month_label(month_title(&state.today.month).into());
    global.set_task_heading(task_heading(&state.today_key, &today_iso()).into());
    global.set_task_date(format_long_date(&state.today_key).into());

    let cells: Vec<CalendarCell> = build_calendar_cells(&state.today.month, &state.today_key, &today_iso())
        .into_iter()
        .map(|cell| CalendarCell {
            date: cell.date.into(),
            day: cell.day.to_string().into(),
            in_month: cell.in_month,
            is_today: cell.is_today,
            selected: cell.selected,
            marks: cell.marks.join(", ").into(),
        })
        .collect();
    global.set_cells(ModelRc::new(VecModel::from(cells)));

    let agenda: Vec<AgendaRow> = state
        .today
        .coming_up
        .iter()
        .map(|row| AgendaRow {
            date: row.date.clone().into(),
            title: row.title.clone().into(),
            kind: row.kind.clone().into(),
        })
        .collect();
    global.set_agenda(ModelRc::new(VecModel::from(agenda)));

    let usage = cached_usage();
    let (study, more) = widget_tiles(&state.today, usage.as_ref(), &state.pictures);
    global.set_study_tiles(ModelRc::new(VecModel::from(study.into_iter().map(widget_to_slint).collect::<Vec<_>>())));
    global.set_more_tiles(ModelRc::new(VecModel::from(more.into_iter().map(widget_to_slint).collect::<Vec<_>>())));

    if let Some(name) = state.pictures.first() {
        let image = Image::load_from_path(&data_dir.join("widgets").join(name)).ok().unwrap_or_default();
        global.set_picture(image);
        global.set_picture_label(name.clone().into());
    }
}

fn widget_to_slint(tile: lh_core::today::WidgetTile) -> WidgetTile {
    WidgetTile {
        id: tile.id.into(),
        label: tile.label.into(),
        value: tile.value.into(),
        caption: tile.caption.into(),
        kind: tile.kind as i32,
        progress: tile.progress,
    }
}

// ── Settings ────────────────────────────────────────────────────────────────

fn wire_settings(app: &App, ctx: &Ctx, shared: &Arc<Mutex<ViewState>>) {
    let weak = app.as_weak();
    let app = app_handle();
    let global = SettingsState::get(&app);
    global.on_choose_section(move |section: i32| settings_state!().set_section(section));

    let s = shared.clone();
    let c = ctx.clone();
    let w = weak.clone();
    global.on_choose_theme(move |id: SharedString| {
        let id = id.to_string();
        let previous = s.lock().unwrap().settings.clone();
        s.lock().unwrap().settings.set_theme(&id);
        if let Some(app) = w.upgrade() {
            app.set_dark(!id.contains("light"));
        }
        settings_state!().set_theme(id.clone().into());
        // Repaint the radio list now, not only when the PUT is acknowledged.
        paint_settings(&s.lock().unwrap());
        save_appearance(&c, &s, previous);
    });

    let s = shared.clone();
    let c = ctx.clone();
    let w = weak.clone();
    global.on_choose_style(move |style: SharedString| {
        let style = style.to_string();
        let previous = s.lock().unwrap().settings.clone();
        s.lock().unwrap().settings.set_style(&style);
        if let Some(app) = w.upgrade() {
            app.set_glass(style != "minimal");
        }
        settings_state!().set_style(style.into());
        save_appearance(&c, &s, previous);
    });

    let s = shared.clone();
    let c = ctx.clone();
    let w = weak.clone();
    global.on_toggle_reduced(move || {
        let next = !settings_state!().get_reduced_motion();
        let previous = s.lock().unwrap().settings.clone();
        s.lock().unwrap().settings.set_reduced_motion(next);
        if let Some(app) = w.upgrade() {
            app.set_reduced_motion(next);
        }
        settings_state!().set_reduced_motion(next);
        save_appearance(&c, &s, previous);
    });

    let s = shared.clone();
    let c = ctx.clone();
    global.on_choose_model(move |slot: SharedString, id: SharedString| {
        let (slot, id) = (slot.to_string(), id.to_string());
        let provider = id.split_once('/').map(|(provider, _)| provider).unwrap_or("openrouter").to_string();
        let previous = s.lock().unwrap().settings.clone();
        s.lock().unwrap().settings.set_model(&slot, &provider, &id);
        paint_settings(&s.lock().unwrap());
        put_section(&c, &s, "models", previous, None);
    });

    let s = shared.clone();
    let c = ctx.clone();
    global.on_save_key(move || {
        let app = app_handle();
        let global = SettingsState::get(&app);
        let id = global.get_key_id().to_string();
        let value = global.get_key_value().to_string();
        if id.is_empty() || value.is_empty() {
            global.set_status_text("Select a key and enter a value".into());
            return;
        }
        let draft = KeyDraft::new(&id, &value);
        let masked = draft.masked();
        let (previous, _) = cached_keys();
        let info = previous.iter().find(|row| row.id == id).and_then(|row| row.info.clone());
        global.set_key_value("".into());
        global.set_status_text(format!("{id}: {masked}").into());
        // Fold the masked draft into the catalog now and repaint the rows;
        // the UI must not keep showing "Not set" until a restart.
        set_cached_key(KeyStatus {
            id: id.clone(),
            info,
            present: true,
            masked: Some(masked),
            source: "file".into(),
            shadowed_by_env: false,
        });
        paint_settings(&s.lock().unwrap());

        let body = draft.body();
        let ctx = c.clone();
        let shared = s.clone();
        ctx.requests.send("PUT", format!("/api/keys/{id}"), body, Box::new(move |result| {
            let _ = slint::invoke_from_event_loop(move || {
                match result {
                    Ok(ack) => {
                        if let Some(status) = ack.get("status").cloned() {
                            if let Ok(status) = serde_json::from_value::<KeyStatus>(status) {
                                let status = status.sanitized();
                                let text = format!("{}: {}", status.id, status.masked.as_deref().unwrap_or("Not set"));
                                set_cached_key(status);
                                paint_settings(&shared.lock().unwrap());
                                settings_state!().set_status_text(text.into());
                            }
                        }
                    }
                    Err(_) => {
                        restore_cached_keys(previous);
                        paint_settings(&shared.lock().unwrap());
                        settings_state!().set_status_text("Key not saved - old value kept".into());
                    }
                }
            });
        }));
    });

    let s = shared.clone();
    let c = ctx.clone();
    global.on_delete_key(move |id: SharedString| {
        let id = id.to_string();
        if id.is_empty() {
            return;
        }
        let (previous, _) = cached_keys();
        let optimistic: Vec<KeyStatus> = previous
            .iter()
            .cloned()
            .map(|mut row| {
                if row.id == id {
                    row.present = false;
                    row.masked = None;
                    row.source = "none".into();
                }
                row
            })
            .collect();
        catalogs().keys = optimistic;
        paint_settings(&s.lock().unwrap());

        let ctx = c.clone();
        let shared = s.clone();
        ctx.requests.send("DELETE", format!("/api/keys/{id}"), Value::Null, Box::new(move |result| {
            let _ = slint::invoke_from_event_loop(move || {
                match result {
                    Ok(ack) => {
                        if let Some(status) = ack.get("status").cloned() {
                            if let Ok(status) = serde_json::from_value::<KeyStatus>(status) {
                                set_cached_key(status.sanitized());
                                paint_settings(&shared.lock().unwrap());
                                settings_state!().set_status_text("Key removed".into());
                            }
                        }
                    }
                    Err(_) => {
                        restore_cached_keys(previous);
                        paint_settings(&shared.lock().unwrap());
                        settings_state!().set_status_text("Key not removed - old value kept".into());
                    }
                }
            });
        }));
    });

    let s = shared.clone();
    let c = ctx.clone();
    global.on_toggle_prompt(move |path: SharedString, enabled: bool| {
        let path = path.to_string();
        let previous = s.lock().unwrap().settings.clone();
        s.lock().unwrap().settings.set_prompt(&path, enabled);
        paint_settings(&s.lock().unwrap());
        put_section(&c, &s, "agent", previous, None);
    });

    paint_settings(&shared.lock().unwrap());
}

fn save_appearance(ctx: &Ctx, shared: &Arc<Mutex<ViewState>>, previous: SettingsDraft) {
    let body = shared
        .lock()
        .unwrap()
        .settings
        .changed_sections()
        .remove("appearance")
        .unwrap_or_else(|| json!({}));
    put_section(ctx, shared, "appearance", previous, Some(body));
}

fn put_section(ctx: &Ctx, shared: &Arc<Mutex<ViewState>>, section: &'static str, previous: SettingsDraft, body: Option<Value>) {
    let body = body.unwrap_or_else(|| {
        shared
            .lock()
            .unwrap()
            .settings
            .changed_sections()
            .remove(section)
            .unwrap_or_else(|| json!({}))
    });
    let path = format!("/api/settings/{section}");
    let ctx = ctx.clone();
    let shared = shared.clone();
    ctx.requests.send("PUT", path, body, Box::new(move |result| {
        let _ = slint::invoke_from_event_loop(move || {
            let mut guard = shared.lock().unwrap();
            match result {
                Ok(ref ack) => guard.settings.acknowledge(ack),
                Err(_) => guard.settings = previous,
            }
            paint_settings(&guard);
            settings_state!().set_status_text(match &result {
                Ok(_) => "Saved".into(),
                Err(_) => "Not saved - previous value kept".into(),
            });
        });
    }));
}

fn paint_settings(state: &ViewState) {
    let app = app_handle();
    let global = SettingsState::get(&app);
    let appearance = state.settings.appearance();
    global.set_theme(appearance.theme.clone().into());
    global.set_style(appearance.style.into());
    global.set_reduced_motion(appearance.reduced_motion);

    let record = state.settings.record();
    let themes = decode_themes(&json!({"themes": []})).unwrap_or_default();
    let catalog = cached_themes();
    let themes = if catalog.is_empty() { themes } else { catalog };
    global.set_themes(ModelRc::new(VecModel::from(
        themes
            .into_iter()
            .map(|theme| ThemeRow {
                id: theme.id.clone().into(),
                name: theme.name.into(),
                mode: theme.mode.into(),
                selected: theme.id == appearance.theme,
            })
            .collect::<Vec<_>>(),
    )));

    let (models, providers) = {
        let (models, providers) = cached_models();
        (models, providers)
    };
    let selected = record.get("models").cloned().unwrap_or_else(|| json!({}));
    global.set_models(ModelRc::new(VecModel::from(
        models
            .into_iter()
            .map(|model| {
                ModelRow {
                    id: model.id.clone().into(),
                    name: model.name.into(),
                    provider: model.provider.clone().into(),
                    selected: [ "strong", "cheap", "vision" ].iter().any(|slot| {
                        selected.get(*slot).and_then(|entry| entry.get("model")).and_then(|entry| entry.get("id")).and_then(Value::as_str) == Some(model.id.as_str())
                    }),
                }
            })
            .collect::<Vec<_>>(),
    )));
    global.set_providers(ModelRc::new(VecModel::from(
        providers
            .into_iter()
            .map(|provider| ProviderRow {
                id: provider.id.into(),
                label: provider.label.into(),
                present: provider.key_present,
            })
            .collect::<Vec<_>>(),
    )));

    let (keys, _) = cached_keys();
    global.set_keys(ModelRc::new(VecModel::from(
        keys.into_iter()
            .map(|key| KeyRow {
                id: key.id.clone().into(),
                label: key.info.as_ref().map(|info: &KeyInfo| info.label.clone()).unwrap_or_else(|| key.id.clone()).into(),
                masked: key.masked.unwrap_or_default().into(),
                present: key.present,
            })
            .collect::<Vec<_>>(),
    )));

    let prompts = cached_prompts();
    let mut rows: Vec<PromptRow> = Vec::new();
    for (_name, segments) in prompts {
        for segment in segments {
            if rows.iter().any(|row| row.path.as_str() == segment.path) {
                continue;
            }
            rows.push(PromptRow {
                path: segment.path.clone().into(),
                label: if segment.shared { format!("{} (shared)", segment.path) } else { segment.path.clone() }.into(),
                enabled: segment.enabled || state.settings.record().get("agent").and_then(|agent| agent.get("prompts")).and_then(|prompts| prompts.get(&segment.path)).and_then(Value::as_bool) == Some(true),
            });
        }
    }
    global.set_prompts(ModelRc::new(VecModel::from(rows)));
}

/// Replace one row in the key catalog (or append it) from a masked status —
/// never from a plaintext value. `paint_settings` then rebuilds the KeyRows.
fn set_cached_key(status: KeyStatus) {
    let mut guard = catalogs();
    match guard.keys.iter_mut().find(|key| key.id == status.id) {
        Some(row) => *row = status,
        None => guard.keys.push(status),
    }
}

/// Roll back to the rows captured before an optimistic key write.
fn restore_cached_keys(keys: Vec<KeyStatus>) {
    catalogs().keys = keys;
}

fn safe_picture(name: &str) -> bool {
    let allowed_extension = [".png", ".gif", ".jpg", ".jpeg", ".webp"];
    !name.is_empty()
        && !name.contains(['/', '\\'])
        && allowed_extension.iter().any(|extension| name.to_ascii_lowercase().ends_with(extension))
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.')
}

fn format_timer(seconds: u32) -> String {
    format!("{:02}:{:02}", seconds / 60, seconds % 60)
}

fn today_iso() -> String {
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs() as i64;
    let (year, month, day) = lh_core::today::civil_from_days(secs.div_euclid(86_400));
    format!("{year:04}-{month:02}-{day:02}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_status_folds_into_the_catalog_and_rolls_back() {
        let (before, _) = cached_keys();
        let status = KeyStatus {
            id: "OPENROUTER_API_KEY".into(),
            info: None,
            present: true,
            masked: Some("•••••• (12 chars)".into()),
            source: "file".into(),
            shadowed_by_env: false,
        };
        set_cached_key(status.clone());
        let (after, _) = cached_keys();
        let row = after.iter().find(|key| key.id == status.id).expect("folded key row");
        assert!(row.present);
        assert_eq!(row.masked.as_deref(), Some("•••••• (12 chars)"));

        restore_cached_keys(before.clone());
        let (restored, _) = cached_keys();
        assert_eq!(restored, before);
    }
}

