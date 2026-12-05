// modifyAnalyzedText 'aiExtractEntitiesOnly' on generate/create_knowledge_graph:
// the caller's statements are kept and the app's 'entity markup' query type
// marks the entities. Driven through the real handlers with an intercepted
// fetch (no network).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { runWithConfig } from "../dist/api/config-store.js";
import { generateKnowledgeGraphTool } from "../dist/tools/generateKnowledgeGraph.js";
import { createKnowledgeGraphTool } from "../dist/tools/createKnowledgeGraph.js";
import { takeMarkedStatements, addEntityForms } from "../dist/utils/aiKnowledgeGraph.js";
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
const MARKED = [
	"The [[coupon]] is offered in the [[cancel dialog]].",
	"[[Staging]] runs on [[Hetzner]].",
	"Nothing to see here.",
];

function fakeResponse(json) {
	return { ok: true, status: 200, json: async () => json, text: async () => JSON.stringify(json) };
}

// `answer` is the app's reply to each /aiAdvice call, or a function of its body.
async function run(tool, schema, params, answer) {
	const originalFetch = globalThis.fetch;
	const calls = [];
	globalThis.fetch = async (url, init) => {
		const entry = { url: String(url), body: init?.body ? JSON.parse(init.body) : undefined };
		calls.push(entry);
		if (entry.url.includes("/aiAdvice")) {
			return fakeResponse(typeof answer === "function" ? answer(entry.body) : answer);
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

describe("takeMarkedStatements", () => {
	test("takes a statement only when it is the caller's own plus brackets", () => {
		const { statements, unchanged } = takeMarkedStatements(STATEMENTS, {
			statements: [MARKED[0], "Staging runs on [[Hetzner]] in Germany.", MARKED[2]],
			entityMarking: { unchanged: [{ index: 2, reason: "not returned by the model" }] },
		});
		assert.deepEqual(statements, [MARKED[0], STATEMENTS[1], STATEMENTS[2]]);
		assert.deepEqual(unchanged, [
			{ index: 1, reason: "not returned as sent" },
			{ index: 2, reason: "not returned by the model" },
		]);
	});

	test("a reply with another number of statements changes nothing", () => {
		const { statements, unchanged } = takeMarkedStatements(STATEMENTS, { statements: MARKED.slice(0, 2) });
		assert.deepEqual(statements, STATEMENTS);
		assert.equal(unchanged.length, 3);
	});
});

describe("addEntityForms", () => {
	test("keeps the first replacement of a word and ignores what is not a pair", () => {
		const forms = {};
		addEntityForms(forms, { москве: "[[москва]]" });
		addEntityForms(forms, { москве: "[[москов]]", interviews: "[[interview]]", bad: 1 });
		addEntityForms(forms, ["x"]);
		addEntityForms(forms, undefined);
		assert.deepEqual(forms, { москве: "[[москва]]", interviews: "[[interview]]" });
	});
});

describe("create_knowledge_graph with aiExtractEntitiesOnly", () => {
	test("saves the forms of an entity as the synonyms of the graph", async () => {
		const { calls, output } = await run(
			createKnowledgeGraphTool,
			CreateGraphSchema,
			{
				graphName: "forms",
				statements: ["We ran interviews in Москве.", "One interview was in Москва."],
				modifyAnalyzedText: "aiExtractEntitiesOnly",
				context: "test",
			},
			{
				statements: ["We ran [[interviews]] in [[Москве]].", "One [[interview]] was in [[Москва]]."],
				synonyms: { interviews: "[[interview]]", москве: "[[москва]]" },
			},
		);
		const [graph] = graphCalls(calls);
		assert.deepEqual(graph.body.contextSettings, {
			...WIKILINKS_ONLY,
			synonyms: JSON.stringify({ interviews: "[[interview]]", москве: "[[москва]]" }),
		});
		assert.equal(output.entityMarking.mergedForms, 2);
	});

	test("sends no synonyms when the app found no forms", async () => {
		const { calls, output } = await run(
			createKnowledgeGraphTool,
			CreateGraphSchema,
			{ graphName: "forms", statements: STATEMENTS, modifyAnalyzedText: "aiExtractEntitiesOnly", context: "test" },
			{ statements: MARKED, synonyms: {} },
		);
		assert.deepEqual(graphCalls(calls)[0].body.contextSettings, WIKILINKS_ONLY);
		assert.equal(output.entityMarking.mergedForms, 0);
	});

	test("keeps the statements with their categories and timestamps, marked by the app", async () => {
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
			{ statements: MARKED, entityMarking: { unchanged: [{ index: 2, reason: "no entity marked" }] } },
		);
		assert.equal(result.isError, undefined);

		const [ai] = aiCalls(calls);
		assert.equal(ai.body.aiQueryType, "entity markup");
		assert.equal(ai.body.saveToGraphAndRedirect, false);
		assert.deepEqual(ai.body.statements, STATEMENTS);
		assert.equal(ai.body.prompt, undefined);
		assert.equal(ai.body.systemPrompt, "product features");
		assert.equal(ai.body.modelToUse, "claude-opus-5-5");

		const [graph] = graphCalls(calls);
		assert.equal(new URL(graph.url).searchParams.get("doNotSave"), "false");
		assert.deepEqual(graph.body.statements, MARKED);
		assert.deepEqual(graph.body.categories, [["billing"], ["infrastructure"], []]);
		assert.deepEqual(graph.body.timestamps, ["2026-11-28", "2026-11-11", ""]);
		assert.deepEqual(graph.body.contextSettings, WIKILINKS_ONLY);
		assert.equal(graph.body.contextType, "WIKILINKS");
		assert.equal(graph.body.modifyAnalyzedText, undefined, "no entity detection on top");
		assert.deepEqual(output.entityMarking, {
			statements: 3,
			marked: 2,
			unchanged: [{ index: 2, reason: "no entity marked" }],
			mergedForms: 0,
		});
	});

	test("an AI error, no entity at all, or a server without the query type saves nothing", async () => {
		const answers = [
			{ error: "quota" },
			{ error: "The AI model marked no entities in your text.", errorCode: "no_entities" },
			{ choices: [{ message: { content: "some text" } }] },
		];
		for (const answer of answers) {
			const { result, calls } = await run(
				createKnowledgeGraphTool,
				CreateGraphSchema,
				{ graphName: "chats", statements: STATEMENTS.slice(0, 1), modifyAnalyzedText: "aiExtractEntitiesOnly", context: "test" },
				answer,
			);
			assert.equal(result.isError, true);
			assert.equal(graphCalls(calls).length, 0);
		}
	});
});

describe("generate_knowledge_graph with aiExtractEntitiesOnly", () => {
	test("a text is sent as text, and the statements the app made of it are the result", async () => {
		const { calls, output } = await run(
			generateKnowledgeGraphTool,
			GenerateGraphSchema,
			{ text: "Staging runs on Hetzner.\n\nThe coupon is in the cancel dialog.", modifyAnalyzedText: "aiExtractEntitiesOnly", context: "test" },
			{
				statements: ["[[Staging]] runs on [[Hetzner]].", "The [[coupon]] is in the", "[[cancel dialog]]."],
				entityMarking: { unchanged: [] },
			},
		);
		const [ai] = aiCalls(calls);
		assert.deepEqual(ai.body.prompt, [
			{ role: "user", content: "Staging runs on Hetzner.\nThe coupon is in the cancel dialog." },
		]);
		assert.equal(ai.body.statements, undefined);
		assert.equal("systemPrompt" in ai.body, false);
		const [graph] = graphCalls(calls);
		assert.equal(new URL(graph.url).searchParams.get("doNotSave"), "true");
		assert.equal(graph.body.statements.length, 3);
		assert.equal(output.entityMarking.marked, 3);
	});

	test("many statements go in several requests, keep their order, and a part without entities is kept", async () => {
		const statements = Array.from({ length: 30 }, (_, i) =>
			i < 17 ? `Item ${i} is about Hetzner. ${"x".repeat(700)}` : `Item ${i} is plain. ${"x".repeat(700)}`,
		);
		const { calls, output } = await run(
			generateKnowledgeGraphTool,
			GenerateGraphSchema,
			{ statements, modifyAnalyzedText: "aiExtractEntitiesOnly", context: "test" },
			(body) =>
				body.statements.some((s) => s.includes("Hetzner"))
					? { statements: body.statements.map((s) => s.replace("Hetzner", "[[Hetzner]]")), entityMarking: { unchanged: [] } }
					: { error: "The AI model marked no entities in your text.", errorCode: "no_entities" },
		);
		assert.equal(aiCalls(calls).length, 2);
		const [graph] = graphCalls(calls);
		assert.deepEqual(graph.body.statements, statements.map((s) => s.replace("Hetzner", "[[Hetzner]]")));
		assert.equal(output.entityMarking.marked, 17);
		assert.equal(output.entityMarking.unchanged[0].index, 17);
	});
});
