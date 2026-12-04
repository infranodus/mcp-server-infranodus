// modifyAnalyzedText 'aiExtractEntitiesOnly' on generate/create_knowledge_graph:
// the caller's statements are kept and an AI model only marks the entities.
// Driven through the real handlers with an intercepted fetch (no network).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { runWithConfig } from "../dist/api/config-store.js";
import { generateKnowledgeGraphTool } from "../dist/tools/generateKnowledgeGraph.js";
import { createKnowledgeGraphTool } from "../dist/tools/createKnowledgeGraph.js";
import {
	MARK_ENTITIES_INSTRUCTIONS,
	mergeMarkedStatements,
	numberStatements,
} from "../dist/utils/aiKnowledgeGraph.js";
import { GenerateGraphSchema, CreateGraphSchema } from "../dist/schemas/index.js";

const WIKILINKS_ONLY = {
	doubleSquarebracketsProcessing: "PROCESS_AS_HASHTAGS_IGNORE_THE_REST",
	partOfSpeechToProcess: "HASHTAGS_ONLY",
};
const GRAPH = {
	statements: [],
	graph: { graphologyGraph: { attributes: { top_clusters: [], gaps: [] }, nodes: [], edges: [] } },
};
const STATEMENTS = [
	"The coupon is offered in the cancel dialog.",
	"Staging runs on Hetzner.",
	"Nothing to see here.",
];

function fakeResponse(json) {
	return { ok: true, status: 200, json: async () => json, text: async () => JSON.stringify(json) };
}

async function run(tool, schema, params, answers) {
	const originalFetch = globalThis.fetch;
	const calls = [];
	let aiCall = 0;
	globalThis.fetch = async (url, init) => {
		const entry = { url: String(url), body: init?.body ? JSON.parse(init.body) : undefined };
		calls.push(entry);
		if (entry.url.includes("/aiAdvice")) {
			const answer = answers[Math.min(aiCall++, answers.length - 1)];
			return fakeResponse(
				answer.error ? { error: answer.error } : { choices: [{ message: { content: answer } }] },
			);
		}
		if (entry.url.includes("/graphAndStatements")) return fakeResponse(GRAPH);
		throw new Error(`unexpected request: ${entry.url}`);
	};
	try {
		const result = await runWithConfig({ apiBase: "https://api.test", apiKey: "k" }, () =>
			tool.handler(schema.parse(params)),
		);
		return { result, calls, output: result.isError ? undefined : JSON.parse(result.content[0].text) };
	} finally {
		globalThis.fetch = originalFetch;
	}
}
const aiCalls = (calls) => calls.filter((c) => c.url.includes("/aiAdvice"));
const graphCalls = (calls) => calls.filter((c) => c.url.includes("/graphAndStatements"));

describe("mergeMarkedStatements", () => {
	test("takes a line only when it is the statement plus brackets", () => {
		const { statements, unchanged } = mergeMarkedStatements(STATEMENTS, [
			"```",
			"1| The [[coupon]] is offered in the [[cancel dialog]].",
			"2| Staging runs on [[Hetzner]] in Germany.",
			"3| Nothing to see here.",
			"4| An invented [[statement]].",
			"```",
		]);
		assert.deepEqual(statements, [
			"The [[coupon]] is offered in the [[cancel dialog]].",
			STATEMENTS[1],
			STATEMENTS[2],
		]);
		assert.deepEqual(unchanged, [
			{ index: 1, reason: "the model changed the text" },
			{ index: 2, reason: "no entity marked" },
		]);
	});

	test("a line the model dropped, or returned twice, never moves the others", () => {
		const { statements, unchanged } = mergeMarkedStatements(STATEMENTS, [
			"2| Staging runs on [[Hetzner]].",
			"2| [[Staging]] runs on Hetzner.",
		]);
		assert.deepEqual(statements, [STATEMENTS[0], "Staging runs on [[Hetzner]].", STATEMENTS[2]]);
		assert.deepEqual(unchanged.map((u) => u.reason), ["not returned by the model", "not returned by the model"]);
	});

	test("brackets already in a statement are kept, and one that would pass 1000 characters stays as sent", () => {
		const long = `${"word ".repeat(198)}Hetzner`; // 997 characters, 1001 with the brackets
		const { statements, unchanged } = mergeMarkedStatements(
			["[[Staging]] runs on Hetzner.", long],
			["1| [[Staging]] runs on [[Hetzner]].", `2| ${long.replace("Hetzner", "[[Hetzner]]")}`],
		);
		assert.equal(statements[0], "[[Staging]] runs on [[Hetzner]].");
		assert.equal(statements[1], long);
		assert.match(unchanged[0].reason, /over 1000 characters/);
	});

	test("numberStatements puts each statement on one numbered line", () => {
		assert.equal(numberStatements(["a\n b", "c"], 4), "5| a b\n6| c");
	});
});

describe("create_knowledge_graph with aiExtractEntitiesOnly", () => {
	test("keeps the statements with their categories and timestamps, marked by the AI", async () => {
		const { result, calls, output } = await run(
			createKnowledgeGraphTool,
			CreateGraphSchema,
			{
				graphName: "chats",
				statements: STATEMENTS,
				categories: [["billing"], ["infrastructure"], []],
				timestamps: ["2026-11-28", "2026-11-11", ""],
				modifyAnalyzedText: "aiExtractEntitiesOnly",
				instructions: " product features ",
				context: "test",
			},
			["1| The [[coupon]] is offered in the [[cancel dialog]].\n2| [[Staging]] runs on [[Hetzner]].\n3| Nothing to see here."],
		);
		assert.equal(result.isError, undefined);

		const [ai] = aiCalls(calls);
		assert.equal(ai.body.aiQueryType, "entity graph");
		assert.equal(ai.body.saveToGraphAndRedirect, false);
		assert.equal(ai.body.systemPrompt, `${MARK_ENTITIES_INSTRUCTIONS}\n\nWhich entities to mark: product features`);
		assert.equal(ai.body.prompt[0].content, numberStatements(STATEMENTS));

		const [graph] = graphCalls(calls);
		assert.equal(new URL(graph.url).searchParams.get("doNotSave"), "false");
		assert.deepEqual(graph.body.statements, [
			"The [[coupon]] is offered in the [[cancel dialog]].",
			"[[Staging]] runs on [[Hetzner]].",
			"Nothing to see here.",
		]);
		assert.deepEqual(graph.body.categories, [["billing"], ["infrastructure"], []]);
		assert.deepEqual(graph.body.timestamps, ["2026-11-28", "2026-11-11", ""]);
		assert.deepEqual(graph.body.contextSettings, WIKILINKS_ONLY);
		assert.equal(graph.body.contextType, "WIKILINKS");
		assert.equal(graph.body.modifyAnalyzedText, undefined, "no entity detection on top");
		assert.deepEqual(output.entityMarking, {
			statements: 3,
			marked: 2,
			unchanged: [{ index: 2, reason: "no entity marked" }],
		});
	});

	test("an AI error or an answer without any entity saves nothing", async () => {
		for (const answers of [[{ error: "quota" }], ["1| The coupon is offered in the cancel dialog."]]) {
			const { result, calls } = await run(
				createKnowledgeGraphTool,
				CreateGraphSchema,
				{ graphName: "chats", statements: STATEMENTS.slice(0, 1), modifyAnalyzedText: "aiExtractEntitiesOnly", context: "test" },
				answers,
			);
			assert.equal(result.isError, true);
			assert.equal(graphCalls(calls).length, 0);
		}
	});
});

describe("generate_knowledge_graph with aiExtractEntitiesOnly", () => {
	test("a text is marked line by line and nothing is saved", async () => {
		const { calls, output } = await run(
			generateKnowledgeGraphTool,
			GenerateGraphSchema,
			{ text: "Staging runs on Hetzner.\n\nThe coupon is in the cancel dialog.", modifyAnalyzedText: "aiExtractEntitiesOnly", context: "test" },
			["1| [[Staging]] runs on [[Hetzner]].\n2| The [[coupon]] is in the [[cancel dialog]]."],
		);
		const [ai] = aiCalls(calls);
		assert.equal(ai.body.systemPrompt, MARK_ENTITIES_INSTRUCTIONS);
		assert.equal(ai.body.modelToUse, "claude-opus-5-5");
		const [graph] = graphCalls(calls);
		assert.equal(new URL(graph.url).searchParams.get("doNotSave"), "true");
		assert.deepEqual(graph.body.statements, [
			"[[Staging]] runs on [[Hetzner]].",
			"The [[coupon]] is in the [[cancel dialog]].",
		]);
		assert.equal(output.entityMarking.marked, 2);
	});

	test("many statements go in several calls, each numbered from 1, and keep their order", async () => {
		const statements = Array.from({ length: 30 }, (_, i) => `Item ${i} is about Hetzner. ${"x".repeat(700)}`);
		const mark = (batch) => batch.map((s, i) => `${i + 1}| ${s.replace("Hetzner", "[[Hetzner]]")}`).join("\n");
		const originalFetch = globalThis.fetch;
		const calls = [];
		globalThis.fetch = async (url, init) => {
			const body = init?.body ? JSON.parse(init.body) : undefined;
			calls.push({ url: String(url), body });
			if (String(url).includes("/aiAdvice")) {
				const sent = body.prompt[0].content.split("\n").map((line) => line.replace(/^\d+\| /, ""));
				return fakeResponse({ choices: [{ message: { content: mark(sent) } }] });
			}
			return fakeResponse(GRAPH);
		};
		try {
			await runWithConfig({ apiBase: "https://api.test", apiKey: "k" }, () =>
				generateKnowledgeGraphTool.handler(
					GenerateGraphSchema.parse({ statements, modifyAnalyzedText: "aiExtractEntitiesOnly", context: "test" }),
				),
			);
		} finally {
			globalThis.fetch = originalFetch;
		}
		assert.ok(aiCalls(calls).length > 1, "more than one AI call");
		for (const ai of aiCalls(calls)) assert.match(ai.body.prompt[0].content, /^1\| /);
		const [graph] = graphCalls(calls);
		assert.deepEqual(graph.body.statements, statements.map((s) => s.replace("Hetzner", "[[Hetzner]]")));
	});
});
