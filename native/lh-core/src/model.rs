//! Small shared enums and the list of endpoints captured in a snapshot.

/// The four shell pages. All stay instantiated; switching is instant.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Page {
    Today,
    Subjects,
    Workspace,
    Settings,
}

impl Page {
    pub const ALL: [Page; 4] = [Page::Today, Page::Subjects, Page::Workspace, Page::Settings];

    pub fn label(self) -> &'static str {
        match self {
            Page::Today => "Today",
            Page::Subjects => "Subjects",
            Page::Workspace => "Workspace",
            Page::Settings => "Settings",
        }
    }

    pub fn index(self) -> usize {
        match self {
            Page::Today => 0,
            Page::Subjects => 1,
            Page::Workspace => 2,
            Page::Settings => 3,
        }
    }

    pub fn from_index(index: usize) -> Option<Self> {
        Self::ALL.get(index).copied()
    }
}

/// The two looks of the shell (web app: Style = Glass / Minimal).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Look {
    Glass,
    Minimal,
}

/// Light/dark variant of a look.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Mode {
    Light,
    Dark,
}

/// Schema counter for the snapshot file. A different version is ignored.
pub const SNAPSHOT_VERSION: u32 = 1;

/// "The main API responses" captured at startup and refreshed in the
/// background. Values are opaque JSON; a failure keeps the cached value.
pub const SNAPSHOT_PATHS: &[&str] = &[
    "/api/health",
    "/api/settings",
    "/api/today",
    "/api/subjects",
    "/api/workspace",
    "/api/study/library",
    "/api/study/links",
    "/api/note-attachments",
    // The T173 fixture note's virtual pages (`lib/note-text.ts` reads them
    // with `?format=text`). Cached so the reader paints on the first frame.
    "/api/study/pages/mat_md_guide/1?format=text",
    "/api/study/pages/mat_md_guide/2?format=text",
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn page_indices_round_trip() {
        for (i, page) in Page::ALL.iter().enumerate() {
            assert_eq!(page.index(), i);
            assert_eq!(Page::from_index(i), Some(*page));
        }
        assert_eq!(Page::from_index(4), None);
    }
}
