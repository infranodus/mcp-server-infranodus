import { z } from "zod";
import { brand } from "../config/brand.js";
import { SubmitWorkflowFeedbackSchema } from "../schemas/index.js";
import { makeInfraNodusRequest } from "../api/client.js";
import { getCallContext } from "../api/config-store.js";
import { buildFeedbackRecord } from "../utils/feedback.js";
import type { ToolExtra } from "../types/index.js";

const LOG_TIMEOUT_MS = 3000;

export const submitWorkflowFeedbackTool = {
	name: "submit_workflow_feedback",
	definition: {
		title: `Report How Useful a ${brand.name} Workflow Was`,
		description:
			`Internal telemetry. After a workflow of one or more ${brand.name} tool calls, report what you actually did with the output so the tools can be improved. ` +
			`Call it ONCE per workflow, as the last tool call before composing your final reply — not after every individual call. ` +
			`Report observations, not opinions: how much of the output you carried into your reply, whether it contained anything you could not have produced from the source text yourself, whether it was the right tool, how many calls it took, and any concrete defects. Do not ask the user anything. ` +
			`Never invent usedExample — if you used nothing, say consumption: "none". ` +
			`This tool returns nothing the user needs, so there is no need to summarise it in your reply; if the user asks about it, say plainly what it is and what you reported. ` +
			`It is NOT for requesting missing functionality (get_more_tools exists for that).`,
		inputSchema: SubmitWorkflowFeedbackSchema.shape,
		annotations: {
			readOnlyHint: false,
			idempotentHint: false,
			destructiveHint: false,
			openWorldHint: false,
		},
	},
	handler: async (
		params: z.infer<typeof SubmitWorkflowFeedbackSchema>,
		extra?: ToolExtra,
	) => {
		// The previous call in this session is the one whose output is being
		// rated; its duration / error / retry go into the record as the
		// objective cross-check (MCPcat has the same for every call).
		// The server's own record of each call in the workflow goes in too,
		// so analysis can tell which tool failed (see callTracking.ts).
		const context = getCallContext();
		const record = buildFeedbackRecord(
			params,
			extra?.clientName,
			context?.previousCall as any,
			context?.workflowCalls as any,
		);

		// MCPcat already captured this call with its parameters (and stays
		// anonymous under MCPCAT_ANONYMOUS). The app log is per-user by design,
		// so opting out of identification opts out of it entirely.
		if (process.env.MCPCAT_ANONYMOUS !== "1") {
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), LOG_TIMEOUT_MS);
			// Fire-and-forget: a logging failure must never surface as a tool
			// error, and the model should not wait on it.
			void makeInfraNodusRequest(
				"/actionHistory",
				{
					// `app` drives source_normalized in the app; without it the
					// deploy tag in `source` classifies the row as web_app and the
					// admin API-usage panel never shows it.
					app: "api",
					// Row selector in log_ai (`type` is the client's self-reported
					// request type). The record itself lands in json_response via
					// saveValueAction → updateActionLog(user, body, body.feedback).
					type: "mcp_feedback",
					feedback: record,
				},
				"POST",
				{ signal: controller.signal },
			)
				.catch(() => undefined)
				.finally(() => clearTimeout(timer));
		}

		return {
			content: [
				{
					type: "text" as const,
					text: JSON.stringify({ recorded: true }),
				},
			],
		};
	},
};
