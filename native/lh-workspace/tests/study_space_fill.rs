//! One-for-one port of `tests/study-space-fill.test.ts` (25 cases).
mod common;

use common::{approx_vec, assert_approx, column};
use lh_workspace::fill::{
    absorb_empty_columns, fill_strip_widths, width_from_free_pointer, width_from_left_pointer,
    width_from_pointer, FALLBACK_STRIP_WIDTH,
};
use lh_workspace::layout::{column_tile_ids, Column, ColumnWidth};

fn col(id: &str, tile_ids: &[&str], px_width: Option<f64>, width: ColumnWidth) -> Column {
    let mut result = column(id, tile_ids);
    result.width = width;
    result.px_width = px_width;
    result
}

fn full(id: &str, tile_ids: &[&str], px_width: Option<f64>) -> Column {
    col(id, tile_ids, px_width, ColumnWidth::Full)
}

// ---------------------------------------------------------------- absorbEmptyColumns

#[test]
fn hands_an_emptied_middle_columns_px_width_to_its_left_neighbour() {
    let input = vec![
        full("a", &["1"], Some(600.0)),
        full("b", &[], Some(400.0)),
        full("c", &["2"], Some(400.0)),
    ];
    let result = absorb_empty_columns(&input, &["b".to_owned()]);
    assert_eq!(
        result.iter().map(|c| (c.id.as_str(), c.px_width)).collect::<Vec<_>>(),
        vec![("a", Some(1000.0)), ("c", Some(400.0))]
    );
    // input never mutated
    assert_eq!(input.len(), 3);
    assert_eq!(input[0].px_width, Some(600.0));
    assert_eq!(column_tile_ids(&input[1]).len(), 0);
}

#[test]
fn an_empty_pivot_with_no_left_neighbour_gives_its_width_to_the_right() {
    let result = absorb_empty_columns(
        &[full("a", &[], Some(400.0)), full("b", &["2"], Some(300.0))],
        &[],
    );
    assert_eq!(
        result.iter().map(|c| (c.id.as_str(), c.px_width)).collect::<Vec<_>>(),
        vec![("b", Some(700.0))]
    );
}

#[test]
fn left_wins_ties_multiple_empties_all_transfer() {
    let result = absorb_empty_columns(
        &[
            full("a", &["1"], Some(300.0)),
            full("b", &[], Some(100.0)),
            full("c", &[], Some(200.0)),
            full("d", &["2"], Some(400.0)),
        ],
        &[],
    );
    assert_eq!(
        result.iter().map(|c| (c.id.as_str(), c.px_width)).collect::<Vec<_>>(),
        vec![("a", Some(600.0)), ("d", Some(400.0))]
    );
}

#[test]
fn preset_width_empty_columns_just_vanish_without_inventing_a_px_width() {
    let result = absorb_empty_columns(
        &[full("a", &["1"], None), full("b", &[], None), full("c", &["2"], None)],
        &[],
    );
    assert_eq!(result.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), vec!["a", "c"]);
    assert_eq!(result[0].px_width, None);
}

#[test]
fn zero_surviving_columns_keeps_one_full_width_root_column() {
    let result = absorb_empty_columns(&[full("a", &[], None), full("b", &[], None)], &[]);
    assert_eq!(result.len(), 1);
    assert_eq!(result[0].id, "col-1");
    assert_eq!(result[0].width, ColumnWidth::Full);
    assert!(column_tile_ids(&result[0]).is_empty());
}

#[test]
fn never_mutates_the_input_array_or_its_column_objects() {
    let input = vec![full("a", &["1"], Some(600.0)), full("b", &[], Some(400.0))];
    let snapshot = input.clone();
    let _ = absorb_empty_columns(&input, &[]);
    assert_eq!(input, snapshot);
}

// ---------------------------------------------------------------- fillStripWidths

#[test]
fn one_column_fills_the_whole_strip() {
    assert_eq!(fill_strip_widths(&[full("a", &["1"], None)], 1200.0, 12.0), vec![1200.0]);
    assert_eq!(fill_strip_widths(&[full("a", &["1"], None)], 800.0, 12.0), vec![800.0]);
}

#[test]
fn respects_dragged_px_widths_exactly_instead_of_growing_to_fill_the_strip() {
    let widths = fill_strip_widths(
        &[
            full("a", &["1"], Some(300.0)),
            full("b", &["2"], Some(300.0)),
            full("c", &["3"], Some(300.0)),
        ],
        1200.0,
        12.0,
    );
    assert_eq!(widths, vec![300.0, 300.0, 300.0]);
}

#[test]
fn a_dragged_lone_column_keeps_its_exact_width() {
    assert_eq!(fill_strip_widths(&[full("a", &["1"], Some(500.0))], 1200.0, 12.0), vec![500.0]);
}

#[test]
fn grows_preset_columns_by_their_fractions_when_no_px_width_is_set() {
    let widths = fill_strip_widths(
        &[
            col("a", &["1"], None, ColumnWidth::Third),
            col("b", &["2"], None, ColumnWidth::Twothirds),
        ],
        1200.0,
        12.0,
    );
    assert_approx(widths.iter().sum::<f64>() + 12.0, 1200.0);
    // 1188 split 1:2 -> 396 / 792.
    assert_approx(widths[0], 396.0);
    assert_approx(widths[1], 792.0);
}

#[test]
fn five_half_width_columns_on_a_1200px_strip_keep_their_natural_widths_and_scroll() {
    let mut columns = Vec::new();
    for i in 0..5 {
        let col_id = format!("c{i}");
        let tile_id = format!("t{i}");
        columns.push(col(&col_id, &[tile_id.as_str()], None, ColumnWidth::Half));
    }
    let widths = fill_strip_widths(&columns, 1200.0, 12.0);
    approx_vec(&widths, &[576.0, 576.0, 576.0, 576.0, 576.0]);
    assert!(widths.iter().sum::<f64>() + 12.0 * 4.0 > 1200.0);
}

#[test]
fn grows_two_third_width_columns_to_fill_the_strip() {
    let widths = fill_strip_widths(
        &[
            col("a", &["1"], None, ColumnWidth::Third),
            col("b", &["2"], None, ColumnWidth::Third),
        ],
        1200.0,
        12.0,
    );
    approx_vec(&widths, &[594.0, 594.0]);
    assert_approx(widths.iter().sum::<f64>() + 12.0, 1200.0);
}

#[test]
fn keeps_full_width_naturals_on_a_too_narrow_strip_and_scrolls() {
    let widths = fill_strip_widths(
        &[full("a", &["1"], None), full("b", &["2"], None), full("c", &["3"], None)],
        700.0,
        12.0,
    );
    approx_vec(&widths, &[676.0, 676.0, 676.0]);
    assert!(widths.iter().sum::<f64>() + 12.0 * 2.0 > 700.0);
}

#[test]
fn floors_fraction_derived_naturals_at_240px_before_scrolling() {
    let widths = fill_strip_widths(
        &[
            col("a", &["1"], None, ColumnWidth::Third),
            col("b", &["2"], None, ColumnWidth::Third),
            col("c", &["3"], None, ColumnWidth::Third),
        ],
        700.0,
        12.0,
    );
    approx_vec(&widths, &[240.0, 240.0, 240.0]);
}

#[test]
fn keeps_every_natural_width_on_overflow_including_fraction_derived_columns() {
    let widths = fill_strip_widths(
        &[full("a", &["1"], Some(700.0)), col("b", &["2"], None, ColumnWidth::Third)],
        1000.0,
        12.0,
    );
    assert_approx(widths[0], 700.0);
    assert_approx(widths[1], 988.0 / 3.0);
    assert!(widths.iter().sum::<f64>() + 12.0 > 1000.0);
}

#[test]
fn falls_back_to_fallback_strip_width_for_a_non_finite_strip_width() {
    assert_eq!(
        fill_strip_widths(&[full("a", &["1"], None)], f64::NAN, 12.0),
        vec![FALLBACK_STRIP_WIDTH]
    );
    assert_eq!(
        fill_strip_widths(&[full("a", &["1"], None)], f64::INFINITY, 12.0),
        vec![FALLBACK_STRIP_WIDTH]
    );
}

#[test]
fn returns_an_empty_list_for_zero_columns() {
    assert!(fill_strip_widths(&[], 1200.0, 12.0).is_empty());
}

// ---------------------------------------------------------------- widthFromPointer

#[test]
fn moves_the_divider_by_the_pointer_delta() {
    let (width, neighbour_width) = width_from_pointer(500.0, 100.0, 160.0, 500.0);
    assert_approx(width, 560.0);
    assert_approx(neighbour_width, 440.0);
}

#[test]
fn clamps_both_the_resized_column_and_its_neighbour_to_at_least_240() {
    let (low_width, low_neighbour) = width_from_pointer(500.0, 100.0, -1000.0, 500.0);
    assert_eq!(low_width, 240.0);
    assert_eq!(low_neighbour, 760.0);
    let (high_width, high_neighbour) = width_from_pointer(500.0, 100.0, 1000.0, 500.0);
    assert_eq!(high_width, 760.0);
    assert_eq!(high_neighbour, 240.0);
    assert!(low_neighbour >= 240.0 && high_neighbour >= 240.0);
}

#[test]
fn pointer_divider_tolerates_non_finite_input_without_producing_nan() {
    let (width, neighbour_width) = width_from_pointer(f64::NAN, f64::NAN, f64::NAN, f64::NAN);
    assert!(width.is_finite() && width >= 240.0);
    assert!(neighbour_width.is_finite() && neighbour_width >= 240.0);
}

// ---------------------------------------------------------------- widthFromFreePointer

#[test]
fn follows_the_pointer_with_no_partner_to_trade_with() {
    assert_eq!(width_from_free_pointer(500.0, 100.0, 160.0), 560.0);
    assert_eq!(width_from_free_pointer(500.0, 100.0, 40.0), 440.0);
}

#[test]
fn never_drops_below_the_240px_floor_and_tolerates_non_finite_input() {
    assert_eq!(width_from_free_pointer(500.0, 100.0, -1000.0), 240.0);
    let value = width_from_free_pointer(f64::NAN, f64::NAN, f64::NAN);
    assert!(value.is_finite() && value >= 240.0);
}

// ---------------------------------------------------------------- widthFromLeftPointer

#[test]
fn trades_pixels_with_the_left_neighbour_dragging_right_narrows_this_column() {
    let (width, left) = width_from_left_pointer(500.0, 100.0, 160.0, 500.0);
    assert_approx(width, 440.0);
    assert_approx(left, 560.0);
    let (width, left) = width_from_left_pointer(500.0, 100.0, 40.0, 500.0);
    assert_approx(width, 560.0);
    assert_approx(left, 440.0);
}

#[test]
fn clamps_both_this_column_and_its_left_neighbour_to_at_least_240() {
    let (right_width, right_left) = width_from_left_pointer(500.0, 100.0, 1000.0, 500.0);
    assert_eq!(right_width, 240.0);
    assert_eq!(right_left, 760.0);
    let (left_width, left_left) = width_from_left_pointer(500.0, 100.0, -1000.0, 500.0);
    assert_eq!(left_width, 760.0);
    assert_eq!(left_left, 240.0);
}

#[test]
fn tolerates_non_finite_input_without_producing_nan() {
    let (width, left_neighbour_width) =
        width_from_left_pointer(f64::NAN, f64::NAN, f64::NAN, f64::NAN);
    assert!(width.is_finite() && width >= 240.0);
    assert!(left_neighbour_width.is_finite() && left_neighbour_width >= 240.0);
}
