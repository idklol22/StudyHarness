import assert from "node:assert/strict";
import { it } from "node:test";
import { serializeOcr } from "../src/server/study-ocr.ts";
import { withMcpRetry } from "../src/server/study-digest-job.ts";

it("OCR jobs run one at a time", async () => {
	const order: string[] = [];
	const job = (n: string) => serializeOcr(async () => { order.push(`s${n}`); await new Promise((r) => setTimeout(r, 10)); order.push(`e${n}`); });
	await Promise.all([job("1"), job("2")]);
	assert.deepEqual(order, ["s1", "e1", "s2", "e2"]);
});

it("a refused-before-MCP-admission failure is retried once", async () => {
	let fail: unknown = new Error("claude CLI refused a harness tool call before MCP admission: x");
	let runs = 0;
	const out = await withMcpRetry(() => fail, () => { fail = undefined; }, async () => ++runs, 1);
	assert.equal(out, 2);
	assert.equal(await withMcpRetry(() => new Error("other"), () => {}, async () => 7, 1), 7);
});
