// retrieve_from_knowledge_base passes on the map around the answer that the
// app's /graphAndAdvice returns with a prompt (infranodus-app
// lib/retrievedTopics.js): the topic of each statement, the retrieved topics
// and the gaps touching them; and the descriptions that send cross-graph
// questions to get_graph_around_term.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runWithConfig } from "../dist/api/config-store.js";
import { retrieveContextForPromptFromGraphTool } from "../dist/tools/retrieveContextForPromptFromGraph.js";
import { listGraphsTool } from "../dist/tools/listGraphs.js";
import { searchExistingGraphsTool } from "../dist/tools/searchGraphs.js";
import { getMemoryTool } from "../dist/tools/getMemory.js";
import { RetrieveContextForPromptFromGraphSchema } from "../dist/schemas/index.js";

function withAnswer(json, fn) {
	return async () => {
		const originalFetch = globalThis.fetch;
		const calls = [];
		globalThis.fetch = async (url, init) => {
			calls.push({ path: String(url).replace("https://api.test", "").split("?")[0], body: JSON.parse(init.body) });
			return { ok: true, status: 200, json: async () => json, text: async () => JSON.stringify(json) };
		};
		try {
			await fn(calls);
		} finally {
			globalThis.fetch = originalFetch;
		}
	};
}

const run = (params) =>
	runWithConfig({ apiBase: "https://api.test", apiKey: "k" }, () =>
		retrieveContextForPromptFromGraphTool.handler(RetrieveContextForPromptFromGraphSchema.parse(params)),
	);
const payload = (result) => JSON.parse(result.content[0].text);

const gap = {
	from: { community: "0", topic: "Agent memory", concepts: ["memory", "recall"] },
	to: { community: "2", topic: "pricing quota plan", concepts: ["pricing"] },
	touches: ["Agent memory"],
};
const ANSWER = {
	statements: [
		{ content: "s1", topStatementCommunity: "0", topicName: "Agent memory", similarityScore: 0.6 },
		{ content: "s2", topStatementCommunity: "7", similarityScore: 0.3 },
	],
	retrievedTopics: [{ community: "0", name: "Agent memory", statements: 1 }],
	gapsOfRetrievedTopics: [gap],
	graphSummary: "summary",
};

test(
	"each statement names its topic, and the retrieved topics and their gaps come back",
	withAnswer(ANSWER, async (calls) => {
		const out = payload(await run({ graphName: "notes", prompt: "how does recall work?" }));
		assert.equal(calls[0].path, "/graphAndAdvice");
		assert.equal(out.retrievedStatements[0].topicName, "Agent memory");
		assert.equal(out.retrievedStatements[0].topStatementCommunity, "0");
		assert.ok(!("topicName" in out.retrievedStatements[1]), "no name when the app gives none");
		assert.deepEqual(out.retrievedTopics, ANSWER.retrievedTopics);
		assert.deepEqual(out.gapsOfRetrievedTopics, [gap]);
	}),
);

test(
	"compact statements keep the topic name",
	withAnswer(ANSWER, async () => {
		const out = payload(await run({ graphName: "notes", prompt: "how does recall work?", compactStatements: true }));
		assert.deepEqual(out.retrievedStatements, [{ content: "s1", topicName: "Agent memory" }, { content: "s2" }]);
	}),
);

test(
	"an answer without the map adds no empty fields",
	withAnswer({ statements: [{ content: "s1" }] }, async () => {
		const out = payload(await run({ graphName: "notes", prompt: "x" }));
		assert.ok(!("retrievedTopics" in out));
		assert.ok(!("gapsOfRetrievedTopics" in out));
	}),
);

test("list_graphs and search send cross-graph questions to get_graph_around_term", () => {
	assert.match(listGraphsTool.definition.description, /Not for finding what the user knows about a subject.*get_graph_around_term/);
	assert.match(searchExistingGraphsTool.definition.description, /get_graph_around_term.*do not open the graphs this returns one by one/);
	assert.match(getMemoryTool.definition.description, /every graph in the account, not only memory graphs/);
	assert.match(retrieveContextForPromptFromGraphTool.definition.description, /retrievedTopics.*gapsOfRetrievedTopics/);
});
