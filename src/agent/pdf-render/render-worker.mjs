/** One render job per worker thread. "ready" = the renderer loaded; failures before it mean "cannot start". */
import { parentPort, workerData } from "node:worker_threads";
import { loadRenderer, renderJob } from "./render-core.mjs";

// A throw here reaches the parent as a pre-ready 'error'.
const renderer = await loadRenderer();
parentPort.postMessage({ type: "ready" });
try {
	parentPort.postMessage({ type: "done", pages: await renderJob(workerData, renderer) });
} catch (error) {
	parentPort.postMessage({ type: "error", name: error?.name, message: error?.message ?? String(error), stack: error?.stack });
}
