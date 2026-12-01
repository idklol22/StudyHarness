/* GENERATED from src/static-routes.ts by scripts/gen-static-routes.mjs — do not edit. */
"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/static-routes.ts
var static_routes_exports = {};
__export(static_routes_exports, {
  DYNAMIC_ROUTES: () => DYNAMIC_ROUTES,
  STATIC_CONTENT_MARKERS: () => STATIC_CONTENT_MARKERS,
  STATIC_FORBIDDEN_MARKERS: () => STATIC_FORBIDDEN_MARKERS,
  STATIC_PAGES: () => STATIC_PAGES,
  STATIC_PLACEHOLDER: () => STATIC_PLACEHOLDER,
  STATIC_RSC_POLICY: () => STATIC_RSC_POLICY,
  chatParams: () => chatParams,
  dynamicRoute: () => dynamicRoute,
  dynamicTemplateFor: () => dynamicTemplateFor,
  exportedHtmlFor: () => exportedHtmlFor,
  isRscRequest: () => isRscRequest,
  materialParams: () => materialParams,
  normalizePathname: () => normalizePathname,
  pluginParams: () => pluginParams,
  rewriteRscPayload: () => rewriteRscPayload,
  rewriteToExportedHtml: () => rewriteToExportedHtml,
  routeIdsFromPathname: () => routeIdsFromPathname,
  rscExportFor: () => rscExportFor,
  subjectParams: () => subjectParams,
  topicParams: () => topicParams
});
module.exports = __toCommonJS(static_routes_exports);
var STATIC_PLACEHOLDER = "_";
var DYNAMIC_ROUTES = [
  {
    template: "/subjects/[subjectId]/read/[materialId]",
    params: ["subjectId", "materialId"],
    html: "subjects/_/read/_/index.html",
    pattern: "^/subjects/([^/]+)/read/([^/]+)/?$"
  },
  {
    template: "/subjects/[subjectId]/[topicId]",
    params: ["subjectId", "topicId"],
    html: "subjects/_/_/index.html",
    pattern: "^/subjects/([^/]+)/([^/]+)/?$"
  },
  {
    template: "/subjects/[subjectId]",
    params: ["subjectId"],
    html: "subjects/_/index.html",
    pattern: "^/subjects/([^/]+)/?$"
  },
  {
    // `new` is a real page with its own prerendered HTML, never a chat id.
    template: "/chat/[id]",
    params: ["id"],
    html: "chat/_/index.html",
    pattern: "^/chat/(?!new/?$)([^/]+)/?$"
  },
  {
    template: "/plugins/[pluginId]/[viewId]",
    params: ["pluginId", "viewId"],
    html: "plugins/_/_/index.html",
    pattern: "^/plugins/([^/]+)/([^/]+)/?$"
  }
];
var STATIC_PAGES = [
  "/",
  "/chat/new",
  "/settings",
  "/study-notes/print",
  "/subjects",
  "/tiles",
  "/workspace"
];
function normalizePathname(pathname) {
  const path = pathname.split(/[?#]/, 1)[0] ?? "/";
  return path.startsWith("/") ? path : `/${path}`;
}
function rewriteToExportedHtml(pathname) {
  const path = normalizePathname(pathname);
  if (STATIC_PAGES.includes(path.replace(/\/$/, "") || "/")) return null;
  for (const route of DYNAMIC_ROUTES) {
    if (new RegExp(route.pattern).test(path)) return `/${route.html}`;
  }
  return null;
}
function exportedHtmlFor(pathname) {
  const path = normalizePathname(pathname);
  return rewriteToExportedHtml(path) ?? (path === "/" ? "/index.html" : `${path.replace(/\/+$/, "")}/index.html`);
}
function dynamicRoute(template) {
  return DYNAMIC_ROUTES.find((route) => route.template === template);
}
function routeIdsFromPathname(pathname, template) {
  const route = dynamicRoute(template);
  if (!route) return null;
  const match = new RegExp(route.pattern).exec(normalizePathname(pathname));
  if (!match) return null;
  const ids = {};
  for (const [index, name] of route.params.entries()) {
    const raw = match[index + 1];
    if (!raw) return null;
    let value = raw;
    try {
      value = decodeURIComponent(raw);
    } catch {
    }
    if (value === STATIC_PLACEHOLDER) return null;
    ids[name] = value;
  }
  return ids;
}
var subjectParams = () => [{ subjectId: STATIC_PLACEHOLDER }];
var topicParams = () => [{ subjectId: STATIC_PLACEHOLDER, topicId: STATIC_PLACEHOLDER }];
var materialParams = () => [{ subjectId: STATIC_PLACEHOLDER, materialId: STATIC_PLACEHOLDER }];
var chatParams = () => [{ id: STATIC_PLACEHOLDER }];
var pluginParams = () => [{ pluginId: STATIC_PLACEHOLDER, viewId: STATIC_PLACEHOLDER }];
var STATIC_CONTENT_MARKERS = {
  "/index.html": ['data-testid="today-header"', "Search, or ask about your material", 'data-testid="today-tasks-slot"'],
  "/subjects/index.html": ['data-testid="subjects-overview"'],
  "/subjects/_/index.html": ['data-testid="subject-route-shell"'],
  "/subjects/_/_/index.html": ['data-testid="topic-route-shell"'],
  "/subjects/_/read/_/index.html": ['data-testid="reader-route-shell"'],
  "/workspace/index.html": ['data-testid="workflow-name"'],
  "/settings/index.html": ['data-testid="settings-route-shell"'],
  "/chat/new/index.html": ["New session"],
  "/tiles/index.html": ['data-testid="tiles-route-shell"'],
  "/chat/_/index.html": ['data-testid="chat-route-shell"'],
  "/plugins/_/_/index.html": ['data-testid="plugin-route-shell"'],
  "/study-notes/print/index.html": ['data-testid="print-route-shell"']
};
var STATIC_FORBIDDEN_MARKERS = ["data/settings.json", '"savedAt":'];
var STATIC_RSC_POLICY = {
  /** What CA must do with a `?_rsc=` query or `RSC: 1` request. */
  strategy: "serve-rsc-payload",
  queryMarker: "_rsc",
  headerMarker: "rsc",
  headerValue: "1",
  redirectsUseFullNavigation: true
};
function isRscRequest(requestUrl, headers = {}) {
  const query = requestUrl.split("?")[1]?.split("#")[0] ?? "";
  const fromQuery = new URLSearchParams(query).has(STATIC_RSC_POLICY.queryMarker);
  const fromHeader = Object.entries(headers).some(
    ([name, value]) => name.toLowerCase() === STATIC_RSC_POLICY.headerMarker && String(value).includes(STATIC_RSC_POLICY.headerValue)
  );
  return fromQuery || fromHeader;
}
function dynamicTemplateFor(pathname) {
  const path = normalizePathname(pathname);
  for (const route of DYNAMIC_ROUTES) {
    if (new RegExp(route.pattern).test(path)) return route.template;
  }
  return null;
}
function rscExportFor(requestPathname) {
  const path = normalizePathname(requestPathname);
  let base = path;
  let suffix = null;
  if (base.endsWith("/index.txt")) {
    base = base.slice(0, -"/index.txt".length);
    suffix = "index.txt";
  } else if (base.endsWith(".txt")) {
    base = base.slice(0, -".txt".length);
  }
  const parts = base.split("/").filter(Boolean);
  const nextIndex = parts.findIndex((part) => part.startsWith("__next."));
  if (nextIndex >= 0) {
    const tokens = parts.slice(nextIndex).join("/").split(".");
    const flat = tokens.length <= 2 || (tokens[1] ?? "").startsWith("_");
    suffix = `${flat ? tokens.join(".") : `${tokens[0]}.${tokens[1]}/${tokens.slice(2).join("/")}`}.txt`;
    parts.length = nextIndex;
  } else if (suffix === null) {
    suffix = "index.txt";
  }
  const pagePathname = `/${parts.join("/")}`;
  const html = exportedHtmlFor(pagePathname);
  const exportDir = html.replace(/\/index\.html$/, "");
  return { pathname: pagePathname, file: `${exportDir}/${suffix}` };
}
function rewriteRscPayload(payload, pathname) {
  const template = dynamicTemplateFor(pathname);
  if (!template) return payload;
  const ids = routeIdsFromPathname(pathname, template);
  if (!ids) return payload;
  const withIds = payload.replace(
    /("n"\s*:\s*"([^"]+)"\s*,\s*"t"\s*:\s*"d"\s*,\s*"k"\s*:\s*)"_"/g,
    (whole, prefix, name) => {
      const id = ids[name];
      return id === void 0 ? whole : `${prefix}${JSON.stringify(id)}`;
    }
  );
  const segments = template.split("/").filter(Boolean).map((segment) => {
    const param = /^\[([^\]]+)\]$/.exec(segment);
    return param ? ids[param[1]] ?? STATIC_PLACEHOLDER : segment;
  });
  const canonical = JSON.stringify(["", ...segments, ""]);
  return withIds.replace(/("c"\s*:\s*)\[([^\]]*)\]/g, (_whole, prefix) => `${prefix}${canonical}`);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  DYNAMIC_ROUTES,
  STATIC_CONTENT_MARKERS,
  STATIC_FORBIDDEN_MARKERS,
  STATIC_PAGES,
  STATIC_PLACEHOLDER,
  STATIC_RSC_POLICY,
  chatParams,
  dynamicRoute,
  dynamicTemplateFor,
  exportedHtmlFor,
  isRscRequest,
  materialParams,
  normalizePathname,
  pluginParams,
  rewriteRscPayload,
  rewriteToExportedHtml,
  routeIdsFromPathname,
  rscExportFor,
  subjectParams,
  topicParams
});
