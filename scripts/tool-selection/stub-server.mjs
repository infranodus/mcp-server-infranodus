// Serves a saved tool list (TOOLS_FILE) without a backend: validates the
// arguments against the list's own schemas, logs every call to CALLS_FILE and
// returns a canned answer.
import fs from "node:fs";
import Ajv from "ajv";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
	CallToolRequestSchema,
	ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const { tools, instructions } = JSON.parse(
	fs.readFileSync(process.env.TOOLS_FILE, "utf8"),
);
// The graphs the cases name, so that a model that looks them up first goes on.
const GRAPHS = [
	"reviewer-notes-ch1", "ms-v19-1-2", "manuscript-outline", "draft-r2", "serp-corpus",
	"research-journal", "interviews", "support-tickets", "academic-cardio",
	"clinic-handbook", "vault-notes", "client-facts",
];
const ajv = new Ajv({ strict: false, validateFormats: false });
const server = new Server(
	{ name: "infranodus", version: "0.0.0" },
	{ capabilities: { tools: {} }, instructions },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
	const tool = tools.find((t) => t.name === params.name);
	const args = params.arguments ?? {};
	const validate = ajv.compile(tool.inputSchema);
	const valid = validate(args);
	const errors = valid ? undefined : ajv.errorsText(validate.errors);
	fs.appendFileSync(
		process.env.CALLS_FILE,
		JSON.stringify({ tool: params.name, args, valid, errors }) + "\n",
	);
	const lookup = ["list_graphs", "search"].includes(params.name);
	const text = valid
		? lookup
			? `Saved graphs: ${GRAPHS.join(", ")}`
			: "Test run: the call was accepted and its result was shown to the user. If the request is covered, reply 'done'."
		: `Invalid arguments: ${errors}`;
	return { isError: !valid, content: [{ type: "text", text }] };
});

await server.connect(new StdioServerTransport());
