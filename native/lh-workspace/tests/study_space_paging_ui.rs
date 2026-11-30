//! Named port of the pure case at `tests/study-space-paging-ui.test.ts:22`.
//!
//! The other case in that file (line 14) is a `readFileSync` source-text
//! assertion about `components/study-space/study-space.tsx`; it is not a pure
//! rule and has no Rust counterpart, so it is an intentional skip. The paging
//! rule itself is ported at `src/grid.rs` (`row_paging_index`) and is now
//! covered by this named port as well as by `tests/study_space_grid.rs`.

mod common;

use common::{tile, tiles_map};
use lh_workspace::grid::{row_paging_index, GridRow};
use lh_workspace::layout::{apply, empty_study_space, Column, ColumnWidth, StudySpaceAction, StudySpaceState, TabGroup};

fn column(id: &str, tab_id: &str, row_id: &str) -> Column {
    Column::new(
        id,
        ColumnWidth::Full,
        vec![TabGroup {
            id: format!("g-{id}"),
            tab_ids: vec![tab_id.to_owned()],
            active_tab_id: tab_id.to_owned(),
        }],
        Some(row_id),
    )
}

#[test]
fn the_pure_rule_advances_within_the_focused_row_never_the_global_column_list() {
    let mut state = StudySpaceState {
        rows: Some(vec![GridRow::new("row-1"), GridRow::new("row-2")]),
        columns: vec![
            column("col-1", "a", "row-1"),
            column("col-2", "b", "row-1"),
            column("col-3", "c", "row-2"),
            column("col-4", "d", "row-2"),
        ],
        tiles: tiles_map(vec![tile("a"), tile("b"), tile("c"), tile("d")]),
        focused_tile_id: None,
        ..empty_study_space()
    };
    state = apply(&state, StudySpaceAction::Focus { id: "c".to_owned() });
    assert_eq!(row_paging_index(&state, "row-2", 1), 1, "focus in row 2 advances within row 2");
    assert_eq!(row_paging_index(&state, "row-1", -1), 1, "row 1 enters at its right edge from outside");
    assert_eq!(row_paging_index(&state, "row-1", 1), 0, "row 1 enters at its left edge from outside");
}
