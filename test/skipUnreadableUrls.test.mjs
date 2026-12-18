// One unreadable URL no longer fails a comparison: the tools build the graph
// from the sources that could be read and list the skipped ones first.
// Real handlers, intercepted fetch (no network).
import { test } from "node:test";
import assert from "node:assert/strict";
import { runWithConfig } from "../dist/api/config-store.js";
import { generateMergedGraphFromTextsTool } from "../dist/tools/generateMergedGraphFromTexts.js";
import { generateOverlapGraphFromTextsTool } from "../dist/tools/generateOverlapGraphFromTexts.js";
import { generateDifferenceGraphFromTextsTool } from "../dist/tools/generateDifferenceGraphFromTexts.js";

const PAGE_TEXT =
	"Solar panels turn sunlight into electricity and farms need panels and land for the sunlight they collect.";
const GRAPH = { graph: { graphologyGraph: { nodes: [], edges: [], attributes: {} } }, statements: [] };

function reply(json) {
	return { ok: true, status: 200, json: async () => json, text: async () => JSON.stringify(json) };
}

// URLs containing "bad" cannot be read; "empty" returns a page without text.
async function run(tool, contexts) {
	const originalFetch = globalThis.fetch;
	const compared = [];
	globalThis.fetch = async (url, init) => {
		const target = String(url);
		if (target.includes("/convert/url")) {
			const page = decodeURIComponent(target.split("url=")[1] || "");
			if (page.includes("bad")) return reply({ error: "Not all of your URLs were accessible" });
			if (page.includes("empty")) return reply({ title: "", text: "" });
			return reply({ title: "Solar", text: PAGE_TEXT });
		}
		if (target.includes("/graphsAndStatements")) {
			compared.push(JSON.parse(init.body).contexts);
			return reply(GRAPH);
		}
		throw new Error(`unexpected request: ${target}`);
	};
	try {
		const result = await runWithConfig({ apiBase: "https://api.test", apiKey: "k" }, () =>
			tool.handler({ contexts }),
		);
		return { result, compared };
	} finally {
		globalThis.fetch = originalFetch;
	}
}

const output = (result) => JSON.parse(result.content[0].text);

test("merged graph is built from the readable URLs and lists every unreadable one first", async () => {
	const { result, compared } = await run(generateMergedGraphFromTextsTool, [
		{ url: "https://good.test/a" },
		{ url: "https://bad.test/b" },
		{ url: "https://good.test/c" },
		{ url: "https://bad.test/d" },
	]);
	assert.equal(result.isError, undefined);
	assert.equal(compared[0].length, 2);
	const out = output(result);
	assert.equal(Object.keys(out)[0], "skippedContexts");
	assert.deepEqual(
		out.skippedContexts.sources.map(({ index, url }) => ({ index, url })),
		[
			{ index: 1, url: "https://bad.test/b" },
			{ index: 3, url: "https://bad.test/d" },
		],
	);
	assert.equal(out.skippedContexts.sources[0].reason, "the page could not be fetched or had no readable text");
});

test("a page without text is skipped like an unreadable one", async () => {
	const { result } = await run(generateMergedGraphFromTextsTool, [
		{ url: "https://good.test/a" },
		{ url: "https://empty.test/b" },
	]);
	assert.deepEqual(output(result).skippedContexts.sources, [
		{ index: 1, url: "https://empty.test/b", reason: "no text content" },
	]);
});

test("nothing is added to the result when every source could be read", async () => {
	const { result } = await run(generateMergedGraphFromTextsTool, [
		{ url: "https://good.test/a" },
		{ text: "Nuclear reactors split uranium atoms." },
	]);
	assert.equal("skippedContexts" in output(result), false);
});

test("overlap fails, naming every unreadable URL, when fewer than two sources are left", async () => {
	const { result, compared } = await run(generateOverlapGraphFromTextsTool, [
		{ url: "https://bad.test/a" },
		{ url: "https://good.test/b" },
		{ url: "https://bad.test/c" },
	]);
	assert.equal(result.isError, true);
	assert.equal(compared.length, 0);
	const { error } = output(result);
	assert.match(error, /Only 1 of 3 sources could be read; at least 2 are needed/);
	assert.match(error, /index 0 \(https:\/\/bad\.test\/a\)/);
	assert.match(error, /index 2 \(https:\/\/bad\.test\/c\)/);
});

test("difference fails when the source being checked cannot be read", async () => {
	const { result, compared } = await run(generateDifferenceGraphFromTextsTool, [
		{ url: "https://bad.test/draft" },
		{ url: "https://good.test/a" },
		{ url: "https://good.test/b" },
	]);
	assert.equal(result.isError, true);
	assert.equal(compared.length, 0);
	assert.match(output(result).error, /The first source, the one being checked, could not be read \(https:\/\/bad\.test\/draft\)/);
});

test("difference keeps the first source first and skips an unreadable reference", async () => {
	const { result, compared } = await run(generateDifferenceGraphFromTextsTool, [
		{ text: "My draft about solar farms." },
		{ url: "https://bad.test/a" },
		{ url: "https://good.test/b" },
	]);
	assert.equal(result.isError, undefined);
	assert.deepEqual(compared[0].map((context) => context.text), ["My draft about solar farms.", PAGE_TEXT]);
	assert.deepEqual(output(result).skippedContexts.sources.map(({ index }) => index), [1]);
});
