//! Pure fill/prune maths for the study-space strip, ported from `fill.ts`.
//!
//! Empty columns never occupy screen space: they are pruned and their exact
//! pixel width is handed to a surviving neighbour. Once any column has an
//! exact `pxWidth`, exact widths are authoritative and no column is grown to
//! fill the strip.

use crate::layout::{column_fraction, column_tile_ids, Column, ColumnWidth, COLUMN_MIN_WIDTH};

/// Used when a strip width is missing or non-finite (same value as the shell).
pub const FALLBACK_STRIP_WIDTH: f64 = 1200.0;

fn root_column() -> Column {
    Column::new("col-1", ColumnWidth::Full, vec![], None)
}

#[allow(dead_code)]
fn column_with(id: &str, tab_ids: &[String]) -> Column {
    let groups = if tab_ids.is_empty() {
        vec![]
    } else {
        vec![crate::layout::TabGroup {
            id: format!("g-{id}"),
            tab_ids: tab_ids.to_vec(),
            active_tab_id: tab_ids[0].clone(),
        }]
    };
    Column::new(id, ColumnWidth::Full, groups, None)
}

/// Remove ids in `removed_ids`, then drop every column left with zero tile ids.
/// An emptied column with an exact `pxWidth` hands that width to its nearest
/// surviving neighbour (left if one exists, otherwise right; left wins ties).
/// Never returns zero columns. Input is never mutated.
pub fn absorb_empty_columns(columns: &[Column], removed_ids: &[String]) -> Vec<Column> {
    let survivors: Vec<(usize, &Column)> = columns
        .iter()
        .enumerate()
        .filter(|(_, column)| !removed_ids.contains(&column.id) && !column_tile_ids(column).is_empty())
        .collect();
    if survivors.is_empty() {
        return vec![root_column()];
    }

    let mut result: Vec<Column> = survivors
        .iter()
        .map(|(_, column)| Column {
            groups: column
                .groups
                .iter()
                .map(|group| crate::layout::TabGroup {
                    tab_ids: group.tab_ids.clone(),
                    ..group.clone()
                })
                .collect(),
            ..(*column).clone()
        })
        .collect();
    let result_index: std::collections::BTreeMap<usize, usize> = survivors
        .iter()
        .enumerate()
        .map(|(at, (index, _))| (*index, at))
        .collect();

    for (index, column) in columns.iter().enumerate() {
        let gone = removed_ids.contains(&column.id) || column_tile_ids(column).is_empty();
        if !gone {
            continue;
        }
        let Some(px_width) = column.px_width else { continue };
        let mut target: Option<usize> = None;
        for j in (0..index).rev() {
            if let Some(at) = result_index.get(&j) {
                target = Some(*at);
                break;
            }
        }
        if target.is_none() {
            for j in (index + 1)..columns.len() {
                if let Some(at) = result_index.get(&j) {
                    target = Some(*at);
                    break;
                }
            }
        }
        let Some(target) = target else { continue };
        let neighbour = &result[target];
        let base = neighbour.px_width.unwrap_or(COLUMN_MIN_WIDTH);
        result[target].px_width = Some(COLUMN_MIN_WIDTH.max(base + px_width));
    }
    result
}

/// Water-fill `total` across weights, respecting the 240px floor.
fn distribute(total: f64, weights: &[f64]) -> Vec<f64> {
    let mut result = vec![0.0; weights.len()];
    let mut remaining = total;
    let mut active: Vec<(f64, usize)> = weights
        .iter()
        .enumerate()
        .map(|(index, weight)| (if *weight > 0.0 { *weight } else { 1e-6 }, index))
        .collect();
    while !active.is_empty() {
        let sum: f64 = active.iter().map(|(weight, _)| weight).sum();
        let share = remaining / sum;
        let too_small: Vec<usize> = active
            .iter()
            .filter(|(weight, _)| weight * share < COLUMN_MIN_WIDTH)
            .map(|(_, index)| *index)
            .collect();
        if too_small.is_empty() {
            for (weight, index) in &active {
                result[*index] = weight * share;
            }
            break;
        }
        for index in &too_small {
            result[*index] = COLUMN_MIN_WIDTH;
            remaining -= COLUMN_MIN_WIDTH;
        }
        active.retain(|(_, index)| !too_small.contains(index));
    }
    result
}

/// One pixel width per column, in order. Exact widths win; preset fractions are
/// computed against the visible strip minus the gaps. Under-filled naturals are
/// grown proportionally, overflowing ones keep their natural width and scroll.
pub fn fill_strip_widths(columns: &[Column], strip_width: f64, gap: f64) -> Vec<f64> {
    let n = columns.len();
    if n == 0 {
        return vec![];
    }
    let spacing = if gap.is_finite() { gap } else { 12.0 };
    let width = if strip_width.is_finite() {
        strip_width
    } else {
        FALLBACK_STRIP_WIDTH
    };
    let exact: Vec<Option<f64>> = columns
        .iter()
        .map(|column| column.px_width.map(|px| COLUMN_MIN_WIDTH.max(px)))
        .collect();
    let has_exact = exact.iter().any(Option::is_some);
    // A single column fills the visible strip only while it has no dragged width.
    if n == 1 {
        return vec![exact[0].unwrap_or_else(|| COLUMN_MIN_WIDTH.max(width))];
    }

    let available = width - spacing * ((n - 1) as f64);
    let fractions: Vec<f64> = columns
        .iter()
        .map(|column| {
            let fraction = column_fraction(&column.width);
            if fraction.is_finite() && fraction > 0.0 { fraction } else { 1.0 }
        })
        .collect();
    let natural: Vec<f64> = (0..n)
        .map(|index| {
            COLUMN_MIN_WIDTH.max(exact[index].unwrap_or(available * fractions[index]))
        })
        .collect();
    if has_exact {
        return natural;
    }

    let total: f64 = natural.iter().sum();
    if total <= available + 1e-9 {
        return distribute(available, &fractions);
    }
    natural
}

/// Free-edge drag: a column with no neighbour on that side follows the pointer,
/// floored at 240px.
pub fn width_from_free_pointer(start_width: f64, start_x: f64, client_x: f64) -> f64 {
    let from = if start_width.is_finite() { start_width } else { COLUMN_MIN_WIDTH };
    let origin = if start_x.is_finite() { start_x } else { 0.0 };
    let pointer = if client_x.is_finite() { client_x } else { origin };
    COLUMN_MIN_WIDTH.max(from + (pointer - origin))
}

/// Divider drag: the two adjacent columns trade pixels, neither below 240px.
pub fn width_from_pointer(
    start_width: f64,
    start_x: f64,
    client_x: f64,
    neighbour_width: f64,
) -> (f64, f64) {
    let from = if start_width.is_finite() { start_width } else { COLUMN_MIN_WIDTH };
    let neighbour_start = if neighbour_width.is_finite() { neighbour_width } else { COLUMN_MIN_WIDTH };
    let origin = if start_x.is_finite() { start_x } else { 0.0 };
    let pointer = if client_x.is_finite() { client_x } else { origin };
    let total = from + neighbour_start;
    let ceiling = COLUMN_MIN_WIDTH.max(total - COLUMN_MIN_WIDTH);
    let width = COLUMN_MIN_WIDTH.max(ceiling.min(from + (pointer - origin)));
    (width, COLUMN_MIN_WIDTH.max(total - width))
}

/// Left-edge divider drag: this column and its LEFT neighbour trade pixels.
pub fn width_from_left_pointer(
    start_width: f64,
    start_x: f64,
    client_x: f64,
    left_neighbour_width: f64,
) -> (f64, f64) {
    let (neighbour, neighbour_width) =
        width_from_pointer(left_neighbour_width, start_x, client_x, start_width);
    (neighbour_width, neighbour)
}

#[cfg(test)]
mod smoke {
    use super::*;

    #[test]
    fn single_column_fills_strip_and_floor_is_respected() {
        let columns = vec![Column::new("col-1", ColumnWidth::Half, vec![], None)];
        assert_eq!(fill_strip_widths(&columns, 800.0, 12.0), vec![800.0]);
        assert_eq!(width_from_pointer(300.0, 0.0, -500.0, 300.0), (240.0, 360.0));
    }
}
