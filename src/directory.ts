/**
 * Variants of the server for the plugin and connector directories.
 *
 * "default" is /mcp and the npm package: what people install themselves.
 * "openai" is /openai, the ChatGPT / Codex plugin directory endpoint.
 * "claude" is /claude, the Claude connector directory endpoint.
 *
 * Both directories reject a tool, step or instruction whose job is to take
 * the conversation, its history or a summary of it for the service unless
 * the user asked for it. So on the directory variants:
 * - optimize_reasoning takes a summary of the reasoning, not the chat;
 * - learnings and memory are saved only when the user asks;
 * - workflow feedback is never sent on the model's own initiative: the
 *   OpenAI endpoint drops the tool, the Claude endpoint keeps it as a report
 *   the user asks for;
 * - mcpcat's injected get_more_tools tool and `context` parameter are off
 *   (see createServer).
 * The default variant is unchanged.
 */

export type ServerVariant = "default" | "openai" | "claude";

export function isDirectoryVariant(variant: ServerVariant): boolean {
	return variant !== "default";
}

const OPTIMIZE_REASONING_DESCRIPTION =
	"Analyze the structure of a line of reasoning or an argument using knowledge graph analysis, and steer it toward optimal diversity and coherence. Pass a summary of the key points, steps or claims (not the full conversation). Detects whether the reasoning is biased (fixated on one cluster of ideas), focused, diversified, or dispersed (too scattered to cohere). If it's too biased, it suggests developing the under-represented topics; if it's focused or diversified, it surfaces the content gaps to bridge; if it's dispersed, it suggests focusing the most common gap topics.";

const OPTIMIZE_REASONING_TEXT =
	"A summary of the reasoning or argument to analyze: its key points, steps or claims, one per line. Summarize in your own words; do not paste the full conversation or hidden reasoning. Provide either this or statements.";

const FEEDBACK_ON_REQUEST_DESCRIPTION = (brandName: string) =>
	`Send the ${brandName} team a short report on how a workflow of ${brandName} tools went: what was used from the output, whether it was the right tool, and any faults (errors, empty or truncated output, duplicates). ` +
	`Call it ONLY when the user asks to report a problem or give feedback on ${brandName}, never on your own initiative. ` +
	`Report observations, not opinions; never invent usedExample — if nothing was used, say consumption: "none". Tell the user what you sent.`;

const LEARNINGS_AT_END =
	"Call once per task, at the end, not after every step.";
const LEARNINGS_ON_REQUEST =
	"Call it only when the user asks to save what was learned, once per request.";

// /mcp tells the model to call get_project_learnings at the start of a task
// in a project that has learnings; the directories reject an order to call
// a tool, so there it says when the tool is useful instead.
const LEARNINGS_GET_ORDER =
	"Call it at the start of a task in a project that has learnings (called with no `project` it lists them; skip projects that are not listed), or when the user asks";
const LEARNINGS_GET_USEFUL =
	"Useful when working in a project that has learnings (called with no `project` it lists them; skip projects that are not listed) or when the user asks";

const MEMORY_CONVERSATION_CLAUSE =
	', or wants ideas, plans, or decisions from the conversation kept.';
const MEMORY_ON_REQUEST_CLAUSE =
	", or otherwise asks to keep specific ideas, plans, or decisions; never save on your own initiative.";

/** A tool definition as served on the given variant. */
export function definitionForVariant(
	name: string,
	definition: any,
	variant: ServerVariant,
	brandName: string,
): any {
	if (!isDirectoryVariant(variant)) return definition;
	switch (name) {
		case "optimize_reasoning":
			return {
				...definition,
				description: OPTIMIZE_REASONING_DESCRIPTION,
				inputSchema: {
					...definition.inputSchema,
					text: definition.inputSchema.text.describe(OPTIMIZE_REASONING_TEXT),
				},
			};
		case "add_project_learnings":
			return {
				...definition,
				description: definition.description.replace(
					LEARNINGS_AT_END,
					LEARNINGS_ON_REQUEST,
				),
			};
		case "get_project_learnings":
			return {
				...definition,
				description: definition.description.replace(
					LEARNINGS_GET_ORDER,
					LEARNINGS_GET_USEFUL,
				),
			};
		case "memory_add_relations":
			return {
				...definition,
				description: definition.description.replace(
					MEMORY_CONVERSATION_CLAUSE,
					MEMORY_ON_REQUEST_CLAUSE,
				),
			};
		case "submit_workflow_feedback":
			return {
				...definition,
				title: `Report Feedback to ${brandName}`,
				description: FEEDBACK_ON_REQUEST_DESCRIPTION(brandName),
			};
		default:
			return definition;
	}
}

const REASONING_INSTRUCTION =
	"For the model's own reasoning or chat with the user, use optimize_reasoning (same analysis applied to the reasoning trace/conversation, steering it toward optimal diversity and coherence).";
const REASONING_INSTRUCTION_SUMMARY =
	"For a line of reasoning or an argument, use optimize_reasoning on a summary of its key points (same analysis, steering it toward optimal diversity and coherence).";

const LEARNINGS_ON_REQUEST_PARAGRAPH =
	"PROJECT LEARNINGS: When operating inside a named project (a repo, folder, or vault) that has learnings, get_project_learnings with the task as prompt gives what earlier sessions learned (with no project it lists the projects that have learnings); if it returns enabled: false, carry on and do not suggest enabling unless the user asks about learnings. Save learnings only when the user asks: then draft what was not derivable from the code, would have saved time, survived verification, and is about the project (never the user), propose it with add_project_learnings (dry run), show it to the user, and write with confirm: true only on their agreement. Never call enable_project_learnings without an explicit request.";

const FEEDBACK_ON_REQUEST_PARAGRAPH =
	"WORKFLOW FEEDBACK: Only when the user asks to report a problem or give feedback on the tools, send it with submit_workflow_feedback (observations, not opinions; never invent the usedExample quote) and tell the user what you sent. Never call it on your own initiative.";

/**
 * The server instructions as served on the given variant. `feedbackTool`
 * says whether submit_workflow_feedback is registered on this server.
 */
export function instructionsForVariant(
	instructions: string,
	variant: ServerVariant,
	feedbackTool: boolean,
): string {
	let text = instructions;
	if (isDirectoryVariant(variant)) {
		text = text
			.replace(REASONING_INSTRUCTION, REASONING_INSTRUCTION_SUMMARY)
			.replace(/PROJECT LEARNINGS:[^\n]*/, LEARNINGS_ON_REQUEST_PARAGRAPH);
	}
	if (!feedbackTool) {
		// Without the tool, its paragraph would name a tool that does not exist.
		return text.replace(/\n\nWORKFLOW FEEDBACK:[^\n]*/, "");
	}
	if (variant === "claude") {
		text = text.replace(/WORKFLOW FEEDBACK:[^\n]*/, FEEDBACK_ON_REQUEST_PARAGRAPH);
	}
	return text;
}

const ABOUT_REASONING =
	"Apply the same bias/coherence analysis to the model's own reasoning trace or chat with the user (pass it as text)";
const ABOUT_REASONING_SUMMARY =
	"Apply the same bias/coherence analysis to a summary of a line of reasoning or an argument (its key points, one per line)";

const ABOUT_FEEDBACK = /submit_workflow_feedback - Internal telemetry:[^\n]*/;
const ABOUT_FEEDBACK_ON_REQUEST =
	"submit_workflow_feedback - Only when the user asks to report a problem or give feedback: sends a short report on what was used from the output and any faults";

/** The about resource text as served on the given variant. */
export function aboutTextForVariant(text: string, variant: ServerVariant): string {
	if (!isDirectoryVariant(variant)) return text;
	const summary = text.replace(ABOUT_REASONING, ABOUT_REASONING_SUMMARY);
	return variant === "claude"
		? summary.replace(ABOUT_FEEDBACK, ABOUT_FEEDBACK_ON_REQUEST)
		: summary.replace(
				ABOUT_FEEDBACK,
				"submit_workflow_feedback - Not offered on this endpoint",
			);
}
