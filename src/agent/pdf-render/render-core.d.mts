export const MAX_PDF_CANVAS_PIXELS: number;
export const MAX_PDF_CANVAS_SIDE: number;
export function pdfCanvasGeometry(baseWidth: number, baseHeight: number, dpi: number): { scale: number; width: number; height: number };
export function installNodeCanvasGlobals(): Promise<void>;
export function nodeCanvasFactory(): Promise<unknown>;
export interface RenderJob { pdfPath: string; pages: number[]; dpi: number; format: "png" | "jpeg"; fontDir: string; workerSrc?: string }
export interface RenderedBytes { page: number; bytes: Uint8Array; width: number; height: number }
export function loadRenderer(): Promise<unknown>;
export function renderJob(job: RenderJob, renderer?: unknown): Promise<RenderedBytes[]>;
