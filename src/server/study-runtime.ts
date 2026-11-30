/**
 * The app's Study service instance: the library under `<data>/study` with the native PDF engine
 * (pdf-pages.ts). Everything that changes subjects, topics or materials goes through this.
 */
import { studyStore } from "../store/study.ts";
import { createStudyService } from "./study.ts";
import { pdfPageCount, pdfPageTexts, pdfTextBoxes, renderPdfPages } from "./pdf-pages.ts";
import { refreshIndexFromLibrary } from "./library-index.ts";

export const study = createStudyService(
	studyStore,
	{ pageCount: pdfPageCount, texts: pdfPageTexts, render: renderPdfPages, textBoxes: pdfTextBoxes },
	{ onMaterialsChanged: refreshIndexFromLibrary },
);

// 01-T183: auto-create the `same` links for topics that already match on a fresh run
// (the links store starts empty). Pure rules only — no model needed. Wrap in try/catch
// so a corrupt/partial data file can never take the app down at import time.
try { study.syncAutoLinks(); }
catch (error) { console.error("[study] startup auto-link sync failed:", error); }
