//! Pure block-editing rules for the native notes editor (T177).
//!
//! The web note tile and the web Markdown reader share `noteSaveDecision`;
//! this module is the Rust mirror of that guard plus the small, testable
//! transformations the editor needs: split a raw-Markdown block at the caret,
//! merge it back into its predecessor, insert a slash-command template and
//! wrap a selection in inline marks. No Slint, IO or async types live here —
//! the host feeds byte offsets in and paints the resulting text.

use serde::{Deserialize, Serialize};

/// One editable block: the exact Markdown bytes between two blank-line
/// separators (fenced code blocks may contain blank lines and stay one block).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlockSource {
    pub text: String,
    /// Byte offset of `text` in the joined document.
    pub start: usize,
    /// Byte offset just after `text` in the joined document.
    pub end: usize,
}

/// Split a document into blocks, preserving every byte of Markdown.
/// Consecutive blank lines are one separator and never become a block.
pub fn split_blocks(markdown: &str) -> Vec<BlockSource> {
    let mut blocks = Vec::new();
    let mut current: Option<(usize, usize)> = None; // (start, end)
    let mut offset = 0usize;
    let mut fence: Option<String> = None;

    for line in markdown.split_inclusive('\n') {
        let trimmed = line.trim_end_matches(['\r', '\n']);
        let is_fence = trimmed.trim_start().starts_with("```") || trimmed.trim_start().starts_with("~~~");
        let in_fence = fence.is_some();
        if is_fence {
            let marker = trimmed.trim_start()[..3].to_string();
            if fence.as_deref() == Some(marker.as_str()) {
                fence = None;
            } else if fence.is_none() {
                fence = Some(marker);
            }
        }
        let blank = !in_fence && trimmed.trim().is_empty();
        if blank {
            if let Some((start, end)) = current.take() {
                blocks.push(BlockSource { text: markdown[start..end].to_string(), start, end });
            }
        } else {
            let start = current.map(|(start, _)| start).unwrap_or(offset);
            // End before the line break: blocks are joined with a canonical
            // separator, so a source line's newline must not be part of them.
            current = Some((start, offset + trimmed.len()));
        }
        offset += line.len();
    }
    if let Some((start, end)) = current.take() {
        blocks.push(BlockSource { text: markdown[start..end].to_string(), start, end });
    }
    blocks
}

/// The canonical separator between blocks in the editor document.
pub const BLOCK_SEPARATOR: &str = "\n\n";

/// Join blocks with one blank line, exactly how `split_blocks` expects.
pub fn join_blocks(blocks: &[BlockSource]) -> String {
    blocks.iter().map(|block| block.text.as_str()).collect::<Vec<_>>().join(BLOCK_SEPARATOR)
}

fn clamp_char_boundary(text: &str, offset: usize) -> usize {
    let mut at = offset.min(text.len());
    while at > 0 && !text.is_char_boundary(at) {
        at -= 1;
    }
    at
}

/// The result of an edit: the new document and where the caret should go.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EditResult {
    pub text: String,
    pub cursor: usize,
}

/// Enter: split `blocks[index]` at the caret byte offset. The caret in the
/// result sits at the start of the new block (offset is relative to the
/// block's own text).
pub fn split_block(blocks: &[BlockSource], index: usize, offset: usize) -> Option<EditResult> {
    let block = blocks.get(index)?;
    let at = clamp_char_boundary(&block.text, offset);
    let mut next = blocks.to_vec();
    let left = block.text[..at].to_string();
    let right = block.text[at..].to_string();
    let prefix = next[..index].iter().map(|b| b.text.len()).sum::<usize>() + BLOCK_SEPARATOR.len() * index;
    next.splice(
        index..index + 1,
        [BlockSource { text: left, start: 0, end: 0 }, BlockSource { text: right, start: 0, end: 0 }],
    );
    Some(EditResult { text: join_blocks(&next), cursor: prefix + at + BLOCK_SEPARATOR.len() })
}

/// Backspace at the start of a block: merge it into its predecessor. The
/// caret lands exactly at the join. A first block is left untouched.
pub fn merge_block(blocks: &[BlockSource], index: usize) -> Option<EditResult> {
    if index == 0 || index >= blocks.len() {
        return None;
    }
    let prefix = blocks[..index - 1].iter().map(|b| b.text.len()).sum::<usize>() + BLOCK_SEPARATOR.len() * (index - 1);
    let mut next = blocks.to_vec();
    let current = next.remove(index);
    let previous = &mut next[index - 1];
    let cursor = previous.text.len() + 1; // just after the soft break
    previous.text.push('\n');
    previous.text.push_str(&current.text);
    Some(EditResult { text: join_blocks(&next), cursor: prefix + cursor })
}

/// The nine slash-menu commands, in menu order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SlashCommand {
    Heading,
    List,
    Task,
    Quote,
    Code,
    Table,
    Divider,
    Image,
}

impl SlashCommand {
    pub const ALL: [SlashCommand; 8] = [
        SlashCommand::Heading,
        SlashCommand::List,
        SlashCommand::Task,
        SlashCommand::Quote,
        SlashCommand::Code,
        SlashCommand::Table,
        SlashCommand::Divider,
        SlashCommand::Image,
    ];

    pub fn label(self) -> &'static str {
        match self {
            SlashCommand::Heading => "Heading",
            SlashCommand::List => "List",
            SlashCommand::Task => "Task",
            SlashCommand::Quote => "Quote",
            SlashCommand::Code => "Code",
            SlashCommand::Table => "Table",
            SlashCommand::Divider => "Divider",
            SlashCommand::Image => "Image",
        }
    }

    /// The raw Markdown a command inserts, and the caret offset inside it.
    pub fn template(self) -> (&'static str, usize) {
        match self {
            SlashCommand::Heading => ("# Heading", 2),
            SlashCommand::List => ("- Item", 2),
            SlashCommand::Task => ("- [ ] Task", 6),
            SlashCommand::Quote => ("> Quote", 2),
            SlashCommand::Code => ("```rust\ncode\n```", 8),
            SlashCommand::Table => ("| A | B |\n| --- | --- |\n| 1 | 2 |", 2),
            SlashCommand::Divider => ("---", 3),
            SlashCommand::Image => ("![alt](image.png)", 2),
        }
    }

    /// Resolve a typed `/name` to a command (prefix match, case-insensitive).
    pub fn from_query(query: &str) -> Option<SlashCommand> {
        let needle = query.trim().trim_start_matches('/').to_ascii_lowercase();
        if needle.is_empty() {
            return None;
        }
        Self::ALL.into_iter().find(|command| command.label().to_ascii_lowercase().starts_with(&needle))
    }
}

/// Replace a block with a slash-command template.
pub fn apply_slash(blocks: &[BlockSource], index: usize, command: SlashCommand) -> Option<EditResult> {
    if index >= blocks.len() {
        return None;
    }
    let prefix = blocks[..index].iter().map(|b| b.text.len()).sum::<usize>() + BLOCK_SEPARATOR.len() * index;
    let (template, caret) = command.template();
    let mut next = blocks.to_vec();
    next[index].text = template.to_string();
    Some(EditResult { text: join_blocks(&next), cursor: prefix + caret })
}

/// Inline marks bound to Ctrl+B / Ctrl+I / Ctrl+K.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InlineMark {
    Bold,
    Italic,
    Link,
}

impl InlineMark {
    pub fn from_key(key: &str) -> Option<Self> {
        match key.to_ascii_lowercase().as_str() {
            "b" => Some(InlineMark::Bold),
            "i" => Some(InlineMark::Italic),
            "k" => Some(InlineMark::Link),
            _ => None,
        }
    }
}

/// A wrapped selection keeps both ends selected so a second shortcut can
/// change the same mark (or the user can overwrite the placeholder text).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WrapResult {
    pub text: String,
    pub start: usize,
    pub end: usize,
}

/// Wrap `text[start..end]` with the shortcut's Markdown. An empty selection
/// wraps the word `text` so the shortcut always produces a visible result.
pub fn wrap_selection(text: &str, start: usize, end: usize, mark: InlineMark) -> WrapResult {
    let start = clamp_char_boundary(text, start);
    let end = clamp_char_boundary(text, end).max(start);
    let selected = if start == end { "text" } else { &text[start..end] };
    let (open, close) = match mark {
        InlineMark::Bold => ("**", "**"),
        InlineMark::Italic => ("*", "*"),
        InlineMark::Link => ("[", "](url)"),
    };
    let mut out = String::with_capacity(text.len() + open.len() + close.len() + selected.len());
    out.push_str(&text[..start]);
    out.push_str(open);
    out.push_str(selected);
    out.push_str(close);
    out.push_str(&text[end..]);
    WrapResult {
        start: start + open.len(),
        end: start + open.len() + selected.len(),
        text: out,
    }
}

// ── The web's note-save safety guard ─────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoadState {
    Loading,
    Ready,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SkipReason {
    /// The initial text has not arrived: an autosave would blank the note.
    Loading,
    /// A blank draft would replace a non-empty file without an explicit clear.
    EmptyOverwrite,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SaveDecision {
    Skip(SkipReason),
    /// Allowed; for a deliberate clear, carries the text to restore.
    Save { undo: Option<String> },
}

fn blank(value: &str) -> bool {
    value.trim().is_empty()
}

/// Mirror of `src/core/study-space/note-save.ts::noteSaveDecision`.
pub fn note_save_decision(load_state: LoadState, saved: &str, next: &str, explicit_clear: bool) -> SaveDecision {
    if load_state != LoadState::Ready {
        return SaveDecision::Skip(SkipReason::Loading);
    }
    if blank(next) && !blank(saved) {
        return if explicit_clear {
            SaveDecision::Save { undo: Some(saved.to_string()) }
        } else {
            SaveDecision::Skip(SkipReason::EmptyOverwrite)
        };
    }
    SaveDecision::Save { undo: None }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn src(texts: &[&str]) -> Vec<BlockSource> {
        split_blocks(&texts.join(BLOCK_SEPARATOR))
    }

    #[test]
    fn blocks_keep_exact_markdown_and_byte_offsets() {
        let md = "# Title\n\nfirst **bold**\nsecond\n\n```rust\n\nfn main() {}\n```\n\n---\n";
        let blocks = split_blocks(md);
        assert_eq!(blocks.len(), 4);
        for block in &blocks {
            assert_eq!(&md[block.start..block.end], block.text);
        }
        assert!(blocks[2].text.contains("\n\nfn main"), "a fenced code block keeps its blank line");
        assert_eq!(join_blocks(&blocks), "# Title\n\nfirst **bold**\nsecond\n\n```rust\n\nfn main() {}\n```\n\n---");
        assert_eq!(split_blocks("\n\n \n\n"), Vec::new(), "blank-only documents have no blocks");
    }

    #[test]
    fn enter_splits_a_block_and_places_the_caret_in_the_new_one() {
        let blocks = src(&["# Title", "alpha beta", "last"]);
        let split = split_block(&blocks, 1, 6).unwrap();
        assert_eq!(split.text, "# Title\n\nalpha \n\nbeta\n\nlast");
        assert_eq!(&split.text[split.cursor..split.cursor + 4], "beta");
        // Enter at the very start yields an empty block before the rest.
        let at_start = split_block(&blocks, 1, 0).unwrap();
        assert_eq!(at_start.text, "# Title\n\n\n\nalpha beta\n\nlast");
        assert_eq!(at_start.cursor, "# Title".len() + 4);
        assert_eq!(split_block(&blocks, 9, 0), None, "a stale index is never edited");
    }

    #[test]
    fn backspace_at_start_merges_with_the_previous_block() {
        let blocks = src(&["one", "two", "three"]);
        let merged = merge_block(&blocks, 1).unwrap();
        assert_eq!(merged.text, "one\ntwo\n\nthree");
        assert_eq!(&merged.text[merged.cursor..], "two\n\nthree");
        assert_eq!(merge_block(&blocks, 0), None, "the first block has no predecessor");
        assert_eq!(merge_block(&blocks, 3), None);
    }

    #[test]
    fn split_then_merge_round_trips_except_for_the_join() {
        let blocks = src(&["alpha beta"]);
        let split = split_block(&blocks, 0, 6).unwrap();
        let merged = merge_block(&split_blocks(&split.text), 1).unwrap();
        assert_eq!(merged.text, "alpha \nbeta");
    }

    #[test]
    fn slash_menu_commands_insert_their_templates() {
        for command in SlashCommand::ALL {
            let blocks = src(&["before", "", "after"]);
            let applied = apply_slash(&blocks, 0, command).unwrap();
            let (template, caret) = command.template();
            assert!(applied.text.starts_with(template), "missing template for {}", command.label());
            assert_eq!(applied.cursor, caret, "the caret lands inside the template");
            assert!(applied.text.ends_with("after"));
        }
    }

    #[test]
    fn slash_query_matches_every_command() {
        assert_eq!(SlashCommand::from_query("/head"), Some(SlashCommand::Heading));
        assert_eq!(SlashCommand::from_query("TASK"), Some(SlashCommand::Task));
        assert_eq!(SlashCommand::from_query("/image"), Some(SlashCommand::Image));
        assert_eq!(SlashCommand::from_query("/nope"), None);
    }

    #[test]
    fn ctrl_shortcuts_wrap_the_selection_and_keep_it_selected() {
        let text = "keep alpha omega tail";
        let bold = wrap_selection(text, 5, 16, InlineMark::Bold);
        assert_eq!(bold.text, "keep **alpha omega** tail");
        assert_eq!(&bold.text[bold.start..bold.end], "alpha omega");
        let italic = wrap_selection(text, 5, 16, InlineMark::Italic);
        assert_eq!(italic.text, "keep *alpha omega* tail");
        let link = wrap_selection(text, 5, 10, InlineMark::Link);
        assert_eq!(link.text, "keep [alpha](url) omega tail");
        assert_eq!(&link.text[link.start..link.end], "alpha");
        assert_eq!(InlineMark::from_key("B"), Some(InlineMark::Bold));
        assert_eq!(InlineMark::from_key("i"), Some(InlineMark::Italic));
        assert_eq!(InlineMark::from_key("k"), Some(InlineMark::Link));
        assert_eq!(InlineMark::from_key("x"), None);
    }

    #[test]
    fn an_empty_selection_wraps_a_placeholder() {
        let wrapped = wrap_selection("abc", 1, 1, InlineMark::Bold);
        assert_eq!(wrapped.text, "a**text**bc");
        assert_eq!(&wrapped.text[wrapped.start..wrapped.end], "text");
    }

    #[test]
    fn wrapping_never_splits_a_utf8_character() {
        let text = "αβγ";
        let wrapped = wrap_selection(text, 1, 2, InlineMark::Italic);
        assert_eq!(wrapped.text, "*α*βγ", "an offset inside a glyph snaps back to its start");
        let middle = wrap_selection(text, 2, 4, InlineMark::Italic);
        assert_eq!(middle.text, "α*β*γ");
    }

    #[test]
    fn save_guard_refuses_a_load_that_has_not_happened() {
        assert_eq!(
            note_save_decision(LoadState::Loading, "old", "new", false),
            SaveDecision::Skip(SkipReason::Loading),
        );
        assert_eq!(
            note_save_decision(LoadState::Loading, "", "new", true),
            SaveDecision::Skip(SkipReason::Loading),
        );
    }

    #[test]
    fn save_guard_never_blanks_a_non_empty_note_by_accident() {
        assert_eq!(
            note_save_decision(LoadState::Ready, "old text", "", false),
            SaveDecision::Skip(SkipReason::EmptyOverwrite),
        );
        assert_eq!(
            note_save_decision(LoadState::Ready, "old text", "  \n ", false),
            SaveDecision::Skip(SkipReason::EmptyOverwrite),
        );
        assert_eq!(
            note_save_decision(LoadState::Ready, "old text", "", true),
            SaveDecision::Save { undo: Some("old text".into()) },
        );
    }

    #[test]
    fn save_guard_allows_ordinary_edits_and_a_fresh_empty_note() {
        assert_eq!(note_save_decision(LoadState::Ready, "old", "new", false), SaveDecision::Save { undo: None });
        assert_eq!(note_save_decision(LoadState::Ready, "", "new", false), SaveDecision::Save { undo: None });
        assert_eq!(note_save_decision(LoadState::Ready, "", "", false), SaveDecision::Save { undo: None });
    }
}
