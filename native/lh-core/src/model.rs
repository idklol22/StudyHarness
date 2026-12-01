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
    "/api/settings/prompts",
    "/api/today",
    "/api/today/widget-pictures",
    "/api/usage",
    "/api/keys",
    "/api/themes",
    "/api/models",
    "/api/subjects",
    "/api/workspace",
    "/api/study/library",
    "/api/study/links",
    "/api/study/map",
    "/api/note-attachments",
    // The chat session picker and the subject/idea graph paint from the cache.
    "/api/chats",
    // Note pages are fetched quietly for the selected material when a file
    // opens; no fixture-specific page belongs in the startup cache.
];

/// The dispatcher route that fills each snapshot slot. The cache keys stay
/// stable (the mock sidecar speaks them); CA's real backend has no
/// `/api/health`, `/api/subjects` or `/api/workspace` handler, so the refresh
/// loop and the real-sidecar test translate through this one table.
pub fn snapshot_route(path: &str) -> Option<&'static str> {
    match path {
        "/api/health" => Some("/api/themes"),
        "/api/settings" => Some("/api/settings"),
        "/api/settings/prompts" => Some("/api/settings/prompts"),
        "/api/today/widget-pictures" => Some("/api/today/widget-pictures"),
        "/api/usage" => Some("/api/usage"),
        "/api/keys" => Some("/api/keys"),
        "/api/themes" => Some("/api/themes"),
        "/api/models" => Some("/api/models"),
        "/api/study/library" => Some("/api/study/library"),
        "/api/study/links" => Some("/api/study/links"),
        "/api/study/map" => Some("/api/study/map"),
        "/api/chats" => Some("/api/chats"),
        "/api/note-attachments" => Some("/api/note-attachments"),
        "/api/today" => Some("/api/today"),
        "/api/subjects" => Some("/api/study/library"),
        "/api/workspace" => Some("/api/graph"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The generated dispatcher table is the authority on which routes exist.
    const ROUTES: &str = include_str!("../../../electron/backend/routes.gen.ts");

    #[test]
    fn snapshot_routes_are_real_dispatcher_routes() {
        for path in SNAPSHOT_PATHS {
            let route = snapshot_route(path).expect("every snapshot path is mapped");
            assert!(ROUTES.contains(&format!("pattern: \"{route}\"")), "no dispatcher route for {path} → {route}");
        }
        assert_eq!(snapshot_route("/api/unknown"), None);
    }

    #[test]
    fn page_indices_round_trip() {
        for (i, page) in Page::ALL.iter().enumerate() {
            assert_eq!(page.index(), i);
            assert_eq!(Page::from_index(i), Some(*page));
        }
        assert_eq!(Page::from_index(4), None);
    }
}
