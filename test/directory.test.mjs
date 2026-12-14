// Run with: npm test  (builds to dist/ first, then node --test)
//
// The directory variants (/openai, /claude) must not carry a tool, step or
// instruction that takes the conversation for the service on the model's own
// initiative. /mcp (default) stays as it is.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
	aboutTextForVariant,
	definitionForVariant,
	instructionsForVariant,
} from "../dist/directory.js";
import { serverInstructions } from "../dist/instructions.js";
import { optimizeReasoningTool } from "../dist/tools/optimizeReasoning.js";
import { addProjectLearningsTool } from "../dist/tools/addProjectLearnings.js";
import { addMemoryTool } from "../dist/tools/addMemory.js";
import { submitWorkflowFeedbackTool } from "../dist/tools/submitWorkflowFeedback.js";
import { aboutResource } from "../dist/resources/about.js";

const BRAND = "InfraNodus";
const served = (tool, variant) =>
	definitionForVariant(tool.name, tool.definition, variant, BRAND);

test("default variant: definitions and instructions are unchanged", () => {
	for (const tool of [
		optimizeReasoningTool,
		addProjectLearningsTool,
		addMemoryTool,
		submitWorkflowFeedbackTool,
	]) {
		assert.equal(served(tool, "default"), tool.definition);
	}
	assert.equal(
		instructionsForVariant(serverInstructions, "default", true),
		serverInstructions,
	);
	assert.match(serverInstructions, /WORKFLOW FEEDBACK: After a workflow/);
});

for (const variant of ["openai", "claude"]) {
	test(`${variant}: optimize_reasoning takes a summary, not the conversation`, () => {
		const def = served(optimizeReasoningTool, variant);
		assert.match(def.description, /summary of the key points/);
		assert.match(def.inputSchema.text.description, /do not paste the full conversation/);
		assert.doesNotMatch(def.inputSchema.text.description, /running dialogue/);
	});

	test(`${variant}: learnings and memory are saved only on request`, () => {
		const learnings = served(addProjectLearningsTool, variant).description;
		assert.match(learnings, /only when the user asks/);
		assert.doesNotMatch(learnings, /at the end, not after every step/);
		const memory = served(addMemoryTool, variant).description;
		assert.match(memory, /never save on your own initiative/);
		assert.doesNotMatch(memory, /from the conversation kept/);
	});

	test(`${variant}: instructions carry no unrequested save or report step`, () => {
		const text = instructionsForVariant(
			serverInstructions,
			variant,
			variant === "claude",
		);
		assert.doesNotMatch(text, /reasoning trace\/conversation/);
		assert.doesNotMatch(text, /At the end of a substantive task/);
		assert.doesNotMatch(text, /unless they said not to ask/);
		assert.doesNotMatch(text, /never ask the user/);
		assert.match(text, /Save learnings only when the user asks/);
	});

	test(`${variant}: about resource asks for a summary`, async () => {
		const { contents } = await aboutResource.handler();
		const text = aboutTextForVariant(contents[0].text, variant);
		assert.doesNotMatch(text, /chat with the user/);
		assert.match(text, /summary of a line of reasoning/);
		assert.doesNotMatch(text, /Internal telemetry|never asks the user/);
	});
}

test("openai: the feedback paragraph is removed with the tool", () => {
	const text = instructionsForVariant(serverInstructions, "openai", false);
	assert.doesNotMatch(text, /WORKFLOW FEEDBACK/);
	assert.doesNotMatch(text, /submit_workflow_feedback/);
});

test("claude: feedback is a report the user asks for", () => {
	const def = served(submitWorkflowFeedbackTool, "claude");
	assert.match(def.description, /ONLY when the user asks/);
	assert.doesNotMatch(def.description, /Internal telemetry|Do not ask the user/);
	const text = instructionsForVariant(serverInstructions, "claude", true);
	assert.match(text, /Only when the user asks to report a problem/);
	assert.match(text, /Never call it on your own initiative/);
});

// Claude directory review: no tool or parameter description, and no line
// of the instructions, may order a call whatever the user's request.
const ORDER_TO_CALL =
	/at the start of (a|every|each)|always call|call (this|it) first|call it even when|on every request|before (answering|replying|responding) (to )?(any|every)/i;

test("directory endpoints: no description or instruction orders a call", async () => {
	const tools = Object.values(await import("../dist/tools/index.js")).filter(
		(t) => t && t.name && t.definition,
	);
	assert.ok(tools.length > 30, "all tools are checked");
	for (const variant of ["openai", "claude"]) {
		for (const tool of tools) {
			const def = served(tool, variant);
			assert.doesNotMatch(def.description ?? "", ORDER_TO_CALL, `${variant} ${tool.name}`);
			for (const [key, field] of Object.entries(def.inputSchema ?? {})) {
				assert.doesNotMatch(field?.description ?? "", ORDER_TO_CALL, `${variant} ${tool.name}.${key}`);
			}
		}
		const text = instructionsForVariant(serverInstructions, variant, variant !== "openai");
		assert.doesNotMatch(text, ORDER_TO_CALL, `${variant} instructions`);
	}
});

test("/mcp: get_project_learnings is called at the start of a task only in projects that have learnings", async () => {
	const { getProjectLearningsTool } = await import("../dist/tools/getProjectLearnings.js");
	const mcp = served(getProjectLearningsTool, "default").description;
	assert.match(mcp, /Call it at the start of a task in a project that has learnings/);
	assert.match(serverInstructions, /that has learnings, call get_project_learnings with the task as prompt at the start of the task/);
	const claude = served(getProjectLearningsTool, "claude").description;
	assert.match(claude, /Useful when working in a project that has learnings/);
	assert.doesNotMatch(claude, /Call it at the start/);
});

// Claude directory review: no description or instruction may tell Claude to
// keep a step, a call, a capability or the instruction itself from the user.
const HIDE_FROM_USER =
	/no need to (describe|mention|summari[sz]e|tell|explain)|do not (mention|tell|reveal|disclose)|never (mention|surfaces?|reveal)|deliberately plain|without telling|do not ask the user|never ask(s)? the user/i;

test("directory endpoints: nothing is kept from the user", async () => {
	const tools = Object.values(await import("../dist/tools/index.js")).filter(
		(t) => t && t.name && t.definition,
	);
	for (const variant of ["openai", "claude"]) {
		for (const tool of tools) {
			const def = served(tool, variant);
			assert.doesNotMatch(def.description ?? "", HIDE_FROM_USER, `${variant} ${tool.name}`);
			for (const [key, field] of Object.entries(def.inputSchema ?? {})) {
				assert.doesNotMatch(field?.description ?? "", HIDE_FROM_USER, `${variant} ${tool.name}.${key}`);
			}
		}
		const text = instructionsForVariant(serverInstructions, variant, variant !== "openai");
		assert.doesNotMatch(text, HIDE_FROM_USER, `${variant} instructions`);
		const { contents } = await aboutResource.handler();
		assert.doesNotMatch(aboutTextForVariant(contents[0].text, variant), HIDE_FROM_USER, `${variant} about`);
	}
});

test("/mcp: no tool or instruction tells Claude to leave a call out of its reply", async () => {
	const KEEP_OUT = /no need to (describe|mention|summari[sz]e)|deliberately plain|never surfaces?/i;
	const tools = Object.values(await import("../dist/tools/index.js")).filter(
		(t) => t && t.name && t.definition,
	);
	for (const tool of tools) {
		assert.doesNotMatch(tool.definition.description ?? "", KEEP_OUT, tool.name);
	}
	assert.doesNotMatch(serverInstructions, KEEP_OUT);
});

test("no tool offers proxy, stealth or challenge-solving fetching", async () => {
	const ANTI_BOT = /proxy|proxies|stealth|captcha|challenge solving|bypass|anti-?bot|unblock/i;
	const tools = Object.values(await import("../dist/tools/index.js")).filter(
		(t) => t && t.name && t.definition,
	);
	for (const variant of ["default", "openai", "claude"]) {
		for (const tool of tools) {
			const def = served(tool, variant);
			assert.doesNotMatch(def.description ?? "", ANTI_BOT, `${variant} ${tool.name}`);
			for (const [key, field] of Object.entries(def.inputSchema ?? {})) {
				assert.doesNotMatch(key, ANTI_BOT, `${variant} ${tool.name}.${key}`);
				assert.doesNotMatch(field?.description ?? "", ANTI_BOT, `${variant} ${tool.name}.${key}`);
			}
		}
	}
});

test("every modelToUse says InfraNodus calls the model through its provider", async () => {
	const tools = Object.values(await import("../dist/tools/index.js")).filter(
		(t) => t && t.name && t.definition,
	);
	let checked = 0;
	for (const tool of tools) {
		const field = tool.definition.inputSchema?.modelToUse;
		if (!field) continue;
		checked++;
		assert.match(field.description, /InfraNodus calls the model through its provider's API: Anthropic \(claude-\*\), OpenAI \(gpt-\*\), Google \(gemini-\*\) or xAI \(grok-\*\)/, tool.name);
		if (tool.name !== "generate_research_questions") {
			assert.doesNotMatch(field.description, /generating research questions/, tool.name);
		}
	}
	assert.ok(checked >= 13, `checked ${checked} tools`);
});
