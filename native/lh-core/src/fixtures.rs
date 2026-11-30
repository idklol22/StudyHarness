//! Representative JSON for every endpoint T172 uses.
//!
//! The mock sidecar returns these bytes verbatim for read endpoints, and the
//! decoding tests parse the very same constants, so a fixture can never drift
//! away from the types the app relies on. No credential plaintext lives here:
//! the keys fixture carries only masked status rows.

/// `GET /api/today?date=…` — the full Today screen payload.
pub const TODAY: &str = r##"{
  "status": "4 tasks due today",
  "date": "2026-11-30",
  "synced": true,
  "groups": [
    {
      "categoryId": null,
      "name": "Personal",
      "color": "#8f8f8f",
      "tasks": [
        {"id": "task_1", "title": "Water the plants", "done": false, "time": null, "meta": ""},
        {"id": "task_2", "title": "Call Mum", "done": true, "time": "18:30", "meta": "18:30"}
      ]
    },
    {
      "categoryId": "cat_study",
      "name": "Study",
      "color": "#46a758",
      "tasks": [
        {"id": "task_3", "title": "Read chapter 13", "done": false, "time": null, "meta": "13 (1)"},
        {"id": "task_4", "title": "Review flashcards", "done": false, "time": null, "meta": ""}
      ]
    }
  ],
  "month": {
    "year": 2026,
    "month": 11,
    "marks": {
      "2026-11-04": ["exam"],
      "2026-11-17": ["deadline"],
      "2026-11-30": ["task", "task"]
    },
    "counts": {"2026-11-30": 2, "2026-11-04": 1}
  },
  "comingUp": [
    {"date": "2026-12-01", "title": "Submit essay", "kind": "deadline"},
    {"date": "2026-12-04", "title": "Calculus final", "kind": "exam"},
    {"date": "2026-12-08", "title": "Group meeting", "kind": "task"}
  ],
  "widgets": {
    "readiness": 72,
    "cardsDue": 14,
    "nextExam": {"title": "Calculus final", "date": "2026-12-04", "days": 4},
    "continue": {"fileId": "file_math_13", "name": "Chapter 13 — Integrals", "page": 8, "pages": 68, "subjectId": "subj_math"},
    "leastRead": {"subject": "History", "read": 3, "total": 12},
    "reviewHref": "/study/review"
  }
}"##;

/// `POST /api/today/tasks` acknowledgement (the sidecar builds one from the body).
pub const TASK_WRITE: &str = r##"{
  "task": {"id": "task_new", "title": "A new task", "done": false, "time": null, "meta": ""},
  "synced": true
}"##;

/// `GET /api/today/widget-pictures`.
pub const WIDGET_PICTURES: &str = r##"{"status":"2 pictures","pictures":["aurora.gif","coffee.png"]}"##;

/// `GET /api/usage?days=7`.
pub const USAGE: &str = r##"{
  "status": "42 calls in 7 days",
  "days": 7,
  "total": {"calls": 42, "input": 184000, "output": 31200, "cacheRead": 96000, "cacheWrite": 4200, "costUsd": 2.41},
  "byTask": [
    {"key": "teacher", "calls": 18, "input": 90000, "output": 14000, "cacheRead": 40000, "cacheWrite": 2000, "costUsd": 1.12}
  ],
  "byModel": [
    {"key": "openrouter/anthropic/claude-sonnet-4", "calls": 18, "input": 90000, "output": 14000, "cacheRead": 40000, "cacheWrite": 2000, "costUsd": 1.12}
  ],
  "byDay": [
    {"key": "2026-11-30", "calls": 6, "input": 22000, "output": 4000, "cacheRead": 12000, "cacheWrite": 600, "costUsd": 0.31}
  ],
  "background": {"calls": 10, "input": 24000, "output": 3200, "cacheRead": 9000, "cacheWrite": 400, "costUsd": 0.29},
  "interactive": {"calls": 32, "input": 160000, "output": 28000, "cacheRead": 87000, "cacheWrite": 3800, "costUsd": 2.12},
  "topCalls": []
}"##;

/// `GET /api/settings` — the web app's `{settings: …}` envelope.
pub const SETTINGS: &str = r##"{
  "status": "Settings ready",
  "settings": {
    "version": 1,
    "appearance": {
      "theme": "default",
      "glassPanels": true,
      "reducedMotion": false,
      "fontFamily": null
    },
    "models": {
      "strong": {"model": {"provider": "openrouter", "id": "anthropic/claude-sonnet-4"}},
      "cheap": {"model": {"provider": "openrouter", "id": "openai/gpt-4o-mini"}}
    },
    "agent": {"prompts": {"teacher/55-images.md": true}},
    "graph": {"enabled": true}
  }
}"##;

/// A section write acknowledgement, as returned by `PUT /api/settings/[section]`.
pub const SETTINGS_ACK: &str = SETTINGS;

/// `GET /api/settings/prompts`.
pub const SETTINGS_PROMPTS: &str = r##"{
  "status": "3 prompt segments",
  "teacher": [
    {"path": "teacher/55-images.md", "sourceText": "Use images when they help.", "overrideText": null, "enabled": true, "shared": false},
    {"path": "shared/base.md", "sourceText": "You are a teacher.", "overrideText": "You are a concise teacher.", "enabled": true, "shared": true}
  ],
  "prober": [
    {"path": "shared/base.md", "sourceText": "You are a teacher.", "overrideText": null, "enabled": true, "shared": true}
  ],
  "practice": []
}"##;

/// `GET /api/keys` — masked status rows only; never a credential.
pub const KEYS: &str = r##"{
  "status": "2 key statuses",
  "keys": [
    {
      "id": "HUB_TOKEN",
      "info": {"id": "HUB_TOKEN", "label": "Hub device token", "description": "Device bearer token.", "docsUrl": ""},
      "present": true, "masked": "•••• (24 chars)", "source": "file", "shadowedByEnv": false
    },
    {
      "id": "DEEPGRAM_API_KEY",
      "info": {"id": "DEEPGRAM_API_KEY", "label": "Deepgram", "description": "Dictation key.", "docsUrl": "https://console.deepgram.com/"},
      "present": false, "masked": null, "source": "none", "shadowedByEnv": false
    }
  ],
  "providers": [
    {"id": "openrouter", "envVar": "OPENROUTER_API_KEY", "label": "OpenRouter"},
    {"id": "openai", "envVar": "OPENAI_API_KEY", "label": "OpenAI"}
  ]
}"##;

/// A `PUT`/`DELETE /api/keys/:id` acknowledgement.
pub const KEY_STATUS: &str = r##"{
  "status": {
    "id": "DEEPGRAM_API_KEY",
    "info": null,
    "present": true, "masked": "•••• (32 chars)", "source": "file", "shadowedByEnv": false
  }
}"##;

/// `GET /api/themes`.
pub const THEMES: &str = r##"{
  "status": "2 themes",
  "themes": [
    {"id": "default", "name": "Default", "mode": "dark", "builtin": true, "colors": {"background": "#050505", "foreground": "#f2f2f2"}},
    {"id": "default-light", "name": "Default Light", "mode": "light", "builtin": true, "colors": {"background": "#fafafa", "foreground": "#111111"}}
  ]
}"##;

/// `GET /api/models`.
pub const MODELS: &str = r##"{
  "status": "2 models",
  "models": [
    {
      "id": "anthropic/claude-sonnet-4", "name": "Claude Sonnet 4", "provider": "openrouter",
      "reasoning": true, "input": ["text"], "supportedLevels": ["off", "low", "medium", "high"],
      "cost": {"input": 3, "output": 15, "cacheRead": 0.3, "cacheWrite": 3.75},
      "contextWindow": 200000, "maxTokens": 8192
    },
    {
      "id": "openai/gpt-4o-mini", "name": "GPT-4o mini", "provider": "openrouter",
      "reasoning": false, "input": ["text", "image"], "supportedLevels": [],
      "cost": null, "contextWindow": 128000, "maxTokens": 16384
    }
  ],
  "defaults": {},
  "rolePins": {},
  "slots": {},
  "providers": [
    {"id": "openrouter", "label": "OpenRouter", "keyPresent": true, "connected": true, "models": 2}
  ]
}"##;

/// `GET /api/chats` — the session picker's list (T179). Summaries carry the
/// same fields as the web's `ChatListItem`; liveness is added by the client.
pub const CHATS: &str = r##"{
  "status": "2 sessions",
  "chats": [
    {
      "id": "chat_biology", "title": "Cell structure", "createdAt": "2026-11-28T09:00:00Z",
      "updatedAt": "2026-11-30T08:12:00Z", "kind": "teach",
      "placement": {"subjectId": "subj_biology", "topicIds": [], "startMode": "scratch"},
      "messageCount": 4, "phase": "teach", "pendingQuestion": false, "pendingProblem": false,
      "busy": false, "compacting": false,
      "messages": [
        {"id": "chat_biology-user", "role": "user", "content": [{"type": "text", "text": "What should I revise today?"}]},
        {"id": "chat_biology-assistant", "role": "assistant", "content": [{"type": "text", "text": "Let's start with the topics you covered in your last session."}]}
      ]
    },
    {
      "id": "chat_history", "title": "Ancient Rome", "createdAt": "2026-11-26T17:40:00Z",
      "updatedAt": "2026-11-29T19:03:00Z", "kind": "teach",
      "messageCount": 2, "phase": "teach", "pendingQuestion": false, "pendingProblem": false,
      "busy": false, "compacting": false,
      "messages": [
        {"id": "chat_history-user", "role": "user", "content": [{"type": "text", "text": "Tell me about Rome."}]}
      ]
    }
  ]
}"##;

/// `GET /api/workspace` — the open, non-chat tiles that supply the web chat's
/// `viewSubjects` evidence and `buildContextHeader` context.
pub const WORKSPACE: &str = r##"{
  "status": "3 columns ready",
  "version": 1,
  "columns": [],
  "tiles": [
    {"kind": "file", "title": "Chapter 13 — Integrals", "fileId": "file_math_13", "subjectId": "subj_math", "page": 8},
    {"kind": "slides", "title": "Cell structure", "fileId": "file_bio_01", "subjectId": "subj_biology", "page": 3},
    {"kind": "chat", "title": "Ancient Rome", "fileId": "chat_history", "subjectId": "subj_history"}
  ]
}"##;

/// `GET /api/study/map` — subjects with their topics/ideas and the links that
/// pull subject clusters together. The native graph derives the same tree the
/// web's `knowledgeGraph(map, links)` builds from this payload (T179).
pub const STUDY_MAP: &str = r##"{
  "status": "3 subjects in the knowledge map",
  "map": {
    "subjects": [
      {
        "id": "subj_biology", "name": "Biology", "href": "/subjects/subj_biology",
        "color": 150, "field": "Life sciences",
        "topics": [
          {"id": "topic_cells", "name": "Cells", "href": "/topics/topic_cells",
           "ideas": [
             {"id": "idea_membrane", "name": "Membrane", "summary": "Selective barrier", "files": [], "chats": []},
             {"id": "idea_mitochondrion", "name": "Mitochondrion", "summary": "Energy", "files": [], "chats": []}
           ], "chats": []}
        ],
        "ideas": []
      },
      {
        "id": "subj_history", "name": "History", "href": "/subjects/subj_history",
        "color": 35, "field": "Humanities",
        "topics": [
          {"id": "topic_rome", "name": "Rome", "href": "/topics/topic_rome",
           "ideas": [
             {"id": "idea_republic", "name": "Republic", "summary": "Senate and consuls", "files": [], "chats": []}
           ], "chats": []}
        ],
        "ideas": []
      },
      {
        "id": "subj_math", "name": "Mathematics", "href": "/subjects/subj_math",
        "color": 250, "field": "Formal sciences",
        "topics": [
          {"id": "topic_integrals", "name": "Integrals", "href": "/topics/topic_integrals",
           "ideas": [
             {"id": "idea_area", "name": "Area under a curve", "summary": "Riemann sums", "files": [], "chats": []}
           ], "chats": []}
        ],
        "ideas": []
      }
    ],
    "links": [
      {"a": "subj_biology", "b": "subj_math", "weight": 1, "ideas": []}
    ]
  }
}"##;
