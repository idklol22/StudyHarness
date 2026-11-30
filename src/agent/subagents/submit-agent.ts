/**
 * runSubmitAgent — the shared single-submit agent seam (moved verbatim from
 * extraction.ts): one TypeBox-validated submit
 * call is the whole deliverable (a pi agent purely so the model can retry a
 * schema-invalid call). The submitted value is captured from the execute
 * seam, which only fires on a schema-valid call — the ??-fill (the old zod
 * defaults) applies at the capture.
 */

import type { Usage } from "@earendil-works/pi-ai";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { TSchema } from "typebox";
import { Value } from "typebox/value";
import { invalidInputResult, toToolResult } from "../tool-execute.ts";
import type { ModelRole } from "../../../config.ts";
import type { PiEngine } from "../models.ts";
import { runSubagent } from "./pi-run.ts";
import { healToolRecord } from "../tools/heal.ts";
import { healEncodedArguments } from "../../core/argument-heal.ts";
import { withUsageTask } from "../usage.ts";

/** The usage-ledger label of a submit agent, by its tool (else its role). */
const TOOL_TASK: Record<string, string> = {
	submit_pages: "page-reading", submit_captures: "inbox", submit_context: "context", submit_picks: "notes", submit_blocks: "notes",
	submit_title: "title", submit_topics: "topics", submit_ideas: "ideas", submit_field: "field", submit_note: "planner-absorb",
	submit_topics_for_chat: "tags", submit_running_notes: "running-notes",
};
const ROLE_TASK: Partial<Record<ModelRole, string>> = { extractor: "extraction", auditor: "audit", pdfReader: "page-reading" };
export function submitTaskLabel(toolName: string, role?: ModelRole): string {
	return TOOL_TASK[toolName] ?? (role ? ROLE_TASK[role] ?? role : "background");
}

// ── the weak-model string-heal (owner, 2026-09-28; moved here from
// extraction.ts with the digest-aware redesign, 2026-09-30 — the heal
// is wire-format medicine shared by every submit agent) ──
//
// OpenRouter log evidence: weak models under a big submit payload often
// emit a whole array as ONE JSON-STRING instead of a native array
// ("propositions.0: must be object"). pi-agent-core runs
// `prepareArguments` BEFORE TypeBox validation — the sanctioned shim
// point (same doctrine as restoreMathEscapes at the display seam: heal
// weak-model wire behavior, don't punish it with a retry). Best-effort:
// heal only a string that parses to an array; anything else passes
// through untouched and fails validation exactly as before.
export function healStringifiedArrays(raw: unknown): unknown {
	if (typeof raw !== "object" || raw === null) return raw;
	const out: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
	for (const key of ["propositions", "chains"]) {
		const v = out[key];
		if (typeof v !== "string" || v.trim().length === 0) continue;
		try {
			const parsed: unknown = JSON.parse(v);
			if (Array.isArray(parsed)) out[key] = parsed;
		} catch {
			// not a clean stringify (e.g. truncated) — leave for validation
		}
	}
	return out;
}

/**
 * T159 — pull the first JSON object out of a model's text answer. Handles a
 * bare object, a ```json fenced block, or an object embedded in a sentence
 * ("Here is the answer: {...} Hope that helps."). Best effort: anything that
 * does not parse to an object is left for the caller to reject.
 */
export function extractJsonObject(text: string): unknown | undefined {
	if (typeof text !== "string" || !text.trim()) return undefined;
	const candidates: string[] = [text.trim()];
	const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
	if (fenced?.[1]) candidates.push(fenced[1].trim());
	const start = text.indexOf("{");
	const end = text.lastIndexOf("}");
	if (start >= 0 && end > start) candidates.push(text.slice(start, end + 1));
	for (const candidate of candidates) {
		if (!candidate.startsWith("{")) continue;
		try {
			const parsed: unknown = JSON.parse(candidate);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
		} catch { /* next candidate */ }
	}
	return undefined;
}

/**
 * T159 — a reusable text-answer seam for runSubmitAgent: parse the JSON,
 * convert/check it at the SAME TypeBox boundary the tool uses (so a JSON
 * number lands in an integer field exactly as it would in a tool call), apply
 * the caller's defaults, then the caller's semantic validation. Anything
 * malformed returns undefined — the submit failure stays honest.
 */
export function jsonTextFallback<T>(schema: TSchema, fill: (input: any) => T, check?: (value: T) => string | null): (text: string) => T | undefined {
	return (text) => {
		const raw = extractJsonObject(text);
		if (!raw) return undefined;
		const converted = structuredClone(raw);
		Value.Convert(schema, converted);
		if (!Value.Check(schema, converted)) return undefined;
		const cleaned = Value.Clean(schema, converted) as any;
		const filled = fill(cleaned);
		if (check?.(filled)) return undefined;
		return filled;
	};
}

export function runSubmitAgent<T>(opts: SubmitAgentOptions<T>): Promise<T> {
	return withUsageTask(submitTaskLabel(opts.toolName, opts.role), () => runSubmitAgentInner(opts), {
		chatId: opts.chatId,
		...(opts.background !== undefined ? { background: opts.background } : {}),
	});
}

interface SubmitAgentOptions<T> {
	role: ModelRole;
	toolName: string;
	toolDescription: string;
	parameters: TSchema;
	/** Weak-model tolerance: the old zod `.default()`s, applied to the
	 *  schema-valid raw input at the submit seam. */
	fill: (input: any) => T;
	systemPrompt: string;
	prompt?: string;
	/** Initial transcript instead of a text prompt (page images for a vision read). */
	messages?: import("@earendil-works/pi-agent-core").AgentMessage[];
	engine: PiEngine | undefined;
	signal: AbortSignal | undefined;
	onStep: (usage: Usage, model: string, step: number, finishReason: string, tools: string) => void;
	neverSubmitted: string;
	/** Extra tools beside the submit call (the auditor's graph-exploration
	 *  set, 2026-09-27): a small agentic loop instead of a bare retry. */
	extraTools?: Record<string, AgentTool<any>>;
	/** Turn budget for the loop (default 4 = retry-only; the auditor runs
	 *  an exploration loop instead — 16). */
	maxTurns?: number;
	/** Debug: raw provider-event recording key (LH_PROVIDER_EVENTS=1). */
	chatId?: string;
	/** Weak-model argument heal at pi's prepareArguments seam (runs BEFORE
	 *  TypeBox validation — the sanctioned shim point). Identity by
	 *  default; extraction wires healStringifiedArrays here. */
	prepareArguments?: (args: unknown) => unknown;
	/** Semantic validation at the submit seam: the value is schema-valid
	 *  but may violate a PIPELINE law (coverage, echo-equality). Returning
	 *  a problem string yields an isError result (invalidInputResult) →
	 *  the model retries within maxTurns. null = accept. */
	validate?: (value: T) => string | null;
	/** T159: weak/free small-task models sometimes answer in TEXT instead of
	 *  calling the submit tool. When no valid tool submission was captured,
	 *  parse the assistant's final text with this seam and accept a well-formed
	 *  answer. Returning undefined keeps the honest "did not submit" failure. */
	textFallback?: (text: string) => T | undefined;
	/** Label this one job as background in the usage ledger (T19 free
	 *  helpers). Absent = keep the engine's own flag — every older caller
	 *  behaves exactly as before. */
	background?: boolean;
}

async function runSubmitAgentInner<T>(opts: SubmitAgentOptions<T>): Promise<T> {
	let submitted: T | undefined;
	const result = await runSubagent(
		[
			// healToolRecord (owner, 2026-10-09): the standard argument heal
		// over the extra tools (the auditor's graph set) — same as every
		// registry.
		...(opts.extraTools ? Object.values(healToolRecord(opts.extraTools)) : []),
			{
				name: opts.toolName,
				label: opts.toolName,
				description: opts.toolDescription,
				parameters: opts.parameters,
				prepareArguments: (args) =>
					// The standard heal composes AFTER the caller's shim (the
					// whitehead generalization, 2026-10-09) — extraction's
					// healStringifiedArrays stays the inner pass.
					healEncodedArguments(
						opts.prepareArguments ? opts.prepareArguments(args) : args,
						opts.parameters,
					) as never,
				execute: async (_toolCallId, input) => {
					const value = opts.fill(input);
					const problem = opts.validate?.(value) ?? null;
					if (problem) return invalidInputResult(opts.toolName, [problem]);
					submitted = value;
					return toToolResult(submitted);
				},
			} satisfies AgentTool<any>,
		],
		{
			role: opts.role,
			engine: opts.engine,
			systemPrompt: opts.systemPrompt,
			...(opts.messages ? { messages: opts.messages } : { prompt: opts.prompt }),
			maxTurns: opts.maxTurns ?? 4,
			abortSignal: opts.signal,
			chatId: opts.chatId,
			onAssistantMessage: (message, step) =>
				opts.onStep(
					message.usage,
					// Provider-qualified stamp (model slots wave, 2026-09-20):
					// pi reports the bare id; usage stamps carry provider:id to
					// match the price table's uniform keys.
					`${message.provider}:${message.model}`,
					step,
					message.stopReason,
					message.content.filter((c) => c.type === "toolCall").map((c) => (c as { name: string }).name).join(", ") || "(none)",
				),
			shouldStop: (_message, toolResults) => toolResults.some((r) => r.toolName === opts.toolName && !r.isError),
		},
	);
	// T159: a text-only answer is not a submit — but a WELL-FORMED JSON answer
	// in that text is the same deliverable, just delivered on the wrong channel.
	// Only accept it after the schema/defaults/semantic checks, exactly as the
	// tool seam would. A plain "I can't" still fails honestly.
	if (!submitted && opts.textFallback) {
		const fromText = opts.textFallback(result.text);
		if (fromText !== undefined) submitted = fromText;
	}
	if (!submitted) throw new Error(opts.neverSubmitted);
	return submitted;
}
