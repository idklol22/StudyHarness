//! Markdown → a Slint-renderable block model (T173).
//!
//! `pulldown-cmark` produces a stream of events; this crate folds them into a
//! small, owned tree that the Slint reader can turn into elements without any
//! HTML or webview. Inline marks stay on the spans so the host can render each
//! span with its own style instead of flattening a mixed paragraph.
//!
//! Media: an image whose target ends in an audio extension becomes an
//! `Audio` "play row" rather than a broken image. Extensionless note-media
//! tokens (`phone://<sha>`, `/api/phone/file/<sha>`, subject-scoped
//! `/files/<sha>` and `/photos/<sha>`) are recognised like the web's
//! `src/core/study/note-media.ts`; a lookup by sha supplies the media type.
//! Local attachments from `/api/note-attachments` are resolved by file name
//! or URL before rendering.
//!
//! Every block emission goes through `push_block`, so blocks nested in a
//! quote or list item stay inside their container instead of escaping to the
//! top level.

pub mod editor;
pub use editor::*;
// T177: editor rules are re-exported so hosts use one crate path.

use pulldown_cmark::{CodeBlockKind, Event, Options, Parser, Tag, TagEnd};
use serde::{Deserialize, Serialize};

/// One inline style bit-set. Links are carried separately as `href`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SpanStyle {
    pub bold: bool,
    pub italic: bool,
    pub code: bool,
}

impl SpanStyle {
    fn union(&self, other: &SpanStyle) -> SpanStyle {
        SpanStyle {
            bold: self.bold || other.bold,
            italic: self.italic || other.italic,
            code: self.code || other.code,
        }
    }
}

/// A run of inline text with its marks and optional destination.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Span {
    pub text: String,
    pub style: SpanStyle,
    pub href: Option<String>,
}

impl Span {
    pub fn plain(text: impl Into<String>) -> Self {
        Self { text: text.into(), style: SpanStyle::default(), href: None }
    }
}

/// One list item. Children give nesting (the block model is recursive even
/// though Slint renders it as indented rows).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ListItem {
    pub spans: Vec<Span>,
    /// `Some(true)` = checked task, `Some(false)` = open task, `None` = plain.
    pub checked: Option<bool>,
    pub children: Vec<Block>,
}

/// A rendered attachment from `/api/note-attachments` (`name` + `url`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Attachment {
    pub name: String,
    pub url: String,
}

/// The media facts a note-media lookup supplies, mirroring the web's
/// `NoteMediaInfo` (a name and mime are enough to classify a sha token).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MediaInfo {
    pub name: String,
    pub mime: String,
}

/// Classify a Markdown media target. Leading `/`, a data URL or a name with
/// no extension is left alone unless it is a recognised note-media token
/// (the Slint side can still show the alt text).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaKind {
    Image,
    Audio,
    Other,
}

const SHA_LEN: usize = 64;

fn is_sha(value: &str) -> bool {
    value.len() == SHA_LEN && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// The sha of a note-media token, mirroring `resolveNoteMediaUrl`:
/// `phone://<sha>`, `/api/phone/file/<sha>` and the subject-scoped
/// `/files/<sha>` / `/photos/<sha>` routes. Anything else has no token sha.
pub fn note_media_sha(src: &str) -> Option<&str> {
    let raw = src.trim();
    if raw.is_empty() || raw.contains(['?', '#']) {
        return None;
    }
    let sha = if let Some(rest) = raw.strip_prefix("phone://").or_else(|| raw.strip_prefix("PHONE://")) {
        rest
    } else if let Some(rest) = raw.strip_prefix("/api/phone/file/") {
        rest
    } else if let Some(rest) = raw.strip_prefix("/api/study/subjects/") {
        let parts: Vec<_> = rest.split('/').collect();
        // <subjectId>/files/<sha> or <subjectId>/photos/<sha>
        if parts.len() != 3 || (parts[1] != "files" && parts[1] != "photos") {
            return None;
        }
        parts[2]
    } else if let Some(rest) = raw.strip_prefix("/api/study/note-image/") {
        rest
    } else {
        return None;
    };
    is_sha(sha).then_some(sha)
}

fn kind_from_info(info: &MediaInfo) -> MediaKind {
    if info.mime.starts_with("audio/") {
        MediaKind::Audio
    } else if info.mime.starts_with("image/") {
        MediaKind::Image
    } else {
        kind_from_name(&info.name)
    }
}

fn kind_from_name(name: &str) -> MediaKind {
    let name = name.to_ascii_lowercase();
    let Some((_, ext)) = name.rsplit_once('.') else { return MediaKind::Other };
    match ext {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "svg" => MediaKind::Image,
        "mp3" | "m4a" | "aac" | "wav" | "ogg" | "oga" | "opus" | "flac" | "webm" => MediaKind::Audio,
        _ => MediaKind::Other,
    }
}

/// Classify by extension only — the no-lookup form kept for plain Markdown.
pub fn media_kind(src: &str) -> MediaKind {
    media_kind_with(src, &|_| None)
}

/// Classify a media target, using a sha → media lookup for extensionless
/// note-media tokens. `phone://` tokens are legacy voice memos (audio) and
/// Planner `/photos/<sha>` links are images even without a lookup.
pub fn media_kind_with(src: &str, media_of: &dyn Fn(&str) -> Option<MediaInfo>) -> MediaKind {
    if let Some(sha) = note_media_sha(src) {
        if let Some(info) = media_of(sha) {
            return kind_from_info(&info);
        }
        if src.to_ascii_lowercase().starts_with("phone://") || src.contains("/api/phone/file/") {
            return MediaKind::Audio;
        }
        if src.contains("/photos/") {
            return MediaKind::Image;
        }
        return MediaKind::Other;
    }
    kind_from_name(src.split(['?', '#']).next().unwrap_or(src).rsplit(['/', '\\']).next().unwrap_or(src))
}

/// Resolve an attachment reference to the URL returned by the API. Both the
/// stored file name and the URL itself are accepted; unknown sources are kept.
pub fn resolve_attachment(src: &str, attachments: &[Attachment]) -> String {
    for item in attachments {
        if src == item.url || src == item.name || src.ends_with(&format!("/{}", item.name)) {
            return item.url.clone();
        }
    }
    src.to_string()
}

/// A block ready to be mapped to Slint elements.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Block {
    Heading { level: u8, spans: Vec<Span> },
    Paragraph { spans: Vec<Span> },
    List { ordered: bool, items: Vec<ListItem> },
    Quote { spans: Vec<Span> },
    Code { lang: String, text: String },
    Table { headers: Vec<String>, rows: Vec<Vec<String>> },
    Image { src: String, alt: String },
    Audio { src: String, name: String },
    Rule,
}

impl Block {
    /// Flatten a block to plain text — used for tooltips and accessibility.
    pub fn plain_text(&self) -> String {
        let spans_text = |spans: &[Span]| spans.iter().map(|s| s.text.as_str()).collect::<String>();
        match self {
            Block::Heading { spans, .. } | Block::Paragraph { spans } | Block::Quote { spans } => spans_text(spans),
            Block::Code { text, .. } => text.clone(),
            Block::Table { headers, rows } => {
                let mut out = headers.join(" | ");
                for row in rows {
                    out.push('\n');
                    out.push_str(&row.join(" | "));
                }
                out
            }
            Block::Image { alt, .. } | Block::Audio { name: alt, .. } => alt.clone(),
            Block::List { items, .. } => items.iter().map(|i| spans_text(&i.spans)).collect::<Vec<_>>().join("\n"),
            Block::Rule => String::new(),
        }
    }
}

/// Parse Markdown with no attachment lookup.
pub fn parse(markdown: &str) -> Vec<Block> {
    parse_with(markdown, &[])
}

/// Parse Markdown, resolving media targets against local attachments.
pub fn parse_with(markdown: &str, attachments: &[Attachment]) -> Vec<Block> {
    parse_with_media(markdown, attachments, &|_| None)
}

/// Parse Markdown, resolving attachments and classifying extensionless note
/// media through `media_of` (sha → name/mime from the library).
pub fn parse_with_media(
    markdown: &str,
    attachments: &[Attachment],
    media_of: &dyn Fn(&str) -> Option<MediaInfo>,
) -> Vec<Block> {
    // Explicit options: no smart punctuation (it rewrites `--`, `...` and
    // quotes), and modern rather than old footnote semantics.
    let options = Options::ENABLE_TABLES
        | Options::ENABLE_TASKLISTS
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_FOOTNOTES;
    let parser = Parser::new_ext(markdown, options);
    let mut out = Vec::new();
    let mut stack: Vec<Frame> = Vec::new();
    let mut marks: Vec<SpanStyle> = Vec::new();
    let mut links: Vec<String> = Vec::new();

    for event in parser {
        match event {
            Event::Start(tag) => match tag {
                Tag::Paragraph => stack.push(Frame::Spans { spans: Vec::new(), kind: SpansKind::Paragraph }),
                Tag::Heading { level, .. } => stack.push(Frame::Spans {
                    spans: Vec::new(),
                    kind: SpansKind::Heading(level as u8),
                }),
                Tag::BlockQuote(_) => stack.push(Frame::Quote { blocks: Vec::new() }),
                Tag::CodeBlock(kind) => {
                    let lang = match kind {
                        CodeBlockKind::Fenced(lang) => lang.to_string(),
                        CodeBlockKind::Indented => String::new(),
                    };
                    stack.push(Frame::Code { lang, text: String::new() });
                }
                Tag::List(start) => stack.push(Frame::List { ordered: start.is_some(), items: Vec::new() }),
                Tag::Item => stack.push(Frame::Item { item: ListItem { spans: Vec::new(), checked: None, children: Vec::new() } }),
                Tag::Table(_) => stack.push(Frame::Table { headers: Vec::new(), rows: Vec::new(), in_head: false }),
                Tag::TableHead => {
                    if let Some(Frame::Table { in_head, .. }) = stack.last_mut() {
                        *in_head = true;
                    }
                }
                Tag::TableRow => stack.push(Frame::TableRow { cells: Vec::new() }),
                Tag::TableCell => stack.push(Frame::Spans { spans: Vec::new(), kind: SpansKind::Cell }),
                Tag::Strong => marks.push(SpanStyle { bold: true, ..SpanStyle::default() }),
                Tag::Emphasis => marks.push(SpanStyle { italic: true, ..SpanStyle::default() }),
                Tag::Link { dest_url, .. } => links.push(dest_url.to_string()),
                Tag::Image { dest_url, .. } => stack.push(Frame::Alt { src: dest_url.to_string(), alt: String::new() }),
                Tag::Strikethrough | Tag::Superscript | Tag::Subscript => {}
                // Ignored containers (definition lists, footnotes, HTML and
                // metadata blocks) push no frame; their text lands in the
                // enclosing span frame and their End is ignored below. This
                // is deliberately tolerant — no `unreachable!`.
                Tag::FootnoteDefinition(_) | Tag::HtmlBlock | Tag::MetadataBlock(_) | Tag::DefinitionList
                | Tag::DefinitionListTitle | Tag::DefinitionListDefinition => {}
            },
            Event::End(end) => {
                if matches!(end, TagEnd::Image) {
                    let (src, alt) = pop_alt(&mut stack);
                    let resolved = resolve_attachment(&src, attachments);
                    // The Markdown alt text is the label (the web uses it),
                    // never the URL stem.
                    let alt = if alt.trim().is_empty() { src.clone() } else { alt };
                    let block = match media_kind_with(&resolved, media_of) {
                        MediaKind::Audio => Block::Audio { src: resolved, name: alt },
                        _ => Block::Image { src: resolved, alt },
                    };
                    push_block(&mut out, &mut stack, block);
                    continue;
                }
                if matches!(end, TagEnd::Strong | TagEnd::Emphasis) {
                    marks.pop();
                    continue;
                }
                if matches!(end, TagEnd::Link) {
                    links.pop();
                    continue;
                }
                match end {
                    TagEnd::Paragraph | TagEnd::Heading(_) | TagEnd::TableCell => {
                        if let Some(Frame::Spans { spans, kind }) = stack.pop() {
                            match kind {
                                // An image-only line still emits an empty
                                // paragraph; the media block is enough.
                                SpansKind::Paragraph if spans.is_empty() => {}
                                SpansKind::Paragraph => push_block(&mut out, &mut stack, Block::Paragraph { spans }),
                                SpansKind::Heading(level) => push_block(&mut out, &mut stack, Block::Heading { level, spans }),
                                SpansKind::Cell => push_cell(&mut stack, spans_to_text(&spans)),
                            }
                        }
                    }
                    TagEnd::BlockQuote(_) => {
                        if let Some(Frame::Quote { blocks }) = stack.pop() {
                            push_block(&mut out, &mut stack, Block::Quote { spans: quote_spans(blocks) });
                        }
                    }
                    TagEnd::CodeBlock => {
                        if let Some(Frame::Code { lang, text }) = stack.pop() {
                            push_block(&mut out, &mut stack, Block::Code { lang, text });
                        }
                    }
                    TagEnd::Item => {
                        if let Some(Frame::Item { item }) = stack.pop() {
                            attach_item(&mut stack, item);
                        }
                    }
                    TagEnd::List(_) => {
                        if let Some(Frame::List { ordered, items }) = stack.pop() {
                            push_block(&mut out, &mut stack, Block::List { ordered, items });
                        }
                    }
                    TagEnd::TableRow => {
                        if let Some(Frame::TableRow { cells }) = stack.pop() {
                            for frame in stack.iter_mut().rev() {
                                if let Frame::Table { headers, rows, in_head } = frame {
                                    if *in_head {
                                        *headers = cells;
                                    } else {
                                        // Ragged rows stay separate: never
                                        // append a short row to its neighbour.
                                        rows.push(cells);
                                    }
                                    break;
                                }
                            }
                        }
                    }
                    TagEnd::TableHead => {
                        if let Some(Frame::Table { in_head, .. }) = stack.last_mut() {
                            *in_head = false;
                        }
                    }
                    TagEnd::Table => {
                        if let Some(Frame::Table { headers, rows, .. }) = stack.pop() {
                            push_block(&mut out, &mut stack, Block::Table { headers, rows });
                        }
                    }
                    // Definition lists and other ignored containers have no
                    // frame; their End is harmless.
                    _ => {}
                }
            }
            Event::TaskListMarker(checked) => {
                if let Some(Frame::Item { item }) = stack.last_mut() {
                    item.checked = Some(checked);
                }
            }
            Event::Text(text) => push_text(&mut stack, &text, &marks, links.last()),
            Event::Code(text) => {
                let style = SpanStyle { code: true, ..SpanStyle::default() };
                let style = marks.iter().fold(style, |acc, m| acc.union(m));
                push_styled(&mut stack, &text, &style, links.last());
            }
            Event::InlineMath(text) | Event::DisplayMath(text) => {
                push_styled(&mut stack, &text, &SpanStyle { code: true, ..SpanStyle::default() }, links.last());
            }
            Event::SoftBreak | Event::HardBreak => push_text(&mut stack, " ", &marks, links.last()),
            Event::Rule => push_block(&mut out, &mut stack, Block::Rule),
            Event::Html(_) | Event::InlineHtml(_) | Event::FootnoteReference(_) => {}
        }
    }
    out
}

enum SpansKind {
    Paragraph,
    Heading(u8),
    Cell,
}

enum Frame {
    Spans { spans: Vec<Span>, kind: SpansKind },
    Quote { blocks: Vec<Block> },
    Code { lang: String, text: String },
    List { ordered: bool, items: Vec<ListItem> },
    Item { item: ListItem },
    Table { headers: Vec<String>, rows: Vec<Vec<String>>, in_head: bool },
    TableRow { cells: Vec<String> },
    Alt { src: String, alt: String },
}

fn spans_to_text(spans: &[Span]) -> String {
    spans.iter().map(|span| span.text.as_str()).collect()
}

fn current_style(marks: &[SpanStyle]) -> SpanStyle {
    marks.iter().fold(SpanStyle::default(), |acc, mark| acc.union(mark))
}

fn push_text(stack: &mut [Frame], text: &str, marks: &[SpanStyle], href: Option<&String>) {
    push_styled(stack, text, &current_style(marks), href);
}

fn push_styled(stack: &mut [Frame], text: &str, style: &SpanStyle, href: Option<&String>) {
    if text.is_empty() {
        return;
    }
    let href = href.cloned();
    for frame in stack.iter_mut().rev() {
        match frame {
            Frame::Alt { alt, .. } => {
                alt.push_str(text);
                return;
            }
            Frame::Code { text: out, .. } => {
                out.push_str(text);
                return;
            }
            Frame::Spans { spans, .. } | Frame::Item { item: ListItem { spans, .. } } => {
                if let Some(last) = spans.last_mut() {
                    if &last.style == style && last.href == href {
                        last.text.push_str(text);
                        return;
                    }
                }
                spans.push(Span { text: text.to_string(), style: style.clone(), href });
                return;
            }
            _ => {}
        }
    }
}

fn pop_alt(stack: &mut Vec<Frame>) -> (String, String) {
    match stack.pop() {
        Some(Frame::Alt { src, alt }) => (src, alt),
        Some(other) => {
            stack.push(other);
            (String::new(), String::new())
        }
        None => (String::new(), String::new()),
    }
}

/// Append a block to the innermost block container (quote or list item).
/// A tight list item's single paragraph becomes the item's own spans, so
/// `plain_text()` and task rows stay one line tall.
fn push_block(out: &mut Vec<Block>, stack: &mut [Frame], block: Block) {
    for frame in stack.iter_mut().rev() {
        match frame {
            Frame::Quote { blocks } => {
                blocks.push(block);
                return;
            }
            Frame::Item { item } => {
                let tight = item.spans.is_empty() && item.children.is_empty() && matches!(block, Block::Paragraph { .. });
                if tight {
                    if let Block::Paragraph { spans } = block {
                        item.spans = spans;
                    }
                    return;
                }
                item.children.push(block);
                return;
            }
            _ => {}
        }
    }
    out.push(block);
}

fn attach_item(stack: &mut Vec<Frame>, item: ListItem) {
    for frame in stack.iter_mut().rev() {
        if let Frame::List { items, .. } = frame {
            items.push(item);
            return;
        }
    }
    // A stray item (ignored container) is still preserved as a list.
    stack.push(Frame::List { ordered: false, items: vec![item] });
}

fn push_cell(stack: &mut [Frame], text: String) {
    for frame in stack.iter_mut().rev() {
        match frame {
            Frame::TableRow { cells } => {
                cells.push(text);
                return;
            }
            // A TableHead contains cells directly, with no TableRow around
            // them (pulldown-cmark 0.13).
            Frame::Table { headers, in_head: true, .. } => {
                headers.push(text);
                return;
            }
            _ => {}
        }
    }
}

/// Quotes are rendered as one styled paragraph; inline marks are preserved.
fn quote_spans(blocks: Vec<Block>) -> Vec<Span> {
    blocks
        .into_iter()
        .flat_map(|block| match block {
            Block::Paragraph { spans } | Block::Heading { spans, .. } | Block::Quote { spans } => spans,
            Block::List { items, .. } => items.into_iter().flat_map(|item| item.spans).collect(),
            other => vec![Span::plain(other.plain_text())],
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn heading(md: &str) -> (u8, Vec<Span>) {
        match &parse(md)[0] {
            Block::Heading { level, spans } => (*level, spans.clone()),
            other => panic!("expected heading, got {other:?}"),
        }
    }

    #[test]
    fn headings_of_every_level() {
        for level in 1..=6 {
            let md = format!("{} Title\n", "#".repeat(level));
            let (got, spans) = &heading(&md);
            assert_eq!(*got, level as u8);
            assert_eq!(spans, &vec![Span::plain("Title")]);
        }
    }

    #[test]
    fn paragraphs_carry_inline_marks_and_links() {
        let blocks = parse("A **bold** and *italic* and `code` with [a link](https://example.com).\n");
        let Block::Paragraph { spans } = &blocks[0] else { panic!("expected paragraph: {blocks:?}") };
        let found = |text: &str| spans.iter().find(|s| s.text == text).cloned().unwrap();
        assert!(found("bold").style.bold);
        assert!(found("italic").style.italic);
        assert!(found("code").style.code);
        let link = found("a link");
        assert_eq!(link.href.as_deref(), Some("https://example.com"));
        assert!(!link.style.bold, "marks outside strong must not leak into the link");
    }

    #[test]
    fn nested_marks_compose() {
        let blocks = parse("**bold _and italic_** done\n");
        let Block::Paragraph { spans } = &blocks[0] else { panic!("expected paragraph") };
        let span = spans.iter().find(|s| s.text == "and italic").unwrap();
        assert!(span.style.bold && span.style.italic);
    }

    #[test]
    fn ordered_unordered_and_task_lists() {
        let blocks = parse("- one\n- two\n\n1. first\n2. second\n\n- [x] done\n- [ ] open\n");
        let lists: Vec<_> = blocks.iter().filter_map(|b| match b {
            Block::List { ordered, items } => Some((*ordered, items)),
            _ => None,
        }).collect();
        assert_eq!(lists.len(), 3);
        assert!(!lists[0].0);
        assert_eq!(lists[0].1.len(), 2);
        assert!(lists[1].0);
        assert_eq!(spans_to_text(&lists[1].1[1].spans), "second");
        assert_eq!(lists[2].1[0].checked, Some(true));
        assert_eq!(lists[2].1[1].checked, Some(false));
    }

    #[test]
    fn nested_lists_keep_children() {
        let blocks = parse("- parent\n  - child\n    - grandchild\n- next\n");
        let Block::List { items, .. } = &blocks[0] else { panic!("expected list") };
        assert_eq!(items.len(), 2);
        assert_eq!(spans_to_text(&items[0].spans), "parent");
        let Block::List { items: children, .. } = &items[0].children[0] else { panic!("expected nested list") };
        assert_eq!(spans_to_text(&children[0].spans), "child");
        let Block::List { items: grandchildren, .. } = &children[0].children[0] else { panic!("expected third level") };
        assert_eq!(spans_to_text(&grandchildren[0].spans), "grandchild");
    }

    #[test]
    fn quote_code_rule_and_table() {
        let blocks = parse("> quoted **text**\n>\n> - nested\n\n```rust\nfn main() {}\n```\n\n---\n\n| A | B |\n|---|---|\n| 1 | 2 |\n");
        assert!(matches!(&blocks[0], Block::Quote { spans } if spans_to_text(spans).contains("quoted text")));
        assert!(matches!(&blocks[0], Block::Quote { spans } if spans_to_text(spans).contains("nested")), "a nested list stays inside the quote: {blocks:?}");
        assert!(matches!(&blocks[1], Block::Code { lang, text } if lang == "rust" && text == "fn main() {}\n"));
        assert_eq!(blocks[2], Block::Rule);
        let Block::Table { headers, rows } = &blocks[3] else { panic!("expected table: {blocks:?}") };
        assert_eq!(headers, &["A", "B"]);
        assert_eq!(rows, &[vec!["1", "2"]]);
    }

    #[test]
    fn containers_keep_nested_blocks_and_never_panic() {
        let blocks = parse("> quote\n>\n> | A |\n> | - |\n> | 1 |\n>\n> ![pic](p.png)\n");
        assert_eq!(blocks.len(), 1, "the quote owns all nested blocks: {blocks:?}");
        let Block::Quote { spans } = &blocks[0] else { panic!("expected quote") };
        let text = spans_to_text(spans);
        assert!(text.contains("quote") && text.contains("pic"), "nested table and image stayed in the quote: {text}");

        // Definition lists are ignored containers; an unbalanced End must not
        // panic and stray text remains in the enclosing paragraph.
        let blocks = parse("first\n\nterm\n: definition\n");
        assert!(!blocks.is_empty());
    }

    #[test]
    fn ragged_table_rows_are_separate() {
        let blocks = parse("| A | B | C |\n| --- | --- | --- |\n| 1 | 2 |\n| 3 |\n| 4 | 5 | 6 |\n");
        let Block::Table { headers, rows } = &blocks[0] else { panic!("expected table: {blocks:?}") };
        assert_eq!(headers, &["A", "B", "C"]);
        // pulldown-cmark pads short rows to the header width; what matters is
        // that each source row stays its own row instead of being appended to
        // its predecessor.
        assert_eq!(rows.len(), 3, "three source rows, not one merged row: {rows:?}");
        assert_eq!(&rows[0][..2], &["1", "2"]);
        assert_eq!(rows[1][0], "3");
        assert_eq!(&rows[2][..], &["4", "5", "6"]);
    }

    #[test]
    fn detects_images_audio_and_local_attachments() {
        let attachments = vec![Attachment { name: "diagram.png".into(), url: "/api/study/note-image/abc".into() }];
        let blocks = parse_with(
            "![diagram](diagram.png)\n\n![lecture](recording.mp3)\n\n![alt](https://example.com/p.png)\n",
            &attachments,
        );
        assert!(matches!(&blocks[0], Block::Image { src, alt } if src == "/api/study/note-image/abc" && alt == "diagram"));
        assert!(matches!(&blocks[1], Block::Audio { src, name } if src.ends_with("recording.mp3") && name == "lecture"), "the label is the alt text, not the URL stem");
        assert!(matches!(&blocks[2], Block::Image { src, .. } if src == "https://example.com/p.png"));
    }

    #[test]
    fn media_kind_ignores_query_and_case() {
        assert_eq!(media_kind("CLIP.M4A?t=10"), MediaKind::Audio);
        assert_eq!(media_kind("photo.JPEG#frag"), MediaKind::Image);
        assert_eq!(media_kind("notes.md"), MediaKind::Other);
    }

    #[test]
    fn note_media_tokens_use_the_alt_label_and_library_type() {
        let sha = "a".repeat(64);
        let media = |id: &str| (id == sha).then(|| MediaInfo { name: String::new(), mime: "audio/mp4".into() });
        let md = format!("![Voice memo](phone://{sha})\n\n![Slide](/api/study/subjects/s1/files/{sha})\n\n![Photo](/api/study/subjects/s1/photos/{})\n", "b".repeat(64));
        let blocks = parse_with_media(&md, &[], &media);
        // Both sha tokens resolve to the audio material: type comes from the
        // library, never from an extension or the URL stem.
        assert!(matches!(&blocks[0], Block::Audio { name, .. } if name == "Voice memo"));
        assert!(matches!(&blocks[1], Block::Audio { name, .. } if name == "Slide"));
        assert!(matches!(&blocks[2], Block::Image { alt, .. } if alt == "Photo"), "photos are images without a lookup: {blocks:?}");
        assert_eq!(note_media_sha(&format!("phone://{sha}")), Some(sha.as_str()));
        assert_eq!(note_media_sha(&format!("/api/study/subjects/s1/files/{sha}")), Some(sha.as_str()));
        assert!(note_media_sha("/api/study/note-image/abc123").is_none(), "attachment urls are not sha tokens");
    }

    #[test]
    fn text_is_byte_for_byte_faithful() {
        let source = "It's a test -- really... \"quoted\" and 'single'.\n\nUse `a -- b` and [x](https://e.com/a--b).\n";
        let blocks = parse(source);
        let rebuilt = blocks.iter().map(Block::plain_text).collect::<Vec<_>>().join("\n");
        assert!(rebuilt.contains("It's a test -- really... \"quoted\" and 'single'."), "smart punctuation changed the source: {rebuilt}");
        assert!(rebuilt.contains("a -- b"));
        assert!(!rebuilt.contains('\u{2014}') && !rebuilt.contains('\u{2026}'));
    }

    #[test]
    fn plain_text_is_available_for_tooltips() {
        let blocks = parse("# Title\n\n- [x] done\n");
        assert_eq!(blocks[0].plain_text(), "Title");
        assert_eq!(blocks[1].plain_text(), "done");
    }
}
