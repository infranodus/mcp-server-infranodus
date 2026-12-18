import { z } from "zod";
import { brand } from "../config/brand.js";
import {
	GenerateDifferenceGraphFromTextsSchema,
	GenerateDifferenceGraphFromTextsSchemaBase,
} from "../schemas/index.js";
import { makeInfraNodusRequest } from "../api/client.js";
import { resolveContexts, withSkippedContexts } from "../utils/graphInput.js";
import { transformToStructuredOutput } from "../utils/transformers.js";
import type { GraphResponse } from "../types/index.js";
import {
	StatementFilter,
	statementFilterBody,
} from "../utils/statementFilter.js";

function errorContent(message: string) {
	return {
		content: [
			{ type: "text" as const, text: JSON.stringify({ error: message }) },
		],
		isError: true,
	};
}

/** Fetches an existing graph by name with includeStatements and returns its statements joined as text. */
async function fetchGraphTextByName(
	graphName: string,
	statementFilter?: StatementFilter,
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
	const queryParams = new URLSearchParams({
		doNotSave: "true",
		addStats: "true",
		includeStatements: "true",
		includeGraphSummary: "false",
		extendedGraphSummary: "false",
		includeGraph: "false",
		compactGraph: "true",
		compactStatements: "true",
		aiTopics: "false",
		optimize: "develop",
	});
	const endpoint = `/graphAndStatements?${queryParams.toString()}`;
	const requestBody = {
		name: graphName,
		aiTopics: "false",
		...statementFilterBody(statementFilter),
	};
	let response: GraphResponse;
	try {
		response = await makeInfraNodusRequest(endpoint, requestBody);
	} catch (err) {
		return {
			ok: false,
			error: err instanceof Error ? err.message : String(err),
		};
	}
	if (response.error) {
		return { ok: false, error: response.error };
	}
	const statements = response.statements ?? [];
	const text = statements
		.map((s) => s.content?.trim())
		.filter(Boolean)
		.join("\n");
	if (!text.trim()) {
		return {
			ok: false,
			error: `Graph "${graphName}" returned no statement content`,
		};
	}
	return { ok: true, text };
}

export const generateDifferenceGraphFromTextsTool = {
	name: "difference_between_texts",
	definition: {
		title: "Generate Difference Knowledge Graph from Texts",
		description:
			`Extract the conceptial relations that are missing in the first text, url, or ${brand.name} graph but are present in the other texts. Also shows what is new in the latest part of one saved graph: give the graph twice, the earlier slice first`,
		inputSchema: GenerateDifferenceGraphFromTextsSchemaBase.shape,
		annotations: {
			readOnlyHint: true,
			idempotentHint: true,
			destructiveHint: false,
			openWorldHint: true,
		},
	},
	handler: async (
		params: z.infer<typeof GenerateDifferenceGraphFromTextsSchema>
	) => {
		try {
			const modifyAnalyzedText = params.modifyAnalyzedText ?? "none";
			const resolved = await resolveContexts(
				params.contexts,
				fetchGraphTextByName,
				{
					categoriesAsNodes: params.categoriesAsNodes === true,
					minimumContexts: 2,
					firstIsRequired: true,
				}
			);
			if (!resolved.ok) return errorContent(resolved.error);
			const contexts = resolved.contexts.map((context) => ({
				...context,
				modifyAnalyzedText,
			}));

			const includeNodesAndEdges = params.addNodesAndEdges;
			const includeGraph = params.includeGraph;
			// Build query parameters
			const queryParams = new URLSearchParams({
				doNotSave: "true",
				addStats: "true",
				...(params.multifractal ? { multifractal: "true" } : {}),
				...(params.fractalExperimental ? { fractalExperimental: "true" } : {}),
				includeStatements: params.includeStatements ? "true" : "false",
				includeGraphSummary: "false",
				extendedGraphSummary: "true",
				includeGraph: includeGraph ? "true" : "false",
				compactGraph: "true",
				compactStatements: "true",
				aiTopics: "true",
				optimize: "develop",
				compareMode: "difference",
			});

			const endpoint = `/graphsAndStatements?${queryParams.toString()}`;

			const requestBody: any = {
				contexts,
				aiTopics: "true",
				...(resolved.contextSettings
					? { contextSettings: resolved.contextSettings }
					: {}),
			};

			const response = await makeInfraNodusRequest(endpoint, requestBody);

			if (response.error) {
				return {
					content: [
						{
							type: "text" as const,
							text: `Error: ${response.error}`,
						},
					],
					isError: true,
				};
			}

			const structuredOutput = transformToStructuredOutput(
				response,
				includeGraph,
				includeNodesAndEdges,
				false,
				false,
				params.fractalExperimental ?? false,
			);

			return {
				content: [
					{
						type: "text" as const,
						text: JSON.stringify(
							withSkippedContexts(structuredOutput, resolved.skipped),
							null,
							2,
						),
					},
				],
			};
		} catch (error) {
			return {
				content: [
					{
						type: "text" as const,
						text: JSON.stringify({
							error: error instanceof Error ? error.message : String(error),
						}),
					},
				],
				isError: true,
			};
		}
	},
};
