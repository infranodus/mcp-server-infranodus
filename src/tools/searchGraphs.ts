import { z } from "zod";
import { brand } from "../config/brand.js";
import { SearchExistingGraphsSchema } from "../schemas/index.js";
import { makeInfraNodusRequest } from "../api/client.js";
import { generateSearchResult } from "../utils/transformers.js";

export const searchExistingGraphsTool = {
	name: "search",
	definition: {
		title: `Search through Existing ${brand.name} Graphs`,
		description:
			`Find which existing ${brand.name} graphs mention a term: their names and links (fetch reads one result). ` +
			`This only says where the term occurs. For "what do I know about X across everything", use get_graph_around_term (the topics, gaps and statements around the term across all graphs, the term left out); do not open the graphs this returns one by one.`,
		inputSchema: SearchExistingGraphsSchema.shape,
		annotations: {
			readOnlyHint: true,
			idempotentHint: true,
			destructiveHint: false,
			openWorldHint: false,
		},
	},
	handler: async (params: z.infer<typeof SearchExistingGraphsSchema>) => {
		try {
			const endpoint = `/search`;

			const searchQuery = params.query;
			const requestBody = {
				query: searchQuery,
				contextNames:
					params.contextNames && params.contextNames.length > 0
						? params.contextNames.join(",")
						: "",
				contextTypes:
					params.contextTypes && params.contextTypes.length > 0
						? params.contextTypes.join(",")
						: "",
			};

			const response = await makeInfraNodusRequest(endpoint, requestBody);

			if (response.error) {
				return {
					content: [
						{
							type: "text" as const,
							text: JSON.stringify({ error: response.error }),
						},
					],
					isError: true,
				};
			}

			const structuredOutput = generateSearchResult(response, searchQuery);

			return {
				content: [
					{
						type: "text" as const,
						text: JSON.stringify(structuredOutput, null, 2),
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
