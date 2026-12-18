import { z } from "zod";
import { brand } from "../config/brand.js";
import { RetrieveContextForPromptFromGraphSchema } from "../schemas/index.js";
import { makeInfraNodusRequest } from "../api/client.js";
import { transformToGraphRagOutput } from "../utils/transformers.js";
import { savedGraphWikilinksModeBody } from "../utils/wikilinksMode.js";
import { statementFilterBody } from "../utils/statementFilter.js";
import type { GraphRagOutput, GraphResponse } from "../types/index.js";

type RetrieveParams = z.infer<typeof RetrieveContextForPromptFromGraphSchema>;

const errorResult = (text: string) => ({
	content: [{ type: "text" as const, text: `Error: ${text}` }],
	isError: true,
});

// graphNames or acrossGraphs: the app retrieves from each graph and merges
// the answers. statementFilter, userName and wikilinksMode are per graph and
// do not apply. No summary: each graph's topics and gaps stand for it (a
// summary per graph would multiply the answer), and its topics are named by
// their top words, as AI names would cost one AI request per graph.
async function retrieveFromSeveralGraphs(
	params: RetrieveParams,
	queryParams: URLSearchParams,
) {
	queryParams.set("includeGraphSummary", "false");
	queryParams.set("extendedGraphSummary", "false");
	const response: GraphResponse &
		Pick<GraphRagOutput, "graphs" | "concepts"> = await makeInfraNodusRequest(
		`/retrieveAcrossGraphs?${queryParams.toString()}`,
		{
			prompt: params.prompt,
			...(params.graphNames
				? { graphNames: params.graphNames }
				: { acrossGraphs: true, ...(params.maxGraphs ? { maxGraphs: params.maxGraphs } : {}) }),
			aiTopics: "false",
		},
	);
	if (response.error) return errorResult(String(response.error));
	const output = transformToGraphRagOutput({
		data: response,
		includeGraph: false,
		compactStatements: params.compactStatements,
		includeGraphSummary: false,
		extendedGraphSummary: false,
	});
	output.graphs = (response.graphs || []).map(
		({ graphSummary, ...graph }: { graphSummary?: string } & NonNullable<GraphRagOutput["graphs"]>[number]) => graph,
	);
	if (response.concepts) output.concepts = response.concepts;
	return {
		content: [{ type: "text" as const, text: JSON.stringify(output, null, 2) }],
	};
}

export const retrieveContextForPromptFromGraphTool = {
	name: "retrieve_from_knowledge_base",
	definition: {
		title: `Retrieve Context for a Prompt from ${brand.name} Graphs`,
		description:
			`Retrieve the statements most relevant to a prompt from the user's ${brand.name} graphs (GraphRAG), with their topics (retrievedTopics) and the gaps touching them (gapsOfRetrievedTopics). Give exactly one of: graphName — the graph you know holds the answer (most precise; prefer it); graphNames — 2 to 10 graphs you know; acrossGraphs: true — when you don't know which graph, instead of calling list_graphs and opening graphs one by one. Across graphs each statement has its graphName and rankInGraph, and similarityScore compares only within one graph (scoreType). hops: 2 adds statements linked through an intermediate concept. For what one concept connects to, use get_node_neighborhood.`,
		inputSchema: RetrieveContextForPromptFromGraphSchema.shape,
		annotations: {
			readOnlyHint: true,
			idempotentHint: true,
			destructiveHint: false,
			openWorldHint: false,
		},
	},
	handler: async (
		params: z.infer<typeof RetrieveContextForPromptFromGraphSchema>,
	) => {
		try {
			// Build query parameters
			const queryParams = new URLSearchParams({
				doNotSave: "true",
				addStats: "true",
				includeGraph: params.includeGraph ? "true" : "false",
				includeStatements: "true",
				includeGraphSummary: params.includeGraphSummary ? "true" : "false",
				extendedGraphSummary: params.extendedGraphSummary ? "true" : "false",
				hops: String(params.hops ?? 1),
				// Without either the API returns what fits in its default token budget
				...(params.topK ? { topK: String(params.topK) } : {}),
				...(params.tokenBudget ? { tokenBudget: String(params.tokenBudget) } : {}),
				// Without it the API keeps its default of 150 nodes.
				...(params.maxNodes ? { maxnodes: String(params.maxNodes) } : {}),
			});

			const aiTopics =
				params.includeGraphSummary || params.extendedGraphSummary
					? "true"
					: "false";
			const whereGiven = [
				params.graphName,
				params.graphNames,
				params.acrossGraphs === true,
			].filter(Boolean).length;
			if (whereGiven !== 1) {
				return errorResult(
					"Say where to look with exactly one of: graphName (one graph, when you know which), graphNames (only these graphs), or acrossGraphs: true (let the app pick the graphs).",
				);
			}
			if (!params.graphName) {
				if (params.userName || params.statementFilter) {
					return errorResult(
						"userName and statementFilter work only with graphName (one graph).",
					);
				}
				return await retrieveFromSeveralGraphs(params, queryParams);
			}

			const endpoint = `/graphAndAdvice?${queryParams.toString()}`;

			const requestBody: any = {
				name: params.graphName,
				...statementFilterBody(params.statementFilter),
				// Topic names only label the summary's topics: one more AI request,
				// made only when a summary is returned.
				aiTopics,
				requestMode: "search",
				prompt: params.prompt ? params.prompt : "",
				modelToUse: "gpt-4o",
				userName: params.userName ?? "",
				...savedGraphWikilinksModeBody(params.wikilinksMode),
			};

			const response = await makeInfraNodusRequest(endpoint, requestBody);

			const outputToReturn = transformToGraphRagOutput({
				data: response,
				includeGraph: params.includeGraph,
				compactStatements: params.compactStatements,
				includeGraphSummary: params.includeGraphSummary,
				extendedGraphSummary: params.extendedGraphSummary,
			});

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

			return {
				content: [
					{
						type: "text" as const,
						text: JSON.stringify(outputToReturn, null, 2),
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
