/**
 * T30 — a follow-up model pick belongs to the thread, not to one ask.
 * Client: the reducer seeds/keeps the effective choice across reopen/resync.
 * Server: a capturing engineFor proves the stored model (or a fresh override)
 * is what actually builds the engine.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

// ── the data-dir seam, BEFORE any config-loading import ──────────────────────
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-side-model-persist-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { chatStore } = await import("../src/store/chats.ts");
const { createSideChatService } = await import("../src/server/side-chat.ts");
const { emptySideThreadManager, sideThreadReducer } = await import("../components/use-side-thread.ts");
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { SideChatAnchor, SideChatThread } from "../src/core/contracts/chat.ts";
import type { SideWindowState } from "../src/core/side-thread-windows.ts";
import type { PiEngine } from "../src/agent/models.ts";

after(() => { fs.rmSync(TMP_DATA, { recursive: true, force: true }); });

type Model = { provider: string; id: string };
const stored: Model = { provider: "openrouter", id: "deepseek/deepseek-r1" };
const fresh: Model = { provider: "claude-code", id: "haiku" };
const uiAnchor = { kind: "composer" as const };
const durableAnchor: SideChatAnchor = { messageId: "m", partId: "m-t0", blockIndex: 0, blockText: "passage" };
const threadWithModel = (model?: Model): SideChatThread => ({
	id: "side_thread", anchor: durableAnchor, open: true, createdAt: "2026-11-21T00:00:00Z",
	messages: [], ...(model ? { model } : {}),
});
const open = (thread = threadWithModel(stored)) => sideThreadReducer(emptySideThreadManager,
	{ type: "open", segmentId: "m", anchor: uiAnchor, thread, threadId: thread.id });

describe("client: effective model is per follow-up thread", () => {
	it("seeds window.model from thread.model on open", () => {
		const opened = open();
		assert.deepEqual(opened.windows["side_thread"]!.model, stored);
		assert.notEqual(opened.windows["side_thread"]!.modelPending, true, "a durable seed is not an unsent pick");
	});

	it("seeds on hydrate, while a legacy thread stays on Settings resolution", () => {
		const saved: SideWindowState = {
			windows: { side_thread: { frame: { x: 1, y: 2, width: 3, height: 4 }, collapsed: false } },
			focusedThreadId: "side_thread", arranged: false,
		};
		const restored = sideThreadReducer(emptySideThreadManager, { type: "hydrate", saved, threads: [threadWithModel(stored)] });
		assert.deepEqual(restored.windows["side_thread"]!.model, stored, "reopen shows the stored choice, not Auto");
		const legacy = sideThreadReducer(emptySideThreadManager, { type: "hydrate", saved, threads: [threadWithModel()] });
		assert.equal(legacy.windows["side_thread"]!.model, undefined);
	});

	it("keeps an unsent pick across a resync; clears it only once the ask is accepted", () => {
		const picked = sideThreadReducer(open(), { type: "model", threadId: "side_thread", model: fresh });
		assert.deepEqual(picked.windows["side_thread"]!.model, fresh);
		assert.equal(picked.windows["side_thread"]!.modelPending, true);
		// The resync re-reads a legacy thread with no stored model: the local pick wins.
		const resynced = sideThreadReducer(picked, { type: "snapshot", thread: threadWithModel() });
		assert.deepEqual(resynced.windows["side_thread"]!.model, fresh, "a pick made just before a resync is not lost");
		const accepted = sideThreadReducer(resynced, { type: "accepted", threadId: "side_thread" });
		assert.equal(accepted.windows["side_thread"]!.modelPending, false);
		const settled = sideThreadReducer(accepted, { type: "snapshot", thread: threadWithModel(fresh) });
		assert.deepEqual(settled.windows["side_thread"]!.model, fresh, "after accept the durable value may take over again");
	});

	it("selecting Auto clears the local choice, even across a resync", () => {
		const auto = sideThreadReducer(open(), { type: "model", threadId: "side_thread", model: undefined });
		assert.equal(auto.windows["side_thread"]!.model, undefined);
		assert.equal(auto.windows["side_thread"]!.modelPending, true);
		const resynced = sideThreadReducer(auto, { type: "snapshot", thread: threadWithModel(stored) });
		assert.equal(resynced.windows["side_thread"]!.model, undefined, "Auto sends no model on the wire");
	});

	it("never shares model state between two windows", () => {
		const first = sideThreadReducer(open(), { type: "model", threadId: "side_thread", model: fresh });
		const otherThread: SideChatThread = { ...threadWithModel(), id: "side_other" };
		const both = sideThreadReducer(first, { type: "open", segmentId: "other", anchor: uiAnchor, thread: otherThread, threadId: otherThread.id });
		assert.deepEqual(both.windows["side_thread"]!.model, fresh);
		assert.equal(both.windows["side_other"]!.model, undefined);
	});
});

type Ndjson = { type: string; thread?: SideChatThread; text?: string; error?: string };
async function readAll(res: Response): Promise<Ndjson[]> {
	return (await res.text()).split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line) as Ndjson);
}

describe("server: the thread's model is used on every ask", () => {
	function capturingService() {
		const faux = createFauxCore({});
		const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
		const seen: Array<Model | undefined> = [];
		const service = createSideChatService({
			chatStore,
			engineFor: async (_record, model) => { seen.push(model); return engine; },
			instructions: () => "SIDE-INSTRUCTIONS",
		});
		return { faux, service, seen };
	}

	it("uses the stored model for a plain ask; a fresh input.model overrides it", async () => {
		const { faux, service, seen } = capturingService();
		const chat = chatStore.createChat("model-persist");
		chatStore.updateSideChats(chat.id, () => [threadWithModel(stored)]);

		faux.appendResponses([() => fauxAssistantMessage("stored answer")]);
		const first = await readAll(await service.ask(chat.id, { threadId: "side_thread", text: "q", quotes: [] }));
		assert.equal(first.at(-1)!.type, "done");
		assert.deepEqual(seen[0], stored, "the stored model wins over the Settings default");

		faux.appendResponses([() => fauxAssistantMessage("override answer")]);
		const second = await readAll(await service.ask(chat.id, { threadId: "side_thread", text: "q2", quotes: [], model: fresh }));
		assert.equal(second.at(-1)!.type, "done");
		assert.deepEqual(seen[1], fresh, "a fresh input.model wins over the stored choice");
	});

	it("a retry reuses the persisted pick with no fresh input.model", async () => {
		const { faux, service, seen } = capturingService();
		const chat = chatStore.createChat("model-persist-retry");
		chatStore.updateSideChats(chat.id, () => [threadWithModel(stored)]);

		faux.appendResponses([() => fauxAssistantMessage("", { stopReason: "error", errorMessage: "upstream 500" })]);
		await readAll(await service.ask(chat.id, { threadId: "side_thread", text: "q", quotes: [] }));
		faux.appendResponses([() => fauxAssistantMessage("recovered")]);
		await readAll(await service.ask(chat.id, { threadId: "side_thread", text: "", quotes: [], retry: true }));
		assert.deepEqual(seen.at(-1), stored, "retry keeps the persisted model");
	});
});
