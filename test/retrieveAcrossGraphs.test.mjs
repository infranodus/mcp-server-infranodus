// retrieve_from_knowledge_base over one graph, named graphs or graphs the app
// picks (infranodus-app routes/retrieveAcrossGraphs.js), and
// memory_get_relations naming the graph of each statement, through the real
// handlers and an intercepted fetch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runWithConfig } from "../dist/api/config-store.js";
import { retrieveContextForPromptFromGraphTool as retrieve } from "../dist/tools/retrieveContextForPromptFromGraph.js";
import { getMemoryTool } from "../dist/tools/getMemory.js";
import { listGraphsTool } from "../dist/tools/listGraphs.js";
import { searchExistingGraphsTool } from "../dist/tools/searchGraphs.js";
import { RetrieveContextForPromptFromGraphSchema as Schema, getMemorySchema } from "../dist/schemas/index.js";

function withFetch(answer, fn) {
	return async () => {
		const originalFetch = globalThis.fetch;
		const calls = [];
		globalThis.fetch = async (url, init) => {
			const [path, query] = String(url).replace("https://api.test", "").split("?");
			calls.push({ path, query: new URLSearchParams(query || ""), body: JSON.parse(init.body) });
			const json = typeof answer === "function" ? answer(path) : answer;
			return { ok: true, status: 200, json: async () => json, text: async () => JSON.stringify(json) };
		};
		try {
			await fn(calls);
		} finally {
			globalThis.fetch = originalFetch;
		}
	};
}
const run = (tool, params) =>
	runWithConfig({ apiBase: "https://api.test", apiKey: "k" }, () => tool.handler(params));
const payload = (result) => JSON.parse(result.content[0].text);

const ACROSS = {
	prompt: "how does recall work?",
	concepts: ["recall"],
	graphs: [
		{ graphName: "notes", matchedConcepts: ["recall"], statementsReturned: 1, retrievedTopics: [], gapsOfRetrievedTopics: [], graphSummary: "long" },
		{ graphName: "broken", error: "Graph not found" },
	],
	statements: [
		{ content: "s1", graphName: "notes", topicName: "Agent memory", rankInGraph: 1, matchLevel: "relation", scoreType: "graph", similarityScore: 1 },
	],
};

test(
	"acrossGraphs: one call to /retrieveAcrossGraphs; statements say their graph, place and score type; no per-graph summary",
	withFetch(ACROSS, async (calls) => {
		const out = payload(await run(retrieve, Schema.parse({ prompt: "how does recall work?", acrossGraphs: true, maxGraphs: 5 })));
		assert.equal(calls.length, 1);
		assert.equal(calls[0].path, "/retrieveAcrossGraphs");
		assert.deepEqual(
			{ acrossGraphs: calls[0].body.acrossGraphs, maxGraphs: calls[0].body.maxGraphs, graphNames: calls[0].body.graphNames },
			{ acrossGraphs: true, maxGraphs: 5, graphNames: undefined },
		);
		assert.deepEqual(
			{ ...out.retrievedStatements[0], categories: undefined, topStatementCommunity: undefined, topStatementOfCommunity: undefined },
			{ content: "s1", graphName: "notes", topicName: "Agent memory", rankInGraph: 1, matchLevel: "relation", scoreType: "graph", similarityScore: 1, categories: undefined, topStatementCommunity: undefined, topStatementOfCommunity: undefined },
		);
		assert.equal(out.graphs[0].graphSummary, undefined);
		assert.equal(calls[0].body.aiTopics, "false", "topics named by their words: no AI request per graph");
		assert.equal(calls[0].query.get("includeGraphSummary"), "false");
		assert.equal(out.graphs[1].error, "Graph not found");
		assert.deepEqual(out.concepts, ["recall"]);
	}),
);

test(
	"graphNames: only those graphs, sent as named; compact statements keep their graph and topic",
	withFetch(ACROSS, async (calls) => {
		const out = payload(await run(retrieve, Schema.parse({ prompt: "x", graphNames: ["notes", "plans"], compactStatements: true })));
		assert.deepEqual(calls[0].body.graphNames, ["notes", "plans"]);
		assert.equal(calls[0].body.acrossGraphs, undefined);
		assert.deepEqual(out.retrievedStatements, [{ content: "s1", graphName: "notes", topicName: "Agent memory" }]);
	}),
);

test(
	"graphName: the single-graph call as before, with how each statement was found",
	withFetch({ statements: [{ content: "s1", matchLevel: "similarity", scoreType: "similarity", similarityScore: 0.6 }] }, async (calls) => {
		const out = payload(await run(retrieve, Schema.parse({ prompt: "x", graphName: "notes" })));
		assert.equal(calls[0].path, "/graphAndAdvice");
		assert.equal(calls[0].body.name, "notes");
		assert.equal(out.retrievedStatements[0].scoreType, "similarity");
		assert.equal(out.retrievedStatements[0].matchLevel, "similarity");
	}),
);

test(
	"exactly one way to say where to look: none or two is an error and nothing is called",
	withFetch({}, async (calls) => {
		for (const params of [{ prompt: "x" }, { prompt: "x", graphName: "a", acrossGraphs: true }, { prompt: "x", graphName: "a", graphNames: ["b", "c"] }]) {
			const result = await run(retrieve, Schema.parse(params));
			assert.equal(result.isError, true);
			assert.match(result.content[0].text, /exactly one of: graphName/);
		}
		assert.equal(calls.length, 0);
	}),
);

test(
	"userName or statementFilter with several graphs is an error, not silently dropped",
	withFetch({}, async (calls) => {
		for (const extra of [{ userName: "someone" }, { statementFilter: { categories: ["a"] } }]) {
			const result = await run(retrieve, Schema.parse({ prompt: "x", acrossGraphs: true, ...extra }));
			assert.equal(result.isError, true);
			assert.match(result.content[0].text, /work only with graphName/);
		}
		assert.equal(calls.length, 0);
	}),
);

test("graphNames takes 2 to 10 graphs, maxGraphs at most 10", () => {
	assert.equal(Schema.safeParse({ prompt: "x", graphNames: ["a"] }).success, false);
	assert.equal(Schema.safeParse({ prompt: "x", graphNames: Array(11).fill("a") }).success, false);
	assert.equal(Schema.safeParse({ prompt: "x", acrossGraphs: true, maxGraphs: 11 }).success, false);
});

test(
	"memory_get_relations without a scope names the graph of each statement when the search does",
	withFetch({ entriesAdded: { ids: ["1", "2"], texts: ["a [[x]]", "b [[x]]"], graphNames: ["notes", null] }, userName: "u" }, async () => {
		const out = payload(await run(getMemoryTool, getMemorySchema.parse({ entityName: "x" })));
		assert.deepEqual(out.statements, [
			{ content: "a [[x]]", graphName: "notes" },
			{ content: "b [[x]]", graphName: null },
		]);
	}),
);

test(
	"memory_get_relations keeps plain texts from a search that does not name graphs",
	withFetch({ entriesAdded: { ids: ["1"], texts: ["a [[x]]"] }, userName: "u" }, async () => {
		const out = payload(await run(getMemoryTool, getMemorySchema.parse({ entityName: "x" })));
		assert.deepEqual(out.statements, ["a [[x]]"]);
	}),
);

test("the descriptions send cross-graph questions to the retrieval, not to list_graphs", () => {
	assert.match(retrieve.definition.description, /exactly one of: graphName — the graph you know holds the answer \(most precise; prefer it\)/);
	assert.match(retrieve.definition.description, /acrossGraphs: true — when you don't know which graph, instead of calling list_graphs and opening graphs one by one/);
	assert.match(listGraphsTool.definition.description, /Not for finding what the user knows.*acrossGraphs: true/);
	assert.match(searchExistingGraphsTool.definition.description, /do not open the graphs it returns one by one.*graphNames/);
	assert.match(getMemoryTool.definition.description, /names the graph of each/);
});
