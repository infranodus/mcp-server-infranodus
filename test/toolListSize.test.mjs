// The tool list as clients receive it (tools/list through the real server).
// The Claude connector directory refuses a listing whose text and tool list
// take 250 KB together, or whose schemas nest too deep, and every client pays
// for the list in context. If this fails, shorten the descriptions of fields
// shared by many tools first (src/schemas/index.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import createServer from "../dist/index.js";
import {
	AnalyzeExistingGraphSchema,
	GenerateDifferenceGraphFromTextsSchema,
} from "../dist/schemas/index.js";

const MAX_LIST_BYTES = 200_000;
const MAX_TOOL_BYTES = 15_000;
const MAX_DEPTH = 9;

const bytes = (value) => Buffer.byteLength(JSON.stringify(value));
const depth = (value) =>
	value && typeof value === "object"
		? 1 + Math.max(0, ...Object.values(value).map(depth))
		: 0;

async function listTools(variant) {
	const server = createServer({ config: { apiKey: "" }, variant });
	const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: "size-test", version: "1.0.0" });
	await Promise.all([
		(server.server ?? server).connect(serverSide),
		client.connect(clientSide),
	]);
	const { tools } = await client.listTools();
	await client.close();
	return tools;
}

for (const variant of ["default", "openai", "claude"]) {
	test(`${variant}: the tool list stays small and shallow`, async () => {
		const tools = await listTools(variant);
		assert.ok(tools.length > 30);
		assert.ok(bytes(tools) <= MAX_LIST_BYTES, `tool list is ${bytes(tools)} bytes`);
		for (const tool of tools) {
			assert.ok(bytes(tool) <= MAX_TOOL_BYTES, `${tool.name} is ${bytes(tool)} bytes`);
			const levels = depth(tool.inputSchema);
			assert.ok(levels <= MAX_DEPTH, `${tool.name} nests ${levels} levels`);
		}
	});
}

const contexts = (...items) =>
	GenerateDifferenceGraphFromTextsSchema.safeParse({ contexts: items });

test("the flat slice and the earlier nested one give the same filter", () => {
	const filter = (statementFilter) =>
		AnalyzeExistingGraphSchema.parse({ graphName: "g", statementFilter }).statementFilter;
	assert.deepEqual(filter({ sliceFrom: 0.8 }), { slice: { from: 0.8, to: 1 } });
	assert.deepEqual(filter({ sliceTo: 0.8 }), { slice: { from: 0, to: 0.8 } });
	assert.deepEqual(filter({ slice: { from: 0.8, to: 1 } }), { slice: { from: 0.8, to: 1 } });
	assert.deepEqual(filter({ categories: ["a"] }), { categories: ["a"] });
	for (const statementFilter of [{ sliceTo: 2 }, { slice: 0.8 }, { slice: { from: 2 } }]) {
		assert.equal(
			AnalyzeExistingGraphSchema.safeParse({ graphName: "g", statementFilter }).success,
			false,
			JSON.stringify(statementFilter),
		);
	}
});

test("a comparison context has exactly one source", () => {
	const text = { text: "some text" };
	for (const item of [
		text,
		{ url: "https://example.com" },
		{ graphName: "g" },
		{ graphName: "g", statementFilter: { slice: { from: 0, to: 0.8 } } },
		{ statements: ["a b"], categories: [["x"]], timestamps: ["2026-08-02"] },
	]) {
		assert.equal(contexts(text, item).success, true, JSON.stringify(item));
	}
	for (const item of [
		{},
		{ text: "a", url: "https://example.com" },
		{ text: "a", categories: [["x"]] },
		{ text: "a", statementFilter: { categories: ["x"] } },
		{ graphName: "g", unknown: 1 },
	]) {
		assert.equal(contexts(text, item).success, false, JSON.stringify(item));
	}
	assert.match(contexts(text, { text: "a", graphName: "g" }).error.issues[0].message, /got text, graphName/);
});
