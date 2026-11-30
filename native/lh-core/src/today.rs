//! Pure Today view models, mirroring `components/today/*` and
//! `src/core/today/model.ts`. No UI, no IO: the Slint panel and the mock
//! sidecar both build from these types, and every optimistic action is a
//! reducer transition so rollback can be tested without a window.

use crate::settings::UsageReport;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodayTaskView {
    pub id: String,
    pub title: String,
    pub done: bool,
    #[serde(default)]
    pub time: Option<String>,
    #[serde(default)]
    pub meta: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodayGroup {
    #[serde(default)]
    pub category_id: Option<String>,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub color: String,
    pub tasks: Vec<TodayTaskView>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodayMonth {
    pub year: i32,
    pub month: u32,
    #[serde(default)]
    pub marks: BTreeMap<String, Vec<String>>,
    #[serde(default)]
    pub counts: BTreeMap<String, u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodayComingUp {
    pub date: String,
    pub title: String,
    pub kind: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodayExam {
    pub title: String,
    pub date: String,
    pub days: i32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodayContinue {
    pub file_id: String,
    pub name: String,
    pub page: u32,
    pub pages: u32,
    #[serde(default)]
    pub subject_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeastRead {
    pub subject: String,
    pub read: u32,
    pub total: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodayWidgets {
    #[serde(default)]
    pub readiness: Option<i32>,
    #[serde(default)]
    pub cards_due: Option<u32>,
    #[serde(default)]
    pub next_exam: Option<TodayExam>,
    /// Rust keyword; the wire key is `continue`.
    #[serde(rename = "continue", default)]
    pub continue_reading: Option<TodayContinue>,
    #[serde(default)]
    pub least_read: Option<LeastRead>,
    #[serde(default)]
    pub review_href: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodayResponse {
    pub date: String,
    #[serde(default)]
    pub synced: bool,
    #[serde(default)]
    pub groups: Vec<TodayGroup>,
    pub month: TodayMonth,
    #[serde(default)]
    pub coming_up: Vec<TodayComingUp>,
    pub widgets: TodayWidgets,
}

impl TodayResponse {
    /// A real empty day: no spinner, no placeholder data (DECISIONS.md).
    pub fn empty(date: &str) -> Self {
        let (year, month, _) = parse_date(date).unwrap_or((1970, 1, 1));
        Self {
            date: date.to_string(),
            synced: false,
            groups: Vec::new(),
            month: TodayMonth { year, month, marks: BTreeMap::new(), counts: BTreeMap::new() },
            coming_up: Vec::new(),
            widgets: TodayWidgets {
                readiness: None,
                cards_due: None,
                next_exam: None,
                continue_reading: None,
                least_read: None,
                review_href: None,
            },
        }
    }

    pub fn decode(value: &Value) -> Result<Self, serde_json::Error> {
        serde_json::from_value(value.clone())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodayWriteResponse {
    pub task: TodayTaskView,
    pub synced: bool,
}

// ── Pure task reducer ───────────────────────────────────────────────────────

/// One optimistic mutation still in flight. Keeping the previous view (rather
/// than an index) means rollback survives concurrent adds and quiet refetches.
#[derive(Debug, Clone, PartialEq)]
pub enum PendingTask {
    Add { temp_id: String, task: TodayTaskView },
    Toggle { id: String, prior: bool },
    Delete { task: TodayTaskView, category_id: Option<String> },
}

#[derive(Debug, Clone)]
pub struct TaskState {
    pub groups: Vec<TodayGroup>,
    pub pending: Vec<PendingTask>,
    next_temp: u64,
}

impl TaskState {
    pub fn new(groups: Vec<TodayGroup>) -> Self {
        Self { groups, pending: Vec::new(), next_temp: 0 }
    }

    /// Insert a task optimistically and return its temporary id. The server
    /// acknowledgement replaces the id in place; a failure calls `rollback`.
    pub fn add(&mut self, title: &str) -> String {
        let title = title.trim().to_string();
        self.next_temp += 1;
        let temp_id = format!("temp_{}_{}", self.next_temp, self.groups.len());
        let task = TodayTaskView { id: temp_id.clone(), title, done: false, time: None, meta: String::new() };
        self.pending.push(PendingTask::Add { temp_id: temp_id.clone(), task: task.clone() });
        self.groups = insert_task(self.groups.clone(), &task, None);
        temp_id
    }

    /// The acknowledged server row takes over from the temporary one.
    pub fn confirm_add(&mut self, temp_id: &str, server: TodayTaskView) {
        self.groups = replace_task(self.groups.clone(), temp_id, &server);
        self.pending.retain(|op| !matches!(op, PendingTask::Add { temp_id: id, .. } if id == temp_id));
    }

    /// Flip a task by id and remember the previous value for rollback.
    pub fn toggle(&mut self, id: &str) -> Option<bool> {
        let prior = find_task(&self.groups, id)?.done;
        let next = !prior;
        self.groups = patch_done(self.groups.clone(), id, next);
        self.pending.push(PendingTask::Toggle { id: id.to_string(), prior });
        Some(next)
    }

    pub fn confirm_toggle(&mut self, id: &str) {
        self.pending.retain(|op| !matches!(op, PendingTask::Toggle { id: pending, .. } if pending == id));
    }

    /// Remove a task optimistically, keeping enough of its row to restore it.
    pub fn delete(&mut self, id: &str) -> Option<TodayTaskView> {
        let task = find_task(&self.groups, id)?.clone();
        let category_id = find_category(&self.groups, id);
        self.groups = remove_task(self.groups.clone(), id);
        self.pending.push(PendingTask::Delete { task: task.clone(), category_id });
        Some(task)
    }

    pub fn confirm_delete(&mut self, id: &str) {
        self.pending.retain(|op| !matches!(op, PendingTask::Delete { task, .. } if task.id == id));
    }

    /// Undo the matching in-flight mutation, by temporary or server id.
    pub fn rollback(&mut self, id: &str) {
        let operations: Vec<PendingTask> = self
            .pending
            .iter()
            .filter(|op| match op {
                PendingTask::Add { temp_id, .. } => temp_id == id,
                PendingTask::Toggle { id: pending, .. } => pending == id,
                PendingTask::Delete { task, .. } => task.id == id,
            })
            .cloned()
            .collect();
        for op in operations {
            match &op {
                PendingTask::Add { task, .. } => self.groups = remove_task(self.groups.clone(), &task.id),
                PendingTask::Toggle { id, prior } => self.groups = patch_done(self.groups.clone(), id, *prior),
                PendingTask::Delete { task, category_id } => {
                    self.groups = insert_task(self.groups.clone(), task, category_id.clone());
                }
            }
            self.pending.retain(|pending| pending != &op);
        }
    }

    /// A quiet refresh never drops an optimistic write: fold every pending
    /// mutation onto the fresh server groups before painting them.
    pub fn rebase(&mut self, fresh: Vec<TodayGroup>) {
        let mut next = fresh;
        for op in &self.pending {
            next = match op {
                PendingTask::Add { task, .. } => insert_task(next, task, None),
                PendingTask::Toggle { id, .. } => {
                    // The pending toggle is a flip; re-apply the task's current
                    // view, which already holds the optimistic value.
                    match find_task(&self.groups, id) {
                        Some(task) => replace_task(next, id, task),
                        None => next,
                    }
                }
                PendingTask::Delete { task, .. } => remove_task(next, &task.id),
            };
        }
        self.groups = next;
    }

    pub fn count_tasks(&self) -> usize {
        self.groups.iter().map(|group| group.tasks.len()).sum()
    }

    pub fn count_done(&self) -> usize {
        self.groups.iter().flat_map(|group| &group.tasks).filter(|task| task.done).count()
    }
}

pub fn find_task<'a>(groups: &'a [TodayGroup], id: &str) -> Option<&'a TodayTaskView> {
    groups.iter().flat_map(|group| &group.tasks).find(|task| task.id == id)
}

fn find_category(groups: &[TodayGroup], id: &str) -> Option<String> {
    groups.iter().find(|group| group.tasks.iter().any(|task| task.id == id)).and_then(|group| group.category_id.clone())
}

/// Insert into the matching category, or the first uncategorised group, or a
/// new "Tasks" group when nothing else exists.
pub fn insert_task(mut groups: Vec<TodayGroup>, task: &TodayTaskView, category_id: Option<String>) -> Vec<TodayGroup> {
    let index = groups
        .iter()
        .position(|group| group.category_id == category_id)
        .or_else(|| groups.iter().position(|group| group.category_id.is_none()));
    match index {
        Some(index) => {
            groups[index].tasks.push(task.clone());
            groups
        }
        None => {
            groups.push(TodayGroup {
                category_id,
                name: "Tasks".to_string(),
                color: String::new(),
                tasks: vec![task.clone()],
            });
            groups
        }
    }
}

pub fn replace_task(mut groups: Vec<TodayGroup>, id: &str, task: &TodayTaskView) -> Vec<TodayGroup> {
    for group in &mut groups {
        if let Some(row) = group.tasks.iter_mut().find(|row| row.id == id) {
            *row = task.clone();
            return groups;
        }
    }
    insert_task(groups, task, None)
}

pub fn patch_done(mut groups: Vec<TodayGroup>, id: &str, done: bool) -> Vec<TodayGroup> {
    for group in &mut groups {
        if let Some(row) = group.tasks.iter_mut().find(|row| row.id == id) {
            row.done = done;
            break;
        }
    }
    groups
}

pub fn remove_task(mut groups: Vec<TodayGroup>, id: &str) -> Vec<TodayGroup> {
    for group in &mut groups {
        group.tasks.retain(|task| task.id != id);
    }
    groups.retain(|group| !group.tasks.is_empty());
    groups
}

pub fn visible_groups(groups: &[TodayGroup]) -> Vec<&TodayGroup> {
    groups.iter().filter(|group| !group.tasks.is_empty()).collect()
}

// ── Calendar (Monday-first, 6×7 cells) ──────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CalendarCell {
    pub date: String,
    pub day: u32,
    pub in_month: bool,
    pub is_today: bool,
    pub selected: bool,
    pub marks: Vec<String>,
}

/// Days since 1970-01-01 (Howard Hinnant's civil-date algorithm), so the
/// native app needs no `chrono` dependency for a 42-cell month grid.
pub fn days_from_civil(year: i32, month: u32, day: u32) -> i64 {
    let year = year - i32::from(month <= 2);
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let yoe = year - era * 400;
    let m = month as i32;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + day as i32 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    i64::from(era * 146_097 + doe - 719_468)
}

pub fn civil_from_days(days: i64) -> (i32, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = mp + if mp < 10 { 3 } else { -9 };
    ((year + i64::from(month <= 2)) as i32, month as u32, day as u32)
}

pub fn parse_date(value: &str) -> Option<(i32, u32, u32)> {
    let mut parts = value.split('-');
    let year = parts.next()?.parse().ok()?;
    let month = parts.next()?.parse().ok()?;
    let day = parts.next()?.parse().ok()?;
    if parts.next().is_some() || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    Some((year, month, day))
}

pub fn format_date(year: i32, month: u32, day: u32) -> String {
    format!("{year:04}-{month:02}-{day:02}")
}

pub fn weekday(days: i64) -> u32 {
    (days + 4).rem_euclid(7) as u32 // 0 = Sunday
}

pub fn build_calendar_cells(month: &TodayMonth, selected: &str, today: &str) -> Vec<CalendarCell> {
    let first = days_from_civil(month.year, month.month, 1);
    let monday_offset = (weekday(first) + 6) % 7;
    let start = first - i64::from(monday_offset);
    (0..42)
        .map(|index| {
            let (year, mon, day) = civil_from_days(start + index);
            let date = format_date(year, mon, day);
            CalendarCell {
                marks: month.marks.get(&date).cloned().unwrap_or_default(),
                is_today: date == today,
                selected: date == selected,
                date,
                day,
                in_month: mon == month.month && year == month.year,
            }
        })
        .collect()
}

pub fn first_day_of_adjacent_month(selected: &str, delta: i32) -> String {
    let Some((year, month, _)) = parse_date(selected) else { return selected.to_string() };
    let shifted = year * 12 + month as i32 - 1 + delta;
    format_date(shifted.div_euclid(12), shifted.rem_euclid(12) as u32 + 1, 1)
}

const MONTHS: [&str; 12] = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
];
const WEEKDAYS: [&str; 7] = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

pub fn month_title(month: &TodayMonth) -> String {
    let name = MONTHS.get(month.month.saturating_sub(1) as usize).copied().unwrap_or("");
    format!("{name} {}", month.year)
}

pub fn format_long_date(date: &str) -> String {
    let Some((year, month, day)) = parse_date(date) else { return date.to_string() };
    let name = MONTHS.get(month.saturating_sub(1) as usize).copied().unwrap_or("");
    format!("{day} {name} {year}")
}

pub fn task_heading(date: &str, today: &str) -> String {
    let Some((year, month, day)) = parse_date(date) else { return String::new() };
    let name = Some(WEEKDAYS[weekday(days_from_civil(year, month, day)) as usize]);
    let weekday_name = name.unwrap_or("").to_uppercase();
    if date == today {
        format!("TODAY, {weekday_name}")
    } else {
        weekday_name
    }
}

// ── Widget rail ─────────────────────────────────────────────────────────────

/// The fourteen built-ins from `src/core/today/widget-layout.ts`, in order.
pub const WIDGET_IDS: &[&str] = &[
    "readiness", "flashcards", "nextExam", "map", "continue",
    "leastRead", "date", "focus", "pond", "swirl", "clouds", "dino", "notes", "rain",
];

/// Tiles that need a canvas/game/router the native shell deliberately does not
/// embed. They still render as a tidy "Open in web" tile, never an error.
pub const WEB_ONLY_IDS: &[&str] = &["map", "pond", "swirl", "clouds", "dino", "notes", "rain"];

#[derive(Debug, Clone, PartialEq)]
pub struct WidgetTile {
    pub id: String,
    pub label: String,
    pub value: String,
    pub caption: String,
    /// 0 = data tile, 1 = "Open in web", 2 = picture.
    pub kind: u32,
    pub progress: i32,
}

fn web_tile(id: &str, label: &str) -> WidgetTile {
    WidgetTile {
        id: id.to_string(),
        label: label.to_string(),
        value: "—".to_string(),
        caption: "Open in web".to_string(),
        kind: 1,
        progress: 0,
    }
}

/// Build the two pages from the same data the web rail reads. A missing value
/// renders a dash, never an invented number.
pub fn widget_tiles(today: &TodayResponse, usage: Option<&UsageReport>, pictures: &[String]) -> (Vec<WidgetTile>, Vec<WidgetTile>) {
    let widgets = &today.widgets;
    let study = vec![
        WidgetTile {
            id: "readiness".into(),
            label: "Readiness".into(),
            value: widgets.readiness.map(|n| format!("{n}%")).unwrap_or_else(|| "—".into()),
            caption: "study average".into(),
            kind: 0,
            progress: widgets.readiness.unwrap_or(0),
        },
        WidgetTile {
            id: "flashcards".into(),
            label: "Flashcards".into(),
            value: widgets.cards_due.map(|n| n.to_string()).unwrap_or_else(|| "—".into()),
            caption: "due".into(),
            kind: 0,
            progress: 0,
        },
        WidgetTile {
            id: "nextExam".into(),
            label: "Next exam".into(),
            value: widgets.next_exam.as_ref().map(|exam| format!("{}d", exam.days)).unwrap_or_else(|| "—".into()),
            caption: widgets.next_exam.as_ref().map(|exam| exam.title.clone()).unwrap_or_default(),
            kind: 0,
            progress: 0,
        },
        web_tile("map", "Map"),
        WidgetTile {
            id: "continue".into(),
            label: "Continue".into(),
            value: widgets.continue_reading.as_ref().map(|row| row.name.clone()).unwrap_or_else(|| "—".into()),
            caption: widgets.continue_reading.as_ref().map(|row| format!("p. {} of {}", row.page, row.pages)).unwrap_or_default(),
            kind: 0,
            progress: 0,
        },
    ];

    let usage_value = usage.map(|report| format_tokens(report.total.input + report.total.output)).unwrap_or_else(|| "—".into());
    let mut more = vec![
        WidgetTile {
            id: "leastRead".into(),
            label: "Least read".into(),
            value: widgets.least_read.as_ref().map(|row| row.subject.clone()).unwrap_or_else(|| "—".into()),
            caption: widgets.least_read.as_ref().map(|row| format!("{} / {}", row.read, row.total)).unwrap_or_default(),
            kind: 0,
            progress: 0,
        },
        WidgetTile {
            id: "date".into(),
            label: "Date".into(),
            value: today.date.get(8..10).unwrap_or("—").to_string(),
            caption: month_title(&today.month),
            kind: 0,
            progress: 0,
        },
        WidgetTile {
            id: "focus".into(),
            label: "Focus".into(),
            value: "25:00".into(),
            caption: "timer".into(),
            kind: 0,
            progress: 0,
        },
        WidgetTile {
            id: "usage".into(),
            label: "Usage".into(),
            value: usage_value,
            caption: usage.map(|report| format!("{} calls / {}d", report.total.calls, report.days)).unwrap_or_default(),
            kind: 0,
            progress: 0,
        },
    ];
    for id in ["pond", "swirl", "clouds", "dino", "notes", "rain"] {
        more.push(web_tile(id, match id {
            "pond" => "Water clock",
            "swirl" => "Swirl",
            "clouds" => "Clouds",
            "dino" => "Dino",
            "notes" => "Notes",
            _ => "Rain",
        }));
    }
    for name in pictures {
        more.push(WidgetTile {
            id: format!("pic:{name}"),
            label: name.clone(),
            value: String::new(),
            caption: "Picture".into(),
            kind: 2,
            progress: 0,
        });
    }
    (study, more)
}

fn format_tokens(tokens: u64) -> String {
    if tokens >= 1000 {
        format!("{:.1}k", tokens as f64 / 1000.0)
    } else {
        tokens.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixtures;

    fn task(id: &str, done: bool) -> TodayTaskView {
        TodayTaskView { id: id.into(), title: format!("Task {id}"), done, time: None, meta: String::new() }
    }

    #[test]
    fn decodes_today_fixture() {
        let today = TodayResponse::decode(&serde_json::from_str(fixtures::TODAY).unwrap()).unwrap();
        assert_eq!(today.date, "2026-11-30");
        assert_eq!(today.groups.len(), 2);
        assert_eq!(today.groups[1].tasks[0].meta, "13 (1)");
        assert_eq!(today.widgets.cards_due, Some(14));
        assert_eq!(today.widgets.continue_reading.unwrap().subject_id, "subj_math");
    }

    #[test]
    fn calendar_is_monday_first_with_42_cells_and_marks() {
        let today = TodayResponse::decode(&serde_json::from_str(fixtures::TODAY).unwrap()).unwrap();
        let cells = build_calendar_cells(&today.month, &today.date, &today.date);
        assert_eq!(cells.len(), 42);
        assert_eq!(cells[0].day, 26, "November 2026 starts on a Sunday");
        assert!(cells.iter().any(|cell| cell.is_today && cell.selected));
        assert_eq!(cells.iter().find(|cell| cell.date == "2026-11-04").unwrap().marks, vec!["exam"]);
        assert_eq!(first_day_of_adjacent_month("2026-11-30", 1), "2026-12-01");
        assert_eq!(task_heading("2026-11-30", "2026-11-30"), "TODAY, MONDAY");
    }

    #[test]
    fn task_reducer_add_confirm_and_rollback() {
        let mut state = TaskState::new(vec![]);
        let temp = state.add("  Write spec  ");
        assert_eq!(state.count_tasks(), 1);
        assert_eq!(state.groups[0].tasks[0].title, "Write spec");
        assert_eq!(state.pending.len(), 1);

        state.confirm_add(&temp, task("task_9", false));
        assert_eq!(state.groups[0].tasks[0].id, "task_9");
        assert!(state.pending.is_empty());

        let temp2 = state.add("Gone");
        assert_eq!(state.count_tasks(), 2);
        state.rollback(&temp2);
        assert_eq!(state.count_tasks(), 1);
        assert!(find_task(&state.groups, "task_9").is_some());
    }

    #[test]
    fn task_reducer_toggle_confirm_and_rollback() {
        let mut state = TaskState::new(vec![TodayGroup {
            category_id: None,
            name: "Personal".into(),
            color: String::new(),
            tasks: vec![task("a", false)],
        }]);
        assert_eq!(state.toggle("a"), Some(true));
        assert_eq!(state.count_done(), 1);
        state.confirm_toggle("a");
        assert!(state.pending.is_empty());

        assert_eq!(state.toggle("a"), Some(false));
        state.rollback("a");
        assert_eq!(state.count_done(), 1, "rollback restores the confirmed value");
    }

    #[test]
    fn task_reducer_delete_rollback_preserves_concurrent_add() {
        let mut state = TaskState::new(vec![TodayGroup {
            category_id: Some("cat".into()),
            name: "Study".into(),
            color: String::new(),
            tasks: vec![task("a", false), task("b", false)],
        }]);
        let removed = state.delete("a").unwrap();
        assert_eq!(removed.id, "a");
        assert!(find_task(&state.groups, "a").is_none());
        let added = state.add("New");
        state.rollback("a");
        assert!(find_task(&state.groups, "a").is_some());
        assert!(find_task(&state.groups, &added).is_some(), "concurrent add survives rollback");
        assert_eq!(state.groups.iter().find(|group| group.category_id.as_deref() == Some("cat")).unwrap().tasks.len(), 2);

        state.confirm_delete("a");
        assert!(state.pending.iter().all(|op| !matches!(op, PendingTask::Delete { .. })));
    }

    #[test]
    fn rebase_keeps_pending_operations_over_fresh_data() {
        let mut state = TaskState::new(vec![TodayGroup {
            category_id: None,
            name: "Personal".into(),
            color: String::new(),
            tasks: vec![task("a", false)],
        }]);
        let temp = state.add("Optimistic");
        state.toggle("a");
        let fresh = vec![TodayGroup {
            category_id: None,
            name: "Personal".into(),
            color: String::new(),
            tasks: vec![task("a", false), task("server", false)],
        }];
        state.rebase(fresh);
        assert!(find_task(&state.groups, &temp).is_some());
        assert!(find_task(&state.groups, "a").unwrap().done, "optimistic toggle survives refresh");
        assert!(find_task(&state.groups, "server").is_some());
    }

    #[test]
    fn widget_rail_marks_unsupported_as_web_tiles() {
        let today = TodayResponse::decode(&serde_json::from_str(fixtures::TODAY).unwrap()).unwrap();
        let usage = UsageReport::decode(&serde_json::from_str(fixtures::USAGE).unwrap()).unwrap();
        let pictures = vec!["aurora.gif".to_string()];
        let (study, more) = widget_tiles(&today, Some(&usage), &pictures);
        assert_eq!(study.len(), 5);
        assert_eq!(study.iter().find(|tile| tile.id == "map").unwrap().caption, "Open in web");
        assert_eq!(study.iter().find(|tile| tile.id == "readiness").unwrap().value, "72%");
        let focus = more.iter().find(|tile| tile.id == "focus").unwrap();
        assert_eq!(focus.value, "25:00");
        assert_eq!(more.iter().find(|tile| tile.id == "usage").unwrap().value, "215.2k");
        assert!(more.iter().any(|tile| tile.kind == 2 && tile.label == "aurora.gif"));
        assert!(WEB_ONLY_IDS.contains(&"rain"));
    }
}
