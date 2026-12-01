import assert from "node:assert/strict";
import { it } from "node:test";
import { parseCliLine } from "../src/agent/claude-code/cli-events.ts";

it("tool_result text is surfaced, truncated", () => {
	const line = (content: unknown) => JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", is_error: true, content }] } });
	assert.deepEqual(parseCliLine(line("Permission to use mcp__h__x has been denied.")), { type: "toolResults", ids: ["t1"], detail: "Permission to use mcp__h__x has been denied." });
	const e = parseCliLine(line([{ type: "text", text: "x".repeat(500) }])) as { detail: string };
	assert.equal(e.detail.length, 200);
	assert.equal((parseCliLine(line("")) as { detail?: string }).detail, undefined);
});
