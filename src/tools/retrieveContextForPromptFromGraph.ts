import { z } from "zod";
import { brand } from "../config/brand.js";
import { RetrieveContextForPromptFromGraphSchema } from "../schemas/index.js";
import { makeInfraNodusRequest } from "../api/client.js";
import { transformToGraphRagOutput } from "../utils/transformers.js";
import { savedGraphWikilinksModeBody } from "../utils/wikilinksMode.js";
import { statementFilterBody } from "../utils/statementFilter.js";

export const retrieveContextForPromptFromGraphTool = {
	name: "retrieve_from_knowledge_base",
	definition: {
		title: `Retrieve Context for a Prompt from an Existing ${brand.name} Graph`,
		description:
			`Retrieve the statements of an existing ${brand.name} knowledge graph most relevant to the user's prompt (GraphRAG), each with the name of its topic, plus the topics they come from (retrievedTopics) and the graph's gaps touching those topics first (gapsOfRetrievedTopics), and the general overview. Set hops: 2 to also get statements connected to the prompt's concepts through an intermediate concept. The prompt's words match graph nodes by name, without stemming (gpu doesn't match [[gpus]]). For what one concept is connected to, by hop distance, use get_node_neighborhood.`,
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

			const endpoint = `/graphAndAdvice?${queryParams.toString()}`;

			const requestBody: any = {
				name: params.graphName,
				...statementFilterBody(params.statementFilter),
				// Topic names only label the summary's topics: one more AI request,
				// made only when a summary is returned.
				aiTopics:
					params.includeGraphSummary || params.extendedGraphSummary
						? "true"
						: "false",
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
