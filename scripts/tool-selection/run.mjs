// Compares how well a model picks tools and arguments from two or more tool
// lists. Uses the local `claude` CLI (its login and quota), one short session
// per case, with no other tools, settings or MCP servers.
//
//   node scripts/tool-selection/run.mjs snapshot <file> [variant]   save this build's tool list
//   node scripts/tool-selection/run.mjs compare <file>...           run the cases on each list
//
// TRIALS (2), MODEL (sonnet), CONCURRENCY (6), ONLY (comma-separated case ids)
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cases, oneSourceEach } from "./cases.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const [mode, ...files] = process.argv.slice(2);

async function snapshot(file, variant = "default") {
	const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
	const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
	const { default: createServer } = await import("../../dist/index.js");
	const server = createServer({ config: { apiKey: "" }, variant });
	const [a, b] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: "snapshot", version: "1.0.0" });
	await Promise.all([(server.server ?? server).connect(a), client.connect(b)]);
	const { tools } = await client.listTools();
	fs.writeFileSync(file, JSON.stringify({ tools, instructions: client.getInstructions() }));
	console.log(`${file}: ${tools.length} tools, ${Buffer.byteLength(JSON.stringify(tools))} bytes`);
}

function runCase(testCase, toolsFile) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tool-selection-"));
	const callsFile = path.join(dir, "calls.jsonl");
	const config = {
		mcpServers: {
			infranodus: {
				command: process.execPath,
				args: [path.join(here, "stub-server.mjs")],
				env: { TOOLS_FILE: path.resolve(toolsFile), CALLS_FILE: callsFile },
			},
		},
	};
	const args = [
		"-p", testCase.prompt,
		"--model", process.env.MODEL ?? "sonnet",
		"--mcp-config", JSON.stringify(config), "--strict-mcp-config",
		"--allowedTools", "mcp__infranodus",
		"--tools", "",
		"--setting-sources", "",
		"--disable-slash-commands",
		"--no-session-persistence",
		"--max-turns", "6",
	];
	// Tools are loaded up front, so the model sees every schema.
	const env = { ...process.env, ENABLE_TOOL_SEARCH: "false" };
	return new Promise((resolve) => {
		const child = execFile("claude", args, { cwd: dir, timeout: 240_000, env }, (error, stdout, stderr) => {
			const calls = fs.existsSync(callsFile)
				? fs.readFileSync(callsFile, "utf8").trim().split("\n").map((line) => JSON.parse(line))
				: [];
			fs.rmSync(dir, { recursive: true, force: true });
			const failed = error && !calls.length;
			resolve({
				calls,
				reply: stdout.trim(),
				error: failed ? (stderr || stdout || error.message).slice(0, 300) : undefined,
			});
		});
		child.stdin.end();
	});
}

function score(testCase, { calls, reply, error }) {
	if (error) return { pass: false, why: `run failed: ${error}` };
	const first = calls.find((c) => testCase.tools.includes(c.tool));
	if (!first) {
		const called = calls.map((c) => c.tool).join(", ");
		return { pass: false, why: called ? `called ${called}` : `no call: ${reply.slice(0, 200)}` };
	}
	if (!first.valid) return { pass: false, why: `${first.tool}: ${first.errors}`, args: first.args };
	if (!oneSourceEach(first.args))
		return { pass: false, why: "a context without exactly one source", args: first.args };
	let verdict;
	try {
		verdict = testCase.check ? testCase.check(first.args, first.tool) : true;
	} catch (e) {
		verdict = e.message;
	}
	return verdict === true
		? { pass: true }
		: { pass: false, why: `${first.tool}: ${verdict}`, args: first.args };
}

async function compare() {
	const trials = Number(process.env.TRIALS ?? 2);
	const only = process.env.ONLY?.split(",");
	const selected = cases.filter((c) => !only || only.includes(c.id));
	const jobs = selected.flatMap((testCase) =>
		files.flatMap((file) => Array.from({ length: trials }, () => ({ testCase, file }))),
	);
	const results = [];
	let next = 0;
	const worker = async () => {
		while (next < jobs.length) {
			const { testCase, file } = jobs[next++];
			const run = await runCase(testCase, file);
			results.push({ id: testCase.id, file, ...score(testCase, run) });
		}
	};
	await Promise.all(Array.from({ length: Number(process.env.CONCURRENCY ?? 6) }, worker));

	const passed = (list) => list.filter((r) => r.pass).length;
	for (const { id } of selected) {
		const counts = files.map((file) => `${passed(results.filter((r) => r.id === id && r.file === file))}/${trials}`);
		console.log(id.padEnd(20), counts.join("   "));
	}
	for (const file of files) {
		const mine = results.filter((r) => r.file === file);
		console.log(`\n${file}: ${passed(mine)}/${mine.length} passed`);
		for (const r of mine.filter((x) => !x.pass))
			console.log(`  ${r.id}: ${r.why}${r.args ? ` ${JSON.stringify(r.args).slice(0, 500)}` : ""}`);
	}
}

if (mode === "snapshot" && files.length) {
	await snapshot(...files);
	process.exit(0);
} else if (mode === "compare" && files.length) {
	await compare();
} else {
	console.log("usage: run.mjs snapshot <file> [variant] | compare <file>...");
}
