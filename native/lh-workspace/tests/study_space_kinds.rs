//! One-for-one ports of the five pure cases in `tests/study-space-kinds.test.ts`.
//!
//! Intentional skips (four cases in that file): the two `tile registry` cases
//! use a React component registry, the `placeholder renderer` case uses
//! `renderToStaticMarkup`, and the `README contract` case uses `readFileSync`.
//! The crate exposes the pure kind contract only, so none has a Rust analogue.
//!
//! `makeTileId`'s `now`/`rand` injection is `make_tile_id(now_ms, rand)` here,
//! with `rand: &mut dyn FnMut() -> f64`.

use lh_workspace::kinds::{
    is_tile_kind, make_tile_id, visible_context_of, TileKind, TileRef, TileState, VisibleContextEntry,
    TILE_KINDS,
};
use serde_json::json as j;

#[test]
fn accepts_the_five_kinds_and_rejects_everything_else() {
    let expected = ["pdf", "slides", "note", "chat", "generated"];
    let actual: Vec<&str> = TILE_KINDS.iter().map(|kind| kind.as_str()).collect();
    assert_eq!(actual, expected);
    for kind in TILE_KINDS {
        assert!(is_tile_kind(kind.as_str()));
    }
    assert!(!is_tile_kind("video"));
    assert!(!is_tile_kind(""));
    assert!(!is_tile_kind("PDF"));
    // JS also passes null and 1 to the string-only predicate; both are simply
    // values outside the closed set, represented here by non-member strings.
    assert!(!is_tile_kind("null"));
    assert!(!is_tile_kind("1"));
}

#[test]
fn matches_tile_timestamp36_6_lowercase_chars() {
    let mut constant = || 0.5;
    let id = make_tile_id(0, &mut constant);
    assert_eq!(id, "tile_0_iiiiii");
    assert!(id.starts_with("tile_"));
    let suffix = id.rsplit('_').next().unwrap();
    assert_eq!(suffix.len(), 6);
    assert!(suffix.chars().all(|ch| ch.is_ascii_digit() || ('a'..='z').contains(&ch)));
    // The timestamp is base36, so digits alone are valid too.
    assert_eq!(make_tile_id(1_700_000_000_000, &mut || 0.0), "tile_loyw3v28_000000");
}

#[test]
fn uses_injected_now_rand_for_an_exact_deterministic_id() {
    // 1_700_000_000_000 in base36 is "loyw3v28"; a constant rand of 0.5
    // selects alphabet index 18 ("i") six times.
    assert_eq!(make_tile_id(1_700_000_000_000, &mut || 0.5), "tile_loyw3v28_iiiiii");
    assert_eq!(make_tile_id(1_700_000_000_000, &mut || 0.0), "tile_loyw3v28_000000");
    // Out-of-range rand values clamp into the alphabet.
    assert_eq!(make_tile_id(35, &mut || 1.0), "tile_z_zzzzzz");
    assert_eq!(make_tile_id(35, &mut || f64::NAN), "tile_z_000000");
}

fn tile(id: &str, kind: TileKind, file_id: Option<&str>, chat_id: Option<&str>, title: &str, state: Option<lh_workspace::TileState>) -> TileRef {
    TileRef {
        id: id.to_owned(),
        kind,
        subject_id: "s1".to_owned(),
        file_id: file_id.map(str::to_owned),
        chat_id: chat_id.map(str::to_owned),
        title: title.to_owned(),
        state,
    }
}

fn entry(kind: TileKind, file_id: Option<&str>, title: &str, page: Option<i64>) -> VisibleContextEntry {
    VisibleContextEntry {
        kind,
        file_id: file_id.map(str::to_owned),
        title: title.to_owned(),
        page,
    }
}

#[test]
fn maps_kind_fileid_title_page_clamps_floors_drops_nonfinite_skips_unknown_and_dedupes() {
    // JS NaN / Infinity cannot be carried by a JSON value; the typed state bag
    // stores a null page for those two tiles, which the same `page()` rule drops.
    let nan_state: TileState = [("page".to_owned(), j!(null))].into_iter().collect();
    let tiles = vec![
        tile("a", TileKind::Pdf, Some("f1"), None, "Paper", Some([("page".to_owned(), j!(3.7))].into_iter().collect())),
        tile("b", TileKind::Slides, Some("f2"), None, "Deck", Some([("page".to_owned(), j!(-2))].into_iter().collect())),
        tile("c", TileKind::Note, None, None, "Notes", Some(nan_state.clone())),
        tile("n", TileKind::Pdf, None, None, "Infinite", Some(nan_state)),
        tile("d", TileKind::Chat, None, Some("c1"), "Chat", None),
        // A null / array / string `state` in JS is not a record either, so it
        // resolves to the same absent state bag here.
        tile("e", TileKind::Generated, Some("f3"), None, "Generated", None),
        tile("f", TileKind::Pdf, None, None, "Array state", None),
        tile("g", TileKind::Pdf, None, None, "String state", None),
        tile("h", TileKind::Pdf, Some(""), None, "No file id", None),
    ];
    let ids: Vec<String> = ["a", "missing", "b", "a", "c", "n", "d", "e", "f", "g", "h"]
        .iter().map(|id| (*id).to_owned()).collect();
    let tiles_before = tiles.clone();
    let ids_before = ids.clone();

    let out = visible_context_of(&tiles, &ids);
    assert_eq!(
        out,
        vec![
            entry(TileKind::Pdf, Some("f1"), "Paper", Some(3)),
            entry(TileKind::Slides, Some("f2"), "Deck", Some(1)),
            entry(TileKind::Note, None, "Notes", None),
            entry(TileKind::Pdf, None, "Infinite", None),
            entry(TileKind::Chat, None, "Chat", None),
            entry(TileKind::Generated, Some("f3"), "Generated", None),
            entry(TileKind::Pdf, None, "Array state", None),
            entry(TileKind::Pdf, None, "String state", None),
            entry(TileKind::Pdf, None, "No file id", None),
        ]
    );
    assert_eq!(tiles, tiles_before, "tiles input untouched");
    assert_eq!(ids, ids_before, "ids input untouched");
    let mut changed = tiles.clone();
    changed[0].title = "Changed".to_owned();
    assert_eq!(visible_context_of(&changed, &ids)[0].title, "Changed");
    assert_eq!(out[0].title, "Paper", "returns fresh entries");
}

#[test]
fn returns_empty_for_empty_ids_and_tolerates_a_missing_state() {
    let empty: [String; 0] = [];
    assert!(visible_context_of(&[], &empty).is_empty());
    let ids = ["x".to_owned()];
    assert!(visible_context_of(&[], &ids).is_empty());
    assert!(visible_context_of(&[tile("x", TileKind::Pdf, None, None, "X", None)], &empty).is_empty());
}
