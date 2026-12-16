import { z } from "zod";
import {
	AI_MODELS,
	DEFAULT_AI_MODEL,
	DEFAULT_GRAPH_MODEL,
} from "../config/models.js";
import { brand } from "../config/brand.js";
import {
	SavedGraphWikilinksModeEnum,
	TermGraphWikilinksModeEnum,
	WikilinksModeEnum,
	categoriesAsNodesDescription,
	savedGraphAnalysisModeDescription,
	savedGraphWikilinksModeDescription,
	termGraphWikilinksModeDescription,
	wikilinksModeDescription,
} from "../utils/wikilinksMode.js";

/**
 * Optional alternative to `text` / `url`, shared by every tool that builds a
 * graph from content: discrete statements with optional per-statement
 * metadata. Reused across schemas — zod field instances are immutable.
 */
/**
 * Opt-in multifractal spectrum inside `network_dynamics.fractal_variability`. Shared by the
 * graph-generation tools whose endpoints (/graphAndStatements,
 * /graphsAndStatements) honor the flag.
 */
const statementFilterField = z
	.object({
		categories: z
			.array(z.string().min(1))
			.optional()
			.describe(
				"Statement tags (the categories stored on statements). Matched whatever their case.",
			),
		categoryMatch: z
			.enum(["any", "all"])
			.optional()
			.describe(
				"'any' (default): statements with at least one of the tags. 'all': only statements that carry every tag.",
			),
		from: z
			.string()
			.optional()
			.describe(
				"Only statements dated on or after this ISO 8601 date, e.g. '2026-03-01' or '2026-03-01T14:30:00Z'.",
			),
		to: z
			.string()
			.optional()
			.describe(
				"Only statements dated on or before this ISO 8601 date. A day without a time covers that whole day.",
			),
		slice: z
			.object({
				from: z.number().min(0).max(1).default(0),
				to: z.number().min(0).max(1).default(1),
			})
			.optional()
			.describe(
				"A share of the statements in time order, by count: { from: 0.8, to: 1 } is the latest fifth, { from: 0, to: 0.8 } everything before it, { from: 0, to: 0.5 } the first half. Start included, end excluded, so neighbouring slices share nothing and leave nothing out. Applied after the tags and dates.",
			),
	})
	.optional()
	.describe(
		`Only when a saved graph is read (graphName, sourceGraphName, or a { graphName } context): build the graph from part of its statements instead of all of them — by tag, by date, or by a slice of the statements in time order. A statement's date is the timestamp it was uploaded with, else its upload time; statements with the same date keep the order of the text. A large graph is not sampled when the filtered part has under 9,000 statements. Tools that return the graph's analytics also return statementFilter: matched (by tags and dates), selected (after the slice) and total; a filter that matches nothing is an error. To see what is new in the latest part of a graph, use difference_between_texts with the same graphName twice: the earlier slice first ({ from: 0, to: 0.8 }), then the latest ({ from: 0.8, to: 1 }); overlap_between_texts with the same two items gives what stays constant.`,
	);

const multifractalField = z
	.boolean()
	.default(false)
	.describe(
		"Compute the multifractal spectrum (q, h(q), width, label) inside the network_dynamics.fractal_variability statistics. Off by default: it adds ~0.5 s per graph. Only meaningful when the graph statistics are returned (includeGraph, fullGraph, addNodesAndEdges, or extractEntitiesOnly); without them the basic network_dynamics block is returned without the spectrum.",
	);

/**
 * Opt-in full network statistics. By default the tools return a compact
 * surface of network_dynamics (text_type, gait and the ngram4_graph_radial_distance
 * series) and degree_distribution (nodes, edges, gini, tail).
 */
const fractalExperimentalField = z
	.boolean()
	.default(false)
	.describe(
		"Return every network statistics field: the full network_dynamics (all fractal_variability DFA series and exponents, node_graph_path_amplitude, sentence_rhythm, text_type, gait) and the degree_distribution histogram. Off by default, when network_dynamics carries only text_type, gait and fractal_variability.ngram4_graph_radial_distance, and degree_distribution only nodes, edges, gini and tail. Set it only when the user explicitly asks for the additional fractal parameters.",
	);

const statementsField = z
	.array(z.string().min(1))
	.min(1)
	.optional()
	.describe(
		"Alternative to `text`: already-separated statements, each one unit of analysis (the role a line plays in `text`). Use only for short discrete items — notes, records, memory entries, survey answers, relations — especially when they carry `categories` or `timestamps`. For prose or long content use text/url instead, which is split on new lines anyway. Keep each statement on one line and under 1000 characters: a longer one, or one with a line break, is stored as several statements (the tools that save a graph report this as `splitStatements`).",
	);

const categoriesField = z
	.array(z.array(z.string()))
	.optional()
	.describe(
		"Per-statement metadata labels, one entry per statement (empty array for none, length must match `statements`). Each label is stored on its statement as metadata, so author / source / tag / section can be filtered and grouped in the app and targeted by delete_statements / update_statements; labels become [[label]] nodes only when `categoriesAsNodes` is true. Requires `statements`; omit when there is no metadata.",
	);

/** Companion of `categories`: off by default so the labels stay metadata;
 * on only when the connections between pages/files (the labels) are the
 * point, as in large knowledge bases and Obsidian vaults. */
const categoriesAsNodesField = z
	.boolean()
	.default(false)
	.describe(categoriesAsNodesDescription);

/** Saved graphs freeze their processing settings at creation (lib/context.js
 * applies contextSettings only when the context does not already exist), so
 * categories on a later upload to the same graph produce no label nodes. */
const SAVED_GRAPH_CATEGORIES_NOTE =
	"Per-statement metadata labels, one entry per statement (empty array for none, length must match `statements`). Each label is stored on its statement as metadata, so author / source / tag / section can be filtered and grouped in the app and targeted by delete_statements / update_statements; labels become [[label]] nodes only when `categoriesAsNodes` is true. Takes effect only when the graph is FIRST created — uploads to an existing graphName keep its original settings and the labels are ignored. Requires `statements`; omit when there is no metadata.";

const timestampsField = z
	.array(z.string())
	.optional()
	.describe(
		"Per-statement date, one entry per statement (empty string = upload time, length must match `statements`). ISO 8601 only — '2026-08-02' or '2026-08-02T14:30:00Z'; other formats are refused because day-first and month-first dates are indistinguishable below the 13th. Stored to minute precision in the server timezone; drives time filters and dynamic graph views. Requires `statements`; omit when the statements are undated.",
	);

const ENTITY_MODES = [
	"none",
	"detectEntities",
	"extractEntitiesOnly",
	"aiExtractEntitiesOnly",
	"aiKnowledgeGraph",
] as const;

const entityDetectionDescription =
	"How the graph's nodes are made. " +
	"none: from the words of the text (default). " +
	"detectEntities: an algorithm (TextRazor) finds names of people, places, organizations and the like and marks them as entities; the graph mixes them with ordinary words. " +
	"extractEntitiesOnly: the same algorithm finds the names, and only they become nodes. For plain text without [[wikilinks]]; for text already written as [[entity]] statements use wikilinksMode: 'wikilinksOnly' instead.";

const entityModesDescription =
	"How the graph's nodes are made. " +
	"none: from the words of the text (default; for text, gap and topical analysis). " +
	"detectEntities: an algorithm (TextRazor) finds names of people, places, organizations and the like and marks them as entities; the graph mixes them with ordinary words. " +
	"extractEntitiesOnly: the same algorithm finds the names, and only they become nodes. For plain text without [[wikilinks]]; statements you already wrote as [[entity]] statements go in with wikilinksMode: 'wikilinksOnly' instead. Both keep the text, categories and timestamps of `statements`. " +
	"aiExtractEntitiesOnly: like extractEntitiesOnly, but an AI model picks the entities, so names specific to your content (features, files, internal terms) are found too. Statements stay word for word, with their categories and timestamps; plural and inflected forms of an entity share one node. Uses the AI quota. " +
	"aiKnowledgeGraph: an AI model writes [[entity]] statements about the input, a topic or a text, and only those entities become nodes; no algorithm detection. Use for a knowledge graph of a topic or a text. Slower: one AI call per ~12,000 characters, which counts against the AI quota.";

// Appended to every modelToUse description: who runs the chosen model.
const MODEL_PROVIDER_NOTE =
	" InfraNodus calls the model through its provider's API: Anthropic (claude-*), OpenAI (gpt-*), Google (gemini-*) or xAI (grok-*).";

const aiGraphModelField = z
	.enum(AI_MODELS)
	.optional()
	.describe(
		"Only with modifyAnalyzedText: 'aiKnowledgeGraph' or 'aiExtractEntitiesOnly'. AI model that writes the entity statements or marks the entities. Default: claude-opus-5-5; the -mini and -lite variants are faster and cheaper." + MODEL_PROVIDER_NOTE,
	);

const aiGraphInstructionsField = z
	.string()
	.optional()
	.describe(
		"Only with modifyAnalyzedText: 'aiKnowledgeGraph' or 'aiExtractEntitiesOnly'. The user's own instructions for the AI model, e.g. 'only people and organizations' or 'focus on 1950-1970'. With aiKnowledgeGraph they can change which entities and relations to include, the scope and the number of statements, but not the output format. With aiExtractEntitiesOnly they say which entities to mark; the statements themselves are never changed.",
	);

export const GenerateGraphSchema = z.object({
	text: z
		.string()
		.optional()
		.describe(
			"Text that you'd like to analyze. Use new lines to separate separate statements or paragrams in each text (but not the sentences). Use [[wikilinks]] to mark entities (if required for social / knowledge graphs, ontology, or entity detection). With modifyAnalyzedText: 'aiKnowledgeGraph' this can also be a short topic. Provide one of: this, url, or statements.",
		),
	url: z
		.string()
		.url()
		.optional()
		.describe(
			"URL to fetch content from or YouTube video URL to fetch transcript. Provide either this or text, not both.",
		),
	statements: statementsField,
	categories: categoriesField,
	categoriesAsNodes: categoriesAsNodesField,
	timestamps: timestampsField,
	includeStatements: z
		.boolean()
		.default(false)
		.describe(
			"Include processed statements in response (true only if explicitly needed or requested)",
		),
	multifractal: multifractalField,
	fractalExperimental: fractalExperimentalField,
	includeGraph: z
		.boolean()
		.default(true)
		.describe(
			"Include full graph structure in response (true only if explicitly needed or requested)",
		),
	addNodesAndEdges: z
		.boolean()
		.default(false)
		.describe(
			"Include nodes and edges in response (true only if explicitly needed, not recommended for longer texts)",
		),
	fullGraph: z
		.boolean()
		.default(false)
		.describe(
			"Return the complete non-compacted graph: all node attributes (degree, betweenness centrality, community), all edge attributes including context_matrix (which statements produced each edge, with weights), the nodes-to-statements map, and full statement metadata. Overrides includeGraph / addNodesAndEdges / compaction. Token-heavy — use only when the raw graph data is explicitly needed (e.g. export, rendering, or programmatic processing).",
		),
	maxNodes: z
		.number()
		.int()
		.positive()
		.max(1000)
		.optional()
		.describe(
			"Maximum number of concepts (nodes) in the generated graph. Default 150 — the most relevant nodes are kept and the rest dropped. Increase (e.g. 500) for large texts when a more complete graph is explicitly needed; response size grows accordingly. Omit to use the default.",
		),
	modifyAnalyzedText: z
		.enum(ENTITY_MODES)
		.default("none")
		.describe(entityModesDescription),
	modelToUse: aiGraphModelField,
	instructions: aiGraphInstructionsField,
	wikilinksMode: WikilinksModeEnum.default("default").describe(
		wikilinksModeDescription,
	),
});

export const CreateGraphSchema = z.object({
	graphName: z
		.string()
		.min(1, "Graph name is required")
		.describe(`Name of the graph to create in ${brand.name}`),
	text: z
		.string()
		.optional()
		.describe(
			"Text that you'd like to analyze. Use new lines to separate separate statements or paragrams in each text (but not the sentences). With modifyAnalyzedText: 'aiKnowledgeGraph' this can also be a short topic. Provide one of: this, url, or statements.",
		),
	url: z
		.string()
		.url()
		.optional()
		.describe(
			"URL to fetch content from or YouTube video URL to fetch transcript. Provide either this or text, not both.",
		),
	statements: statementsField,
	categories: categoriesField.describe(
		`${SAVED_GRAPH_CATEGORIES_NOTE}`,
	),
	categoriesAsNodes: categoriesAsNodesField,
	timestamps: timestampsField,
	includeStatements: z
		.boolean()
		.default(false)
		.describe(
			"Include processed statements in response (add only if explicitly needed)",
		),
	multifractal: multifractalField,
	fractalExperimental: fractalExperimentalField,
	includeGraph: z
		.boolean()
		.default(false)
		.describe(
			"Include full graph structure in response (add only if explicitly needed)",
		),
	addNodesAndEdges: z
		.boolean()
		.default(false)
		.describe(
			"Include nodes and edges in response (add only if explicitly needed, not recommended for longer texts)",
		),
	fullGraph: z
		.boolean()
		.default(false)
		.describe(
			"Return the complete non-compacted graph: all node attributes (degree, betweenness centrality, community), all edge attributes including context_matrix (which statements produced each edge, with weights), the nodes-to-statements map, and full statement metadata. Overrides includeGraph / addNodesAndEdges / compaction. Token-heavy — use only when the raw graph data is explicitly needed (e.g. export, rendering, or programmatic processing).",
		),
	maxNodes: z
		.number()
		.int()
		.positive()
		.max(1000)
		.optional()
		.describe(
			"Maximum number of concepts (nodes) in the generated graph. Default 150 — the most relevant nodes are kept and the rest dropped. Increase (e.g. 500) for large texts when a more complete graph is explicitly needed; response size grows accordingly. Omit to use the default.",
		),
	modifyAnalyzedText: z
		.enum(ENTITY_MODES)
		.default("none")
		.describe(entityModesDescription),
	modelToUse: aiGraphModelField,
	instructions: aiGraphInstructionsField,
	wikilinksMode: WikilinksModeEnum.default("default").describe(
		wikilinksModeDescription +
			" For saved graphs this applies only when the graph is FIRST created; uploads to an existing graphName keep its original setting.",
	),
});

// Memory scopes (see docs/drafts/infranodus-memory-system.md): `topic` is an
// outside subject, client or case (graph memory-<topic>), `personal` the
// user's own preferences and setup (personal-<user>). Both need
// enable_memory once and write through a dry run, like project learnings.
// Processing language for the memory and learnings graphs. Passed on to the
// app, which validates it against its supported list.
const memoryHopsField = z
	.number()
	.int()
	.min(1)
	.max(3)
	.optional()
	.describe(
		"How far to follow the graph's links. With `prompt`: default 2, so statements connected to the task's concepts through one intermediate concept come too (similarity 1 = direct, 0.5 = through a hop). With an entity: 2 or 3 returns what the entity is connected to, by hop distance (`connected`: node, hop, via), with the statements on those links; omitted, every statement that mentions it.",
	);

const memoryLanguageField = z
	.string()
	.optional()
	.describe(
		"Processing language (e.g. 'EN', 'DE', 'FR', 'AUTO'). Only when the content is not in the account's default language.",
	);

const memoryScopeField = z
	.enum(["topic", "personal"])
	.optional()
	.describe(
		"Which kept memory to use instead of a free graphName: 'topic' (facts about an outside subject, client or case; needs `topic`) or 'personal' (the user's own preferences and setup). The graph is named for you (memory-<topic> / personal-<user>) and must have been enabled with enable_memory.",
	);

const memoryTopicField = z
	.string()
	.min(1)
	.optional()
	.describe(
		"Topic name when scope is 'topic' (e.g. the client, case or subject). Use the same name every time for the same topic.",
	);

export const AddMemorySchema = z.object({
	scope: memoryScopeField,
	topic: memoryTopicField,
	language: memoryLanguageField,
	confirm: z
		.boolean()
		.default(false)
		.describe(
			"Only with `scope`: false (default) = dry run that returns what would be written; show it to the user and ask. true = write. Ignored with graphName, which writes immediately.",
		),
	graphName: z
		.string()
		.min(1, "Graph name must be non-empty when provided")
		.max(28, "Graph name must be less than 28 characters")
		.optional()
		.describe(
			`Without \`scope\`: name of the graph to add the memory to in ${brand.name} - lowercase, dashes for spaces, no special characters. Auto-generate from the context of the conversation (if previously available) or use the name of the LLM client or project, or use the name the user explicitly provided or requested.`,
		),
	text: z
		.string()
		.optional()
		.describe(
			"Text that you'd like to analyze. Use new lines to separate separate statements, relations, and paragraphs in each text (but not the sentences). Detect the entities in every statement and use [[wikilinks]] syntax to mark them, unless the user explicitly requests automatic entity detection. Mark every important entity a statement names: usually 2-4 per statement, at least two. Provide either this or statements.",
		),
	statements: statementsField,
	categories: categoriesField.describe(SAVED_GRAPH_CATEGORIES_NOTE),
	categoriesAsNodes: categoriesAsNodesField,
	timestamps: timestampsField,
	includeStatements: z
		.boolean()
		.default(false)
		.describe(
			"Include processed statements in response (add only if needed for further analysis)",
		),
	multifractal: multifractalField,
	fractalExperimental: fractalExperimentalField,
	includeGraph: z
		.boolean()
		.default(false)
		.describe(
			"Include full graph structure in response (add only if needed for further analysis)",
		),
	addNodesAndEdges: z
		.boolean()
		.default(false)
		.describe(
			"Include nodes and edges in response (add only if needed for further analysis, not recommended for longer texts)",
		),
	modifyAnalyzedText: z
		.enum(["none", "detectEntities", "extractEntitiesOnly"])
		.default("extractEntitiesOnly")
		.describe(
			"Entity detection: none (normal, graph is build from the words,), extractEntitiesOnly (automatic entity extraction — default setting), detectEntities (mix entities and words - use if explicitly requested by the user or needed for further analysis)",
		),
});

export const AnalyzeTextSchemaBase = z.object({
	text: z
		.string()
		.optional()
		.describe(
			"Text that you'd like to analyze. Use new lines to separate separate statements or paragrams in each text (but not the sentences). Provide one of: this, url, or statements.",
		),
	url: z
		.string()
		.url()
		.optional()
		.describe(
			"URL to fetch content from (e.g. webpage or YouTube video transcript). Provide either this or text.",
		),
	statements: statementsField,
	categories: categoriesField,
	categoriesAsNodes: categoriesAsNodesField,
	timestamps: timestampsField,
	includeStatements: z
		.boolean()
		.default(false)
		.describe(
			"Include processed statements in response (add only if explicitly needed or if user requested the text of the URL / YouTube transcript)",
		),
	multifractal: multifractalField,
	fractalExperimental: fractalExperimentalField,
	includeGraph: z
		.boolean()
		.default(false)
		.describe(
			"Include full graph structure in response (add only if explicitly needed)",
		),
	addNodesAndEdges: z
		.boolean()
		.default(false)
		.describe(
			"Include nodes and edges in response (add only if explicitly needed, not recommended for longer texts)",
		),
	fullGraph: z
		.boolean()
		.default(false)
		.describe(
			"Return the complete non-compacted graph: all node attributes (degree, betweenness centrality, community), all edge attributes including context_matrix (which statements produced each edge, with weights), the nodes-to-statements map, and full statement metadata. Overrides includeGraph / addNodesAndEdges / compaction. Token-heavy — use only when the raw graph data is explicitly needed (e.g. export, rendering, or programmatic processing).",
		),
	includeGraphSummary: z
		.boolean()
		.default(false)
		.describe("Include AI-generated graph summary for RAG prompt augmentation"),
	modifyAnalyzedText: z
		.enum(["none", "detectEntities", "extractEntitiesOnly"])
		.default("none")
		.describe(entityDetectionDescription),
	wikilinksMode: WikilinksModeEnum.default("default").describe(
		wikilinksModeDescription,
	),
});
export const AnalyzeTextSchema = AnalyzeTextSchemaBase.refine(
	(data) =>
		(data.text !== undefined && data.text.trim().length > 0) ||
		(data.url !== undefined && data.url.length > 0) ||
		(data.statements !== undefined && data.statements.length > 0),
	{ message: "Provide text, url, or statements for analysis." },
);

export const AnalyzeTextSignatureSchemaBase = z.object({
	text: z
		.string()
		.optional()
		.describe(
			"Text whose signature to measure. Use new lines to separate paragraphs (not sentences). Provide one of: this, url, or statements. Under ~30 sentences the rhythm measures are noisy.",
		),
	url: z
		.string()
		.url()
		.optional()
		.describe(
			"URL to fetch content from (webpage or YouTube video transcript). Provide either this or text.",
		),
	statements: statementsField,
	categories: categoriesField,
	timestamps: timestampsField,
	includeExperimental: z
		.boolean()
		.default(false)
		.describe(
			"Also return the experimental fields of network_dynamics, with their readings: the label and all three DFA exponents (dfa_alpha_global, dfa_alpha1, dfa_alpha2) for every series, the graph radius, step_cv, step_lag1_autocorrelation, cluster_dwell_cv, words_per_sentence_cv, words_per_sentence_lag1_autocorrelation and prose_statements. Off by default: the default response carries the fields that can be interpreted reliably plus the ones still being evaluated. The experimental fields are less stable within a single text; use them for research and comparison across many texts. ai_likeness is computed from all of them either way; this only controls whether they are shown.",
		),
	multifractal: z
		.boolean()
		.default(false)
		.describe(
			"Compute the multifractal spectrum of each returned DFA series (adds ~0.5-1 s). Off by default: it is a research measure and is unreliable under 512 points.",
		),
	maxNodes: z
		.number()
		.int()
		.positive()
		.max(1000)
		.optional()
		.describe(
			"Maximum number of concepts kept in the graph (default 150). Words cut by the cap are dropped from the word path; raise it (e.g. 500) for long texts so the path is complete.",
		),
	modifyAnalyzedText: z
		.enum(["none", "detectEntities", "extractEntitiesOnly"])
		.default("none")
		.describe(
			"Entity detection: none (normal, recommended for signatures), detectEntities (mix entities and words), extractEntitiesOnly (entities only).",
		),
	wikilinksMode: WikilinksModeEnum.default("default").describe(
		wikilinksModeDescription,
	),
});
export const AnalyzeTextSignatureSchema = AnalyzeTextSignatureSchemaBase.refine(
	(data) =>
		(data.text !== undefined && data.text.trim().length > 0) ||
		(data.url !== undefined && data.url.length > 0) ||
		(data.statements !== undefined && data.statements.length > 0),
	{ message: "Provide text, url, or statements for analysis." },
);

export const AnalyzeExistingGraphSchemaBase = z.object({
	graphName: z
		.string()
		.min(1, "Graph name is required")
		.describe(
			`Name of an existing ${brand.name} graph in your account to retrieve`,
		),
	statementFilter: statementFilterField,
	userName: z
		.string()
		.optional()
		.describe(
			"Name of the user to analyze the graph for. Provide only if username is explicitly requested by the user and their public graph is requested, otherwise do not provide.",
		),
	includeStatements: z
		.boolean()
		.default(false)
		.describe(
			"Include processed statements in response (add only if explicitly needed)",
		),
	multifractal: multifractalField,
	fractalExperimental: fractalExperimentalField,
	includeGraph: z
		.boolean()
		.default(false)
		.describe(
			"Include full graph structure in response (add only if explicitly needed)",
		),
	addNodesAndEdges: z
		.boolean()
		.default(false)
		.describe(
			"Include nodes and edges in response (add only if explicitly needed, not recommended for longer texts)",
		),
	fullGraph: z
		.boolean()
		.default(false)
		.describe(
			"Return the complete non-compacted graph: all node attributes (degree, betweenness centrality, community), all edge attributes including context_matrix (which statements produced each edge, with weights), the nodes-to-statements map, and full statement metadata. Overrides includeGraph / addNodesAndEdges / compaction. Token-heavy — use only when the raw graph data is explicitly needed (e.g. export, rendering, or programmatic processing).",
		),
	includeGraphSummary: z
		.boolean()
		.default(false)
		.describe("Include AI-generated graph summary for RAG prompt augmentation"),
	modifyAnalyzedText: z
		.enum(["none", "detectEntities", "extractEntitiesOnly"])
		.default("none")
		.describe(entityDetectionDescription),
	wikilinksMode: SavedGraphWikilinksModeEnum.default("saved").describe(
		savedGraphAnalysisModeDescription,
	),
});
export const AnalyzeExistingGraphSchema = AnalyzeExistingGraphSchemaBase;

export const SearchExistingGraphsSchema = z.object({
	query: z
		.string()
		.min(1, "Search query is required")
		.describe(`Query to search for in existing ${brand.name} graphs`),
	contextNames: z
		.array(z.string())
		.default([])
		.describe(
			`Names of the existing ${brand.name} graphs to search in (array of strings, empty for all)`,
		),
	contextTypes: z
		.array(z.string())
		.default([])
		.describe(
			`Types of the existing ${brand.name} graphs to search in (array of strings, empty for all)`,
		),
});

export const getMemorySchema = z.object({
	scope: memoryScopeField,
	topic: memoryTopicField,
	language: memoryLanguageField,
	hops: memoryHopsField.describe(
		"Only with `scope`. How far to follow the graph's links. With `prompt`: default 2 (statements connected through one intermediate concept come too). With entityName: 2 or 3 returns what it is connected to, by hop distance (`connected`: node, hop, via), with the statements on those links; omitted, every statement that mentions it.",
	),
	prompt: z
		.string()
		.optional()
		.describe(
			"Only with `scope`: the task or question at hand; returns the most relevant statements (GraphRAG) plus an overview.",
		),
	limit: z
		.number()
		.int()
		.min(1)
		.max(50)
		.default(15)
		.describe("Only with `scope`: maximum number of statements to return."),
	entityName: z
		.string()
		.default("")
		.describe(
			`Name of the entity to get relations for from the ${brand.name} memory, use [[wikilinks]] syntax to mark the entity, replace spaces with underscores. Leave if contextMemoryName is provided.`,
		),
	memoryContextName: z
		.string()
		.default("")
		.describe(
			`Name of the existing ${brand.name} memory graph to search in if requested or needed from the context (can be left empty to search in all memory graphs)`,
		),
});

export const SearchExistingGraphsFetchSchema = z.object({
	id: z
		.string()
		.min(1, "ID of the Search Result is required")
		.describe(
			"ID of the search result to retrieve (username:graph_name:search_query",
		),
});

export const GenerateContentGapsSchemaBase = z.object({
	text: z
		.string()
		.optional()
		.describe(
			"Text that you'd like to retrieve content gaps from using knowledge graph analysis. Use new lines to separate separate statements or paragrams in each text (but not the sentences). Provide one of: text, url, or graphName.",
		),
	url: z
		.string()
		.url()
		.optional()
		.describe(
			"URL to fetch content from or YouTube video URL to fetch transcript. Provide one of: text, url, statements, or graphName.",
		),
	statements: statementsField,
	categories: categoriesField,
	categoriesAsNodes: categoriesAsNodesField,
	timestamps: timestampsField,
	graphName: z
		.string()
		.min(1, "Graph name must be non-empty when provided")
		.optional()
		.describe(
			`Name of an existing ${brand.name} graph to use. Provide one of: text, url, or graphName.`,
		),
	statementFilter: statementFilterField,
});
export const GenerateContentGapsSchema = GenerateContentGapsSchemaBase.refine(
	(data) =>
		(data.text !== undefined && data.text.trim().length > 0) ||
		(data.url !== undefined && data.url.length > 0) ||
		(data.graphName !== undefined && data.graphName.trim().length > 0),
	{ message: "Provide either text, url, or graphName for analysis." },
);

export const generateContextualHintSchemaBase = z.object({
	text: z
		.string()
		.optional()
		.describe(
			"Text that you'd like to get an overview of to augment RAG retrieval and text analysis. Use new lines to separate separate statements or paragrams in each text (but not the sentences). Provide one of: text, url, or graphName.",
		),
	url: z
		.string()
		.url()
		.optional()
		.describe(
			"URL to fetch content from or YouTube video URL to fetch transcript. Provide one of: text, url, statements, or graphName.",
		),
	statements: statementsField,
	categories: categoriesField,
	categoriesAsNodes: categoriesAsNodesField,
	timestamps: timestampsField,
	graphName: z
		.string()
		.min(1, "Graph name must be non-empty when provided")
		.optional()
		.describe(
			`Name of an existing ${brand.name} graph to use. Provide one of: text, url, or graphName.`,
		),
	statementFilter: statementFilterField,
	userName: z
		.string()
		.optional()
		.describe(
			"Name of the user who created the public graph. Provide only if username is explicitly requested by the user and their public graph is requested, otherwise do not provide.",
		),
});
export const generateContextualHintSchema =
	generateContextualHintSchemaBase.refine(
		(data) =>
			(data.text !== undefined && data.text.trim().length > 0) ||
			(data.url !== undefined && data.url.length > 0) ||
			(data.graphName !== undefined && data.graphName.trim().length > 0) ||
			(data.statements !== undefined && data.statements.length > 0),
		{ message: "Provide text, url, statements, or graphName for analysis." },
	);

export const GenerateOntologyGraphSchema = z.object({
	prompt: z
		.string()
		.optional()
		.describe(
			"A topic or short prompt to generate a reasoning ontology for, e.g. 'build an ontology on AI attention mechanisms' or 'the main principles of Ray Dalio applied to investment'. Sent to the AI as-is in one call. Provide exactly one of: prompt, text, sourceGraphName.",
		),
	text: z
		.string()
		.optional()
		.describe(
			"A long text, document, or structure map of a project (file tree, imports, exports, docstring headlines) to EXTRACT an ontology from. Chunked server-side (see chunkSize); every chunk's ontology is appended to the same graph. Provide exactly one of: prompt, text, sourceGraphName.",
		),
	sourceGraphName: z
		.string()
		.optional()
		.describe(
			`Name of an existing ${brand.name} graph whose statements are the source: they are read back, chunked, and an ontology is generated from each chunk into the graph named by graphName. Use it to condense a fully ingested repo, vault, or corpus graph (e.g. repo-<project>-docs or repo-<project>-structure) into an ontology, or — with ontologyMode 'procedural' — into a digest of how the project works. Provide exactly one of: prompt, text, sourceGraphName.`,
		),
	statementFilter: statementFilterField,
	ontologyMode: z
		.enum(["general", "codebase", "procedural"])
		.default("general")
		.describe(
			"'general' (default): entities and relations of any domain. 'codebase': the source is a software project's structure map or code documentation — entities are modules/files, functions, classes, data stores, external services, configuration, and the domain concepts they implement; relations favour dependsOn / partOf / exposes / calls / stores / implements. 'procedural': instead of an ontology, write a DIGEST of how the project works — one prose statement per line with [[wikilinks]] on the modules, concepts, and files involved, each ending with its type in [brackets] — [principles], [rules], [procedures], [handoffs], [main_ideas], [gaps] — which is saved as the statement's category; save it as repo-<project>-digest or vault-<project>-digest and feed it to optimize_knowledge_base. Use it when the content already lives in a graph (docs, structure, notes) and nobody can or should re-read the files. Applies to text and sourceGraphName inputs.",
		),
	chunkSize: z
		.number()
		.int()
		.min(2000)
		.max(40000)
		.default(12000)
		.describe(
			"Characters per chunk for text / sourceGraphName inputs (split on line boundaries). Smaller chunks give more detailed, more expensive ontologies. Default 12000.",
		),
	relations: z
		.array(z.string().trim().min(1))
		.optional()
		.describe(
			"Your own relation codes to use instead of the default ones ([isA], [partOf], [hasAttribute], [relatedTo], [dependentOn], [causes], [locatedIn], [occursAt], [derivedFrom], [opposes]), e.g. ['causes', 'blocks', 'enables']. Square brackets are optional. Applied to every chunk of every source. Ignored in ontologyMode 'procedural', whose statements carry type tags, not relations.",
		),
	instructions: z
		.string()
		.optional()
		.describe(
			"The user's own instructions for the AI model, e.g. 'only people and organizations' or 'focus on the 1950-1970 period'. Sent with every chunk. They can change which entities and relations to include, the scope and the number of statements, but not the output format.",
		),
	graphName: z
		.string()
		.optional()
		.describe(
			`Name of the ${brand.name} graph to save the ontology to. Only used when saveGraph is true. If omitted, a name is auto-generated from the prompt. Note: saving to a name that already exists appends the new statements to that graph rather than replacing it.`,
		),
	modelToUse: z
		.enum(AI_MODELS)
		.default(DEFAULT_GRAPH_MODEL)
		.describe(
			"AI model used to generate the ontology. More capable models (claude-opus-5-5, claude-fable-5-1, gpt-6.1-terra) produce richer, more accurate ontologies; the -mini and -lite variants are faster and cheaper. Default: claude-opus-5-5." + MODEL_PROVIDER_NOTE,
		),
	saveGraph: z
		.boolean()
		.default(true)
		.describe(
			`Whether to save the generated ontology as a persistent ${brand.name} graph (true by default). When true, the graph is stored under your account and a link is returned. Set to false if the user explicitly asks not to save, or when you only need a one-off AI ontology overview of a topic for the current context that won't be reused later — in that case the generated ontology statements are returned directly without being persisted.`,
		),
	multifractal: multifractalField,
	fractalExperimental: fractalExperimentalField,
	includeGraph: z
		.boolean()
		.default(false)
		.describe(
			"Include the compact graph structure — nodes (entities), edges (relations between them), and clusters — in the response. False by default to keep the response small; the ontology statements and analytics usually carry what's needed. Set to true when you also want to inspect the node/edge structure or render it.",
		),
	fullGraph: z
		.boolean()
		.default(false)
		.describe(
			"Return the complete non-compacted graph: all node attributes (degree, betweenness centrality, community), all edge attributes including context_matrix (which statements produced each edge, with weights), and the nodes-to-statements map. Implies includeGraph and overrides compaction. Token-heavy — use only when the raw graph data is explicitly needed (e.g. export, rendering, or programmatic processing).",
		),
	maxNodes: z
		.number()
		.int()
		.positive()
		.max(1000)
		.optional()
		.describe(
			"Maximum number of concepts (nodes) in the generated graph. Default 150 — the most relevant nodes are kept and the rest dropped. Increase (e.g. 500) for large ontologies when a more complete graph is explicitly needed; response size grows accordingly. Omit to use the default.",
		),
	includeAnalytics: z
		.boolean()
		.default(true)
		.describe(
			"Include graph analytics — main topical clusters, content gaps, top influential nodes / concepts, top relations, conceptual gateways, and network statistics — derived from the generated ontology. True by default. Use this to get insights from the graph: keep it on when you need to understand the structure, gaps, or key concepts; turn off to save context space when you only need the raw ontology statements (see includeStatements) or the graph link.",
		),
	includeStatements: z
		.boolean()
		.default(true)
		.describe(
			"Include the ontology statements — the entity-relation statements the AI generated, in their final post-processing shape as stored in the graph — in the response (the ontologyStatements array). True by default so you can read the generated ontology. Set to false to save context space when you only need the analytics and/or the saved graph link, not the underlying statements.",
		),
});

export const AnalyzeLlmResultsSchema = z.object({
	prompt: z
		.string()
		.min(1, "Provide a topic or question to analyze")
		.describe(
			"The topic or question to analyze. The LLM is asked to describe it, and the resulting text is turned into a knowledge graph that reveals how the LLM 'sees' the topic — main concepts, clusters, gaps, relations. Useful for probing LLM bias, surfacing the implicit structure of a model's view on a subject, or comparing how different models frame the same topic.",
		),
	graphName: z
		.string()
		.optional()
		.describe(
			`Name of the ${brand.name} graph to save the LLM overview to. Only used when saveGraph is true. If omitted, a name is auto-generated from the prompt. Note: saving to a name that already exists appends the new statements to that graph rather than replacing it.`,
		),
	modelToUse: z
		.enum(AI_MODELS)
		.default(DEFAULT_GRAPH_MODEL)
		.describe(
			"AI model whose view of the topic is being analyzed. Pick the model the user is curious about — different models surface different framings. Default: claude-opus-5-5." + MODEL_PROVIDER_NOTE,
		),
	modifyAnalyzedText: z
		.enum(["none", "detectEntities", "extractEntitiesOnly"])
		.default("none")
		.describe(
			"How the LLM output is parsed into the graph. 'none' (default) = plain word co-occurrence (contextType STANDARD); 'detectEntities' = mix named entities with words (contextType WIKILINKS, best balanced overview); 'extractEntitiesOnly' = entity-only graph (contextType WIKILINKS, cleanest entity view).",
		),
	answerMode: z
		.enum(["overview", "modelAnswers"])
		.default("overview")
		.describe(
			"'overview' (default): the model describes the topic in a set of statements — how it frames the subject. 'modelAnswers': what AI models say, for LLMO and content planning — the model lists the questions people ask an AI assistant about the topic (recommendation, comparison, alternatives, how-to, problem, cost, trust, definition) and answers each as it would in a new chat, naming the brands and sources it would name. Every statement is tagged with its question and 'intent: <type>' as categories, so the saved graph can be filtered by them, and the response groups the answers by question (modelAnswers). Takes no instructions: it records what the model says on its own.",
		),
	instructions: z
		.string()
		.optional()
		.describe(
			"Only with answerMode 'overview'. The user's own instructions for the AI model, e.g. 'focus on open-source tools' or 'only the period after 2020'. They can change the scope, the angle and the number of statements, but not the output format. Ignored in 'modelAnswers'.",
		),
	saveGraph: z
		.boolean()
		.default(false)
		.describe(
			`Whether to save the LLM overview as a persistent ${brand.name} graph (false by default). Set to true when the user wants to keep the graph, filter it in the app, or reuse it later; leave it false if the user asks not to save, or when you only need a one-off look at how the LLM frames the topic for the current conversation.`,
		),
	multifractal: multifractalField,
	fractalExperimental: fractalExperimentalField,
	includeGraph: z
		.boolean()
		.default(false)
		.describe(
			"Include the compact graph structure — nodes, edges, clusters — in the response. False by default for this tool to keep the response small (the LLM overview is typically about insights, not the raw graph). Set to true when you also want to inspect the node/edge structure or render it.",
		),
	includeAnalytics: z
		.boolean()
		.default(true)
		.describe(
			"Include graph analytics — main topical clusters, content gaps, top influential nodes / concepts, top relations, conceptual gateways, and network statistics — derived from the LLM output. True by default, because the whole point of this tool is the insights about how the LLM frames the topic. Set to false to save context space when you only need the raw LLM statements (see includeStatements) or the graph link.",
		),
	includeStatements: z
		.boolean()
		.default(true)
		.describe(
			"Include the LLM statements — the individual completions the model produced about the topic, in their final post-processing shape as stored in the graph — in the response (the llmStatements array). True by default so you can read what the model actually said. Set to false to save context space when you only need the analytics and/or the saved graph link, not the underlying text.",
		),
});

export const GenerateTopicalClustersSchemaBase = z.object({
	text: z
		.string()
		.optional()
		.describe(
			"Text that you'd like to retrieve topics and topical clusters from using knowledge graph analysis. Use new lines to separate separate statements or paragrams in each text (but not the sentences). Provide one of: text, url, or graphName.",
		),
	url: z
		.string()
		.url()
		.optional()
		.describe(
			"URL to fetch content from or YouTube video URL to fetch transcript. Provide one of: text, url, statements, or graphName.",
		),
	statements: statementsField,
	categories: categoriesField,
	categoriesAsNodes: categoriesAsNodesField,
	timestamps: timestampsField,
	graphName: z
		.string()
		.min(1, "Graph name must be non-empty when provided")
		.optional()
		.describe(
			`Name of an existing ${brand.name} graph to use. Provide one of: text, url, or graphName.`,
		),
	statementFilter: statementFilterField,
	userName: z
		.string()
		.optional()
		.describe(
			"Name of the user who created the public graph. Provide only if username is explicitly requested by the user and their public graph is requested, otherwise do not provide.",
		),
	generateTopicalSummaries: z
		.boolean()
		.optional()
		.default(true)
		.describe(
			"Generates AI-powered summaries of each topical cluster (returned as topicalClusterSummaries), summarizing the discourse each cluster represents — useful for SEO-optimized content creation. True by default. Set to false to increase processing speed or if the summary request fails.",
		),
});
export const GenerateTopicalClustersSchema =
	GenerateTopicalClustersSchemaBase.refine(
		(data) =>
			(data.text !== undefined && data.text.trim().length > 0) ||
			(data.url !== undefined && data.url.length > 0) ||
			(data.graphName !== undefined && data.graphName.trim().length > 0) ||
			(data.statements !== undefined && data.statements.length > 0),
		{ message: "Provide text, url, statements, or graphName for analysis." },
	);

// Which clusters the AI works on (the API's `optimize` query parameter). The
// default follows the graph's insight clusters, chosen from its structure.
const OPTIMIZE_MODE_OPTIMIZE =
	"'optimize' (default): the graph's insight clusters, picked from its structure to move it toward a balanced, diversified shape — in a biased or focused graph the least influential clusters across a gap, in a diversified graph the widest gap, in a dispersed graph the most influential clusters across a gap";
const OPTIMIZE_MODE_DEVELOP =
	"'develop': all the main topical clusters, to develop what the content already covers";
const OPTIMIZE_MODE_LATENT =
	"'latent': the least represented clusters, to bring out topics that are present but under-developed";
const OPTIMIZE_MODE_GAP =
	"'gap': the widest structural gap, whatever the state of the graph";
const INSIGHT_CLUSTERS_RETURNED =
	"The response lists the insight clusters as insightClusters, one line per gap depth.";

const researchOptimizeField = (what: string) =>
	z
		.enum(["optimize", "gap", "develop", "latent"])
		.default("optimize")
		.describe(
			`Which clusters the ${what} are generated from. ${OPTIMIZE_MODE_OPTIMIZE}. ${OPTIMIZE_MODE_GAP}. ${OPTIMIZE_MODE_DEVELOP}. ${OPTIMIZE_MODE_LATENT}. ${INSIGHT_CLUSTERS_RETURNED}`,
		);

const researchGapDepthField = (what: string) =>
	z
		.number()
		.default(0)
		.describe(
			`Which gap to generate ${what} for: 0 is the first, higher numbers reach less prominent ones. With optimize 'optimize' it selects the insight clusters at that depth, with 'gap' the next widest gap.`,
		);

export const GenerateResearchQuestionsSchemaBase = z.object({
	text: z
		.string()
		.optional()
		.describe(
			"Text that you'd like to generate research questions from. Use new lines to separate separate statements or paragrams in each text (but not the sentences). Provide one of: text, url, or graphName.",
		),
	url: z
		.string()
		.url()
		.optional()
		.describe(
			"URL to fetch content from or YouTube video URL to fetch transcript. Provide one of: text, url, statements, or graphName.",
		),
	statements: statementsField,
	categories: categoriesField,
	categoriesAsNodes: categoriesAsNodesField,
	timestamps: timestampsField,
	graphName: z
		.string()
		.min(1, "Graph name must be non-empty when provided")
		.optional()
		.describe(
			`Name of an existing ${brand.name} graph in your account to generate research questions from. Provide one of: text, url, or graphName.`,
		),
	statementFilter: statementFilterField,
	userName: z
		.string()
		.optional()
		.describe(
			"Name of the user who created the public graph. Provide only if username is explicitly requested by the user and their public graph is requested, otherwise do not provide.",
		),
	useSeveralGaps: z
		.boolean()
		.default(false)
		.describe("Generate questions for several content gaps found in text"),
	optimize: researchOptimizeField("questions"),
	gapDepth: researchGapDepthField("questions"),
	includeGraphSummary: z
		.boolean()
		.default(false)
		.describe(
			"Include graph summary string in the response to provide additional information about the text knowledge graph structure",
		),
	modelToUse: z
		.enum(AI_MODELS)
		.default(DEFAULT_AI_MODEL)
		.describe(
			"AI model to use for generating research questions. Default: gpt-6.1-terra." + MODEL_PROVIDER_NOTE,
		),
});

export const GenerateResearchQuestionsSchema =
	GenerateResearchQuestionsSchemaBase.refine(
		(data) =>
			(data.text !== undefined && data.text.trim().length > 0) ||
			(data.url !== undefined && data.url.length > 0) ||
			(data.graphName !== undefined && data.graphName.trim().length > 0) ||
			(data.statements !== undefined && data.statements.length > 0),
		{ message: "Provide text, url, statements, or graphName for analysis." },
	);

export const GenerateResearchIdeasSchemaBase = z.object({
	text: z
		.string()
		.optional()
		.describe(
			"Text that you'd like to generate research ideas from based on the content gaps identified between the topical clusters inside the text. Use new lines to separate separate statements or paragrams in each text (but not the sentences). Provide one of: text, url, or graphName.",
		),
	url: z
		.string()
		.url()
		.optional()
		.describe(
			"URL to fetch content from or YouTube video URL to fetch transcript. Provide one of: text, url, statements, or graphName.",
		),
	statements: statementsField,
	categories: categoriesField,
	categoriesAsNodes: categoriesAsNodesField,
	timestamps: timestampsField,
	graphName: z
		.string()
		.min(1, "Graph name must be non-empty when provided")
		.optional()
		.describe(
			`Name of an existing ${brand.name} graph to use. Provide one of: text, url, or graphName.`,
		),
	statementFilter: statementFilterField,
	userName: z
		.string()
		.optional()
		.describe(
			"Name of the user who created the public graph. Provide only if username is explicitly requested by the user and their public graph is requested, otherwise do not provide.",
		),
	useSeveralGaps: z
		.boolean()
		.default(false)
		.describe("Generate ideas for several content gaps found in text"),
	optimize: researchOptimizeField("ideas"),
	gapDepth: researchGapDepthField("ideas"),
	shouldTranscend: z
		.boolean()
		.default(false)
		.describe(
			"Generate ideas that transcend and go beyond the content of the text and relate to a broader discourse. Only run if explicitly requested by the user to go beyond the text and relate to a broader discourse",
		),
	responseType: z
		.enum(["response", "idea"])
		.default("response")
		.describe(
			"Type of response to generate: 'response' — generates a response based on the gaps identified; 'idea' — generate an business idea that bridges the gap.",
		),
	includeGraphSummary: z
		.boolean()
		.default(false)
		.describe(
			"Include graph summary string in the response to provide additional information about the text knowledge graph structure",
		),
	modelToUse: z
		.enum(AI_MODELS)
		.default(DEFAULT_AI_MODEL)
		.describe(
			"AI model to use for generating research ideas. Default: gpt-6.1-terra." + MODEL_PROVIDER_NOTE,
		),
});
export const GenerateResearchIdeasSchema =
	GenerateResearchIdeasSchemaBase.refine(
		(data) =>
			(data.text !== undefined && data.text.trim().length > 0) ||
			(data.url !== undefined && data.url.length > 0) ||
			(data.graphName !== undefined && data.graphName.trim().length > 0) ||
			(data.statements !== undefined && data.statements.length > 0),
		{ message: "Provide text, url, statements, or graphName for analysis." },
	);

export const OptimizeTextStructureSchemaBase = z.object({
	fractalExperimental: fractalExperimentalField,
	text: z
		.string()
		.optional()
		.describe(
			"Text that you'd like to optimize the structure of by analyzing its bias and coherence using knowledge graph analysis. Use new lines to separate separate statements or paragrams in each text (but not the sentences). Provide one of: text, url, or graphName.",
		),
	url: z
		.string()
		.url()
		.optional()
		.describe(
			"URL to fetch content from or YouTube video URL to fetch transcript. Provide one of: text, url, statements, or graphName.",
		),
	statements: statementsField,
	categories: categoriesField,
	categoriesAsNodes: categoriesAsNodesField,
	timestamps: timestampsField,
	graphName: z
		.string()
		.min(1, "Graph name must be non-empty when provided")
		.optional()
		.describe(
			`Name of an existing ${brand.name} graph to use. Provide one of: text, url, or graphName.`,
		),
	statementFilter: statementFilterField,
	responseType: z
		.enum(["response", "idea", "question", "transcend"])
		.default("response")
		.describe(
			"Type of response to generate: 'response' — generates a response based on the gaps identified; 'idea' — generate a business idea that bridges the gap; 'question' — generate questions that focus on this context; 'transcend' — generate responses that go beyond the text and relate to a broader discourse.",
		),
	modelToUse: z
		.enum(AI_MODELS)
		.default(DEFAULT_AI_MODEL)
		.describe(
			"AI model to use for generating optimization suggestions. Default: gpt-6.1-terra." + MODEL_PROVIDER_NOTE,
		),
});
export const OptimizeTextStructureSchema =
	OptimizeTextStructureSchemaBase.refine(
		(data) =>
			(data.text !== undefined && data.text.trim().length > 0) ||
			(data.url !== undefined && data.url.length > 0) ||
			(data.graphName !== undefined && data.graphName.trim().length > 0) ||
			(data.statements !== undefined && data.statements.length > 0),
		{ message: "Provide text, url, statements, or graphName for analysis." },
	);

export const OptimizeReasoningSchemaBase = z.object({
	fractalExperimental: fractalExperimentalField,
	text: z
		.string()
		.optional()
		.describe(
			"The current reasoning trace or chat conversation to analyze structurally. Paste the model's own chain-of-thought / reasoning output, the running dialogue with the user, or both concatenated. Use new lines to separate distinct reasoning steps, turns, or paragraphs (but not individual sentences). Provide either this or statements.",
		),
	statements: statementsField,
	categories: categoriesField,
	categoriesAsNodes: categoriesAsNodesField,
	timestamps: timestampsField,
	modelToUse: z
		.enum(AI_MODELS)
		.default(DEFAULT_AI_MODEL)
		.describe(
			"AI model to use for generating the reasoning-optimization suggestions. Default: gpt-6.1-terra." + MODEL_PROVIDER_NOTE,
		),
});
export const OptimizeReasoningSchema = OptimizeReasoningSchemaBase;

export const DevelopLatentConceptsSchemaBase = z.object({
	text: z
		.string()
		.optional()
		.describe(
			"Text that you'd like to develop based on the latent concepts that connect this text to a broader discourse. Use new lines to separate separate statements or paragrams in each text (but not the sentences). Provide one of: text, url, or graphName.",
		),
	url: z
		.string()
		.url()
		.optional()
		.describe(
			"URL to fetch content from or YouTube video URL to fetch transcript. Provide one of: text, url, statements, or graphName.",
		),
	statements: statementsField,
	categories: categoriesField,
	categoriesAsNodes: categoriesAsNodesField,
	timestamps: timestampsField,
	graphName: z
		.string()
		.min(1, "Graph name must be non-empty when provided")
		.optional()
		.describe(
			`Name of an existing ${brand.name} graph to use. Provide one of: text, url, or graphName.`,
		),
	statementFilter: statementFilterField,
	requestMode: z
		.enum(["question", "transcend"])
		.default("transcend")
		.describe(
			"Request mode: 'question' — generate questions that focus on this context; 'transcend' — generate responses that transcend and go beyond the content of the text and relate to a broader discourse.",
		),
	modelToUse: z
		.enum(AI_MODELS)
		.default(DEFAULT_AI_MODEL)
		.describe(
			"AI model to use for generating the latent topics or conceptual bridges. Default: gpt-6.1-terra." + MODEL_PROVIDER_NOTE,
		),
});
export const DevelopLatentConceptsSchema =
	DevelopLatentConceptsSchemaBase.refine(
		(data) =>
			(data.text !== undefined && data.text.trim().length > 0) ||
			(data.url !== undefined && data.url.length > 0) ||
			(data.graphName !== undefined && data.graphName.trim().length > 0) ||
			(data.statements !== undefined && data.statements.length > 0),
		{ message: "Provide text, url, statements, or graphName for analysis." },
	);

export const RetrieveContextForPromptFromGraphSchema = z.object({
	graphName: z
		.string()
		.min(1, "Graph name is required")
		.describe(
			`Name of the existing ${brand.name} graph in your account to retrieve`,
		),
	statementFilter: statementFilterField,
	userName: z
		.string()
		.optional()
		.describe(
			"Name of the user to retrieve context for. Provide only if username is explicitly requested by the user and their public graph is requested, otherwise do not provide.",
		),
	prompt: z
		.string()
		.min(1, "Prompt is required")
		.describe("Prompt to retrieve context for from the graph"),
	compactStatements: z
		.boolean()
		.default(false)
		.describe(
			"Make statements compact by removing categories and other metadata",
		),
	includeGraphSummary: z
		.boolean()
		.default(true)
		.describe(
			"Include graph summary string in the response to provide additional context",
		),
	extendedGraphSummary: z
		.boolean()
		.default(false)
		.describe(
			"Include extended graph summary object in the response for additional detailed context",
		),
	includeGraph: z
		.boolean()
		.default(false)
		.describe(
			"Include graph in the response to provide underlying knowledge graph structure",
		),
	hops: z
		.number()
		.int()
		.min(1)
		.max(3)
		.default(1)
		.describe(
			"How far from the prompt's concepts to retrieve. 1 = statements sharing a concept with the prompt; 2 = also statements connected through one intermediate concept (similarityScore 1 = direct, 1/hops = through a hop). Use 2 for a question about one concept and what it relates to.",
		),
	topK: z
		.number()
		.int()
		.min(1)
		.max(50)
		.optional()
		.describe(
			"How many statements to return. Leave it out to get the statements that fit in tokenBudget instead, which is the default.",
		),
	tokenBudget: z
		.number()
		.int()
		.min(200)
		.max(8000)
		.optional()
		.describe(
			"How much text to return, in tokens (about 4 characters each): the best-matching statements that fit, at least 8, half of them the closest to the prompt in meaning and half the ones linked to them in the graph. Default 2000. Decides over topK when both are given. Raise it for a broad question on a large graph.",
		),
	focus: z
		.enum(["balanced", "focused", "diverse"])
		.default("balanced")
		.describe(
			"Which statements to prefer. balanced (default) for most questions: the closest to the prompt, with some that connect topics. focused for exact facts, names or numbers: only the closest. diverse for overviews, brainstorming or connections between topics: follows the graph further and prefers statements that bridge topics.",
		),
	wikilinksMode: SavedGraphWikilinksModeEnum.default("saved").describe(
		savedGraphWikilinksModeDescription,
	),
	maxNodes: z
		.number()
		.int()
		.min(150)
		.max(1000)
		.optional()
		.describe(
			"How many of the graph's most connected nodes the prompt can match (default 150, max 1000). Raise it only when too few statements are found or the user asks for a broader search; larger values are slower.",
		),
});

export const GetNodeNeighborhoodSchema = z.object({
	graphName: z
		.string()
		.min(1, "Graph name is required")
		.describe(`Name of the existing ${brand.name} graph in your account`),
	statementFilter: statementFilterField,
	node: z
		.union([z.string().min(1), z.array(z.string().min(1)).min(1).max(5)])
		.describe(
			"The concept to look up, with or without [[ ]] (case, spaces and hyphens don't matter). Several spellings of one concept can be passed together, e.g. [\"gpu\", \"gpus\"].",
		),
	hops: z
		.number()
		.int()
		.min(1)
		.max(3)
		.default(2)
		.describe(
			"How many steps away to go: 1 = the concepts it is directly linked to; 2 = also the concepts linked to those; 3 = one step further.",
		),
	maxNeighbors: z
		.number()
		.int()
		.min(1)
		.max(200)
		.default(30)
		.describe("Maximum number of connected concepts to return, nearest and strongest first"),
	includeStatements: z
		.boolean()
		.default(true)
		.describe("Include the statements on those links (with their categories and hop distance)"),
	wikilinksMode: SavedGraphWikilinksModeEnum.default("saved").describe(
		savedGraphWikilinksModeDescription,
	),
});

export const GetGraphAroundTermSchema = z.object({
	terms: z
		.union([z.string().min(1), z.array(z.string().min(1)).min(1).max(5)])
		.describe(
			"The term to look up — a word, a [[concept]] or an entity name, with or without [[ ]] — or several terms (at most 5): the statements that contain all of them (matchAll, the default) or any of them.",
		),
	matchAll: z
		.boolean()
		.default(true)
		.describe(
			"With several terms: true (default) takes only the statements that contain all of them — their shared context; false takes the statements that contain any of them — their contexts merged into one graph.",
		),
	graphNames: z
		.array(z.string().min(1))
		.default([])
		.describe(
			`Which ${brand.name} graphs to search: one name for one graph, several names for those graphs, empty (the default) for every graph in the account.`,
		),
	removeTerms: z
		.boolean()
		.default(true)
		.describe(
			"Leave the terms out of the graph (default), so the clusters and gaps describe the context around them rather than the terms themselves. false keeps them in, to see what they bridge.",
		),
	includeGraph: z
		.boolean()
		.default(true)
		.describe(
			"Include the compact graph (nodes with their betweenness, weighted edges) next to the statistics; the statistics and the summary come either way.",
		),
	includeStatements: z
		.boolean()
		.default(false)
		.describe(
			"Include the statements that were found, each with the graph it came from and its cluster.",
		),
	maxNodes: z
		.number()
		.int()
		.min(10)
		.max(2000)
		.default(150)
		.describe("How many of the most important nodes the graph keeps."),
	wikilinksMode: TermGraphWikilinksModeEnum.default("account").describe(
		termGraphWikilinksModeDescription,
	),
});

export const GenerateResponsesFromGraphSchemaBase = z.object({
	graphName: z
		.string()
		.min(1, "Graph name must be non-empty when provided")
		.optional()
		.describe(
			`Name of an existing ${brand.name} graph in your account to retrieve. Provide one of: text, url, or graphName.`,
		),
	statementFilter: statementFilterField,
	userName: z
		.string()
		.optional()
		.describe(
			"Name of the user who created the public graph. Provide only if username is explicitly requested by the user and their public graph is requested, otherwise do not provide.",
		),
	text: z
		.string()
		.optional()
		.describe(
			"Text that you'd like to generate responses from. Use new lines to separate separate statements or paragrams in each text (but not the sentences). Provide one of: text, url, or graphName.",
		),
	url: z
		.string()
		.url()
		.optional()
		.describe(
			"URL to fetch content from or YouTube video URL to fetch transcript. Provide one of: text, url, statements, or graphName.",
		),
	statements: statementsField,
	categories: categoriesField,
	categoriesAsNodes: categoriesAsNodesField,
	timestamps: timestampsField,
	prompt: z
		.string()
		.min(1, "Prompt is required")
		.describe("Prompt to generate responses to from the graph"),
	modelToUse: z
		.enum(AI_MODELS)
		.default(DEFAULT_AI_MODEL)
		.describe(
			"AI model to use for generating the response. Default: gpt-6.1-terra." + MODEL_PROVIDER_NOTE,
		),
});
export const GenerateResponsesFromGraphSchema =
	GenerateResponsesFromGraphSchemaBase.refine(
		(data) =>
			(data.text !== undefined && data.text.trim().length > 0) ||
			(data.url !== undefined && data.url.length > 0) ||
			(data.graphName !== undefined && data.graphName.trim().length > 0) ||
			(data.statements !== undefined && data.statements.length > 0),
		{ message: "Provide text, url, statements, or graphName for analysis." },
	);

// This is used for adding options later to each tool
export const GenerateGeneralGraphSchema = z.object({
	text: z
		.string()
		.min(1, "Text is required for analysis")
		.describe(
			"Text that you'd like to analyze. Use new lines to separate separate statements or paragrams in each text (but not the sentences).",
		),
	doNotSave: z
		.boolean()
		.default(true)
		.describe(`Don't save the text to the ${brand.name} graph`),
	addStats: z.boolean().default(true).describe("Include network statistics"),
	includeStatements: z
		.boolean()
		.default(true)
		.describe(
			"Include processed statements in response (add only if explicitly needed)",
		),
	includeGraph: z
		.boolean()
		.default(false)
		.describe(
			"Include full graph structure in response (add only if explicitly needed)",
		),
	addNodesAndEdges: z
		.boolean()
		.default(false)
		.describe(
			"Include nodes and edges in response (add only if explicitly needed, not recommended for longer texts)",
		),
	includeGraphSummary: z
		.boolean()
		.default(true)
		.describe("Include AI-generated graph summary for RAG prompt augmentation"),
	extendedGraphSummary: z
		.boolean()
		.default(true)
		.describe("Include extended graph summary"),
	aiTopics: z
		.boolean()
		.default(true)
		.describe("Generate AI names for topics (uses OpenAI)"),
	modifyAnalyzedText: z
		.enum(["none", "detectEntities", "extractEntitiesOnly"])
		.default("none")
		.describe(entityDetectionDescription),
});

/** Shared context item: one of { text }, { statements }, { url }, or { graphName }. Used by overlap and difference tools. */
const contextItemTextUrlOrGraphSchema = z.union([
	z
		.object({
			text: z
				.string()
				.min(1, "Text is required for analysis")
				.describe(
					"Text content - use new lines to separate statements (but not sentences).",
				),
		})
		.strict()
		.describe("Context from plain text."),
	z
		.object({
			statements: z
				.array(z.string().min(1))
				.min(1)
				.describe("Short discrete statements, one unit of analysis each."),
			categories: categoriesField,
			timestamps: timestampsField,
		})
		.strict()
		.describe(
			"Context from short discrete statements. Categories and timestamps apply only when every context uses statements; otherwise the statements are joined into text.",
		),
	z
		.object({
			url: z
				.string()
				.min(1, "URL is required")
				.url("Must be a valid URL")
				.describe("URL to fetch content from (or YouTube transcript)."),
		})
		.strict()
		.describe("Context from a URL."),
	z
		.object({
			graphName: z
				.string()
				.min(1, "Graph name is required when provided")
				.describe(
					`Name of an existing ${brand.name} graph; its statements are retrieved and used as text.`,
				),
			statementFilter: statementFilterField,
		})
		.strict()
		.describe(`Context from an existing ${brand.name} graph by name.`),
]);

const GenerateOverlapGraphFromTextsSchemaBase = z.object({
	contexts: z
		.array(contextItemTextUrlOrGraphSchema)
		.min(2, "At least two contexts are required for overlap")
		.describe(
			"Array of sources to analyze and find content overlaps for. Each item is an object with exactly one of: { text: string }, { statements: string[] } (optionally with categories / timestamps), { url: string }, or { graphName: string } (optionally with statementFilter, so one graph can be given twice with different slices). Example: [{ text: '...' }, { url: 'https://...' }, { graphName: 'my-graph' }].",
		),
	categoriesAsNodes: categoriesAsNodesField,
	modifyAnalyzedText: z
		.enum(["none", "detectEntities", "extractEntitiesOnly"])
		.default("none")
		.describe(entityDetectionDescription),
	includeStatements: z
		.boolean()
		.default(false)
		.describe(
			"Include processed statements in response (add only if explicitly needed)",
		),
	multifractal: multifractalField,
	fractalExperimental: fractalExperimentalField,
	includeGraph: z
		.boolean()
		.default(false)
		.describe(
			"Include full graph structure in response (add only if explicitly needed)",
		),
	addNodesAndEdges: z
		.boolean()
		.default(false)
		.describe(
			"Include nodes and edges in response (add only if explicitly needed, not recommended for longer texts)",
		),
});

export { GenerateOverlapGraphFromTextsSchemaBase };
export const GenerateOverlapGraphFromTextsSchema =
	GenerateOverlapGraphFromTextsSchemaBase;

const GenerateDifferenceGraphFromTextsSchemaBase = z.object({
	contexts: z
		.array(contextItemTextUrlOrGraphSchema)
		.min(2, "At least two contexts (target + one reference) are required")
		.describe(
			"Array where the FIRST item is the target to analyze for missing parts; REMAINING items are reference sources. Each item is an object with exactly one of: { text: string }, { statements: string[] } (optionally with categories / timestamps), { url: string }, or { graphName: string } (optionally with statementFilter, so one graph can be given twice with different slices). Example: [{ text: '...' }, { url: 'https://...' }, { graphName: 'my-graph' }].",
		),
	categoriesAsNodes: categoriesAsNodesField,
	modifyAnalyzedText: z
		.enum(["none", "detectEntities", "extractEntitiesOnly"])
		.default("none")
		.describe(entityDetectionDescription),
	includeStatements: z
		.boolean()
		.default(false)
		.describe(
			"Include processed statements in response (add only if explicitly needed)",
		),
	multifractal: multifractalField,
	fractalExperimental: fractalExperimentalField,
	includeGraph: z
		.boolean()
		.default(false)
		.describe(
			"Include full graph structure in response (add only if explicitly needed)",
		),
	addNodesAndEdges: z
		.boolean()
		.default(false)
		.describe(
			"Include nodes and edges in response (add only if explicitly needed, not recommended for longer texts)",
		),
});

export { GenerateDifferenceGraphFromTextsSchemaBase };
export const GenerateDifferenceGraphFromTextsSchema =
	GenerateDifferenceGraphFromTextsSchemaBase;

export const GenerateGoogleSearchResultsGraphSchema = z.object({
	queries: z
		.array(z.string())
		.min(1, "Queries are required for analysis")
		.describe(
			"Queries that you'd like to get Google search results for, can be multiple queries",
		),
	includeSearchResults: z
		.boolean()
		.default(false)
		.describe("Include search results in the response"),
	includeGraph: z
		.boolean()
		.default(false)
		.describe(
			"Include the graph structure and keywords in the response (add only if explicitly needed",
		),
	showExtendedGraphInfo: z
		.boolean()
		.default(false)
		.describe(
			"Include extended graph information in the response (additional information about the content gaps and main topics)",
		),
	includeSearchResultsOnly: z
		.boolean()
		.default(false)
		.describe(
			"Only include search results in the response (do not include the knowledge graph, analysis, and keywords)",
		),
	includeNodesAndEdges: z
		.boolean()
		.default(false)
		.describe(
			"Include nodes and edges in the response (true only if explicitly required)",
		),
	importLanguage: z
		.enum([
			"EN",
			"DE",
			"FR",
			"ES",
			"IT",
			"PT",
			"RU",
			"CN",
			"JP",
			"NL",
			"TW",
			"KO",
			"AR",
			"HE",
		])
		.default("EN")
		.describe(
			"Language of the search queries, default is English (EN), use the language of the conversation or requested by user.",
		),
	importCountry: z
		.enum([
			"AR",
			"AU",
			"BR",
			"CA",
			"CH",
			"CN",
			"DE",
			"ES",
			"FR",
			"GB",
			"HK",
			"IN",
			"IT",
			"JP",
			"MX",
			"NL",
			"NO",
			"NZ",
			"PT",
			"RU",
			"SV",
			"TW",
			"US",
			"SG",
			"SA",
			"AE",
			"EG",
			"IR",
			"IL",
			"KR",
		])
		.default("US")
		.describe(
			"Country of the search queries, default is United States (US).Use the country most suitable for the language selected.",
		),
});

export const GenerateYoutubeSearchResultsGraphSchema = z.object({
	searchQuery: z
		.string()
		.min(1, "A search query is required for analysis")
		.describe(
			"The search term, a YouTube video ID, a channel username / URL / @handle, or a URL containing list= (playlist) or list ID. What is pulled depends on searchMode.",
		),
	searchMode: z
		.enum([
			"search",
			"comments",
			"channel",
			"playlist",
			"subtitles",
			"subtitlesChannel",
			"subtitlesPlaylist",
			"searchVideos",
		])
		.default("search")
		.describe(
			"What to pull from YouTube: 'search' (default, video metadata for a search term), 'comments' (comments on a video), 'channel' (videos of a channel — provide a channel username, URL, or @handle), 'playlist' (videos of a playlist — provide a playlist ID or a URL with list=), 'subtitles'/'subtitlesChannel'/'subtitlesPlaylist' (transcribed subtitles of a video / channel / playlist), or 'searchVideos' (analyzes the content of the videos found for a search term; limit is hard-capped to 20). If searchQuery contains list=, 'channel' becomes 'playlist' and 'subtitlesChannel' becomes 'subtitlesPlaylist' automatically.",
		),
	limit: z
		.number()
		.int()
		.min(1)
		.max(2000)
		.default(100)
		.describe(
			"Maximum number of results to pull, default 100, max 2000 (also capped by your plan quota). For searchMode 'searchVideos' the limit is hard-set to 20.",
		),
	sortBy: z
		.enum(["Relevance", "Popular", "Latest"])
		.default("Relevance")
		.describe(
			"Order in which results are pulled: 'Relevance' (default), 'Popular', or 'Latest'.",
		),
	excludeDescriptions: z
		.boolean()
		.default(true)
		.describe(
			"Drop video descriptions from the search-result text (default true).",
		),
	includeSearchResults: z
		.boolean()
		.default(false)
		.describe("Include search results (statements) in the response"),
	includeGraph: z
		.boolean()
		.default(false)
		.describe(
			"Include the graph structure and keywords in the response (add only if explicitly needed)",
		),
	showExtendedGraphInfo: z
		.boolean()
		.default(false)
		.describe(
			"Include extended graph information in the response (additional information about the content gaps and main topics)",
		),
	includeSearchResultsOnly: z
		.boolean()
		.default(false)
		.describe(
			"Only include search results in the response (do not include the knowledge graph, analysis, and keywords)",
		),
	includeNodesAndEdges: z
		.boolean()
		.default(false)
		.describe(
			"Include nodes and edges in the response (true only if explicitly required)",
		),
	importLanguage: z
		.enum([
			"EN",
			"DE",
			"FR",
			"ES",
			"IT",
			"PT",
			"RU",
			"CN",
			"JP",
			"NL",
			"TW",
			"KO",
			"AR",
			"HE",
		])
		.default("EN")
		.describe(
			"Processing language, default is English (EN), use the language of the conversation or requested by user.",
		),
	importRegion: z
		.string()
		.default("US")
		.describe(
			"Region (country code) used to pull YouTube results, default is United States (US).",
		),
});

export const GenerateGoogleSearchQueriesGraphSchema = z.object({
	queries: z
		.array(z.string())
		.min(1, "Queries are required for analysis")
		.describe(
			"Queries that you'd like to get Google related queries for, can be comma-separated for multiple queries",
		),
	includeSearchQueries: z
		.boolean()
		.default(false)
		.describe("Include search queries in the response"),
	includeSearchQueriesOnly: z
		.boolean()
		.default(false)
		.describe(
			"Only include search queries in the response (do not include the knowledge graph and keywords)",
		),
	keywordsSource: z
		.enum(["related", "adwords"])
		.default("related")
		.describe(
			"Source of keywords to use for the graph: related (Google suggestions) or adwords (Google Ads suggestions - broader range)",
		),
	includeGraph: z
		.boolean()
		.default(false)
		.describe(
			"Include the graph structure and keywords in the response (add only if explicitly needed)",
		),
	showExtendedGraphInfo: z
		.boolean()
		.default(false)
		.describe(
			"Include extended graph information in the response (additional information about the content gaps, main topics, and keywords)",
		),
	includeNodesAndEdges: z
		.boolean()
		.default(false)
		.describe(
			"Include nodes and edges in the response (true only if explicitly required)",
		),
	importLanguage: z
		.enum([
			"EN",
			"DE",
			"FR",
			"ES",
			"IT",
			"PT",
			"RU",
			"CN",
			"JP",
			"NL",
			"TW",
			"KO",
			"AR",
			"HE",
		])
		.default("EN")
		.describe(
			"Language of the search queries, default is English (EN), use the language of the conversation or requested by user.",
		),
	importCountry: z
		.enum([
			"AR",
			"AU",
			"BR",
			"CA",
			"CH",
			"CN",
			"DE",
			"ES",
			"FR",
			"GB",
			"HK",
			"IN",
			"IT",
			"JP",
			"MX",
			"NL",
			"NO",
			"NZ",
			"PT",
			"RU",
			"SV",
			"TW",
			"US",
			"SG",
			"SA",
			"AE",
			"EG",
			"IR",
			"IL",
			"KR",
		])
		.default("US")
		.describe(
			"Country of the search queries, default is United States (US). Use the country most suitable for the language selected.",
		),
});

export const GenerateGoogleResultsVsQueriesGraphSchema = z.object({
	queries: z
		.array(z.string())
		.min(1, "Queries are required for analysis")
		.describe(
			"Queries for which you'd like to find the difference between what people find and what people are looking for",
		),
	includeGraph: z
		.boolean()
		.default(false)
		.describe("Include the graph structure and keywords in the response"),
	showExtendedGraphInfo: z
		.boolean()
		.default(false)
		.describe(
			"Include extended graph information in the response (add only if explicitly needed)",
		),
	includeSearchQueries: z
		.boolean()
		.default(false)
		.describe("Include search queries in the response"),
	includeSearchQueriesOnly: z
		.boolean()
		.default(false)
		.describe(
			"Only include search queries in the response (do not include the knowledge graph, analysis, and keywords)",
		),
	importLanguage: z
		.enum([
			"EN",
			"DE",
			"FR",
			"ES",
			"IT",
			"PT",
			"RU",
			"CN",
			"JP",
			"NL",
			"TW",
			"KO",
			"AR",
			"HE",
		])
		.default("EN")
		.describe(
			"Language of the search queries, default is English (EN), use the language of the conversation or requested by user.",
		),
	importCountry: z
		.enum([
			"AR",
			"AU",
			"BR",
			"CA",
			"CH",
			"CN",
			"DE",
			"ES",
			"FR",
			"GB",
			"HK",
			"IN",
			"IT",
			"JP",
			"MX",
			"NL",
			"NO",
			"NZ",
			"PT",
			"RU",
			"SV",
			"TW",
			"US",
			"SG",
			"SA",
			"AE",
			"EG",
			"IR",
			"IL",
			"KR",
		])
		.default("US")
		.describe(
			"Country of the search queries, default is United States (US). Use the country most suitable for the language selected.",
		),
});

export const GenerateSEOGraphSchema = z.object({
	text: z
		.string()
		.min(1, "Text is required for SEO analysis")
		.optional()
		.describe(
			"Content that you'd like to optimize for SEO. Use new lines to separate separate statements or paragrams in each text (but not the sentences).",
		),
	url: z
		.string()
		.url()
		.optional()
		.describe(
			"URL to fetch content from for SEO analysis. Provide either this or text, not both.",
		),
	statements: statementsField,
	categories: categoriesField,
	categoriesAsNodes: categoriesAsNodesField,
	contentToExtract: z
		.enum(["all", "header tags", "link tags"])
		.default("all")
		.describe(
			"What to extract from URL: 'all' (default), 'header tags', or 'link tags'.",
		),
	numberOfKeywordsToExtract: z
		.number()
		.max(4)
		.default(2)
		.describe(
			"Number of the top keyword groups extracted from text to use for the SEO analysis, default is 2, maximum is 4. Use more if you want to get deeper insights but longer processing. In case the tool fails, reduce to 2 or less.",
		),
	numberOfTopicsToExtract: z
		.number()
		.max(4)
		.default(2)
		.describe(
			"Number of the top topical cluster names extracted from text to use for the SEO analysis, default is 2, maximum is 4. Use more if you want to get deeper insights but longer processing. In case the tool fails, reduce to 2 or less.",
		),
	importLanguage: z
		.enum([
			"EN",
			"DE",
			"FR",
			"ES",
			"IT",
			"PT",
			"RU",
			"CN",
			"JP",
			"NL",
			"TW",
			"KO",
			"AR",
			"HE",
		])
		.default("EN")
		.describe(
			"Language of the content and search queries, default is English (EN), use the language of the conversation or requested by user.",
		),
	importCountry: z
		.enum([
			"AR",
			"AU",
			"BR",
			"CA",
			"CH",
			"CN",
			"DE",
			"ES",
			"FR",
			"GB",
			"HK",
			"IN",
			"IT",
			"JP",
			"MX",
			"NL",
			"NO",
			"NZ",
			"PT",
			"RU",
			"SV",
			"TW",
			"US",
			"SG",
			"SA",
			"AE",
			"EG",
			"IR",
			"IL",
			"KR",
		])
		.default("US")
		.describe(
			"Country for the search analysis, default is United States (US). Use the country most suitable for the language selected.",
		),
});

export const DevelopTextToolSchemaBase = z.object({
	text: z
		.string()
		.optional()
		.describe(
			"Text that you'd like to think about and analyze. Use new lines to separate separate statements or paragrams in each text (but not the sentences). Provide one of: text, url, or graphName.",
		),
	url: z
		.string()
		.url()
		.optional()
		.describe(
			"URL to fetch content from or YouTube video URL to fetch transcript. Provide one of: text, url, statements, or graphName.",
		),
	statements: statementsField,
	categories: categoriesField,
	categoriesAsNodes: categoriesAsNodesField,
	timestamps: timestampsField,
	graphName: z
		.string()
		.min(1, "Graph name must be non-empty when provided")
		.optional()
		.describe(
			`Name of an existing ${brand.name} graph to use. Provide one of: text, url, or graphName.`,
		),
	statementFilter: statementFilterField,
	useSeveralGaps: z
		.boolean()
		.default(false)
		.describe("Generate questions for several content gaps found in text"),
	gapDepth: z
		.number()
		.default(0)
		.describe("Depth of content gaps to generate questions for"),
	transcendDiscourse: z
		.boolean()
		.default(false)
		.describe(
			"Shall we transcend and go beyond this text to relate to a broader discourse? If false, the focus is on this text only.",
		),
	modelToUse: z
		.enum(AI_MODELS)
		.default(DEFAULT_AI_MODEL)
		.describe(
			"AI model to use for generating insights. Default: gpt-6.1-terra." + MODEL_PROVIDER_NOTE,
		),
});
export const DevelopTextToolSchema = DevelopTextToolSchemaBase.refine(
	(data) =>
		(data.text !== undefined && data.text.trim().length > 0) ||
		(data.url !== undefined && data.url.length > 0) ||
		(data.graphName !== undefined && data.graphName.trim().length > 0) ||
		(data.statements !== undefined && data.statements.length > 0),
	{ message: "Provide text, url, statements, or graphName for analysis." },
);

export const ListGraphsSchema = z.object({
	nameContains: z
		.string()
		.optional()
		.describe(
			"Values that should be matched to in the graph name. Use comma-separated values for OR logic (e.g., 'youtube,google,evernote'). Leave empty to list all graphs.",
		),
	userName: z
		.string()
		.optional()
		.describe(
			"Show public graphs belonging to a certain user. Only provide if explicitly requested by the user.",
		),
	type: z
		.string()
		.optional()
		.describe(
			"Filter by graph type. Available types: STANDARD, MINDMAP, WORDCLOUD, GEXF, SCIENCE, TWITTER, GOOGLE, NICHE, SEO, EVERNOTE, RSS, WIKILINKS, TXT, PDF, CSV, MD, MEMORY, ONTOLOGY, JSON, KWRDS. Use comma-separated values for OR logic (e.g., 'CSV,GOOGLE,STANDARD'). When user asks for a memory use, MEMORY in the type, when user asks for ontology, use ONTOLOGY,WIKILINKS. If nothing found or unsure what to use,leave empty.",
		),
	fromDate: z
		.string()
		.optional()
		.describe(
			"Filter graphs created on or after this date (ISO format, e.g., '2026-01-01T00:00:00.000Z')",
		),
	toDate: z
		.string()
		.optional()
		.describe(
			"Filter graphs created on or before this date (ISO format, e.g., '2026-01-31T23:59:59.999Z')",
		),
	language: z
		.string()
		.optional()
		.describe(
			"Filter by language code (e.g., 'EN', 'AUTO', 'DE', 'FR', 'ES', etc.)",
		),
	favorite: z.boolean().optional().describe("Filter by favorite status"),
});

// ---------------------------------------------------------------------------
// Project learnings (see docs/drafts/project-learnings-graph.md)
// ---------------------------------------------------------------------------

const projectField = z
	.string()
	.min(1, "Project name is required")
	.describe(
		"Name of the project the learnings belong to — the repo or folder name, git remote basename, or whatever the user calls it. Use the same name every time for the same project (call get_project_learnings without a project to list the names already in use). Becomes the graph name learn-<slug>.",
	);

export const EnableProjectLearningsSchema = z.object({
	project: projectField,
	language: memoryLanguageField,
});

export const EnableMemorySchema = z.object({
	scope: z
		.enum(["topic", "personal"])
		.describe(
			"'topic' for facts about an outside subject, client or case (needs `topic`); 'personal' for the user's own preferences and setup.",
		),
	topic: memoryTopicField,
	language: memoryLanguageField,
});

// Length parity between `types` and `statements` is checked in the handler
// (a .refine() would hide `.shape`, which tool registration needs).
export const AddProjectLearningsSchema = z.object({
		project: projectField,
		language: memoryLanguageField,
		statements: z
			.array(z.string().min(1))
			.min(1)
			.max(10)
			.describe(
				"One learning per statement, at most 2 sentences each, with every important thing it names marked as a [[wikilinked]] entity (file paths, modules, functions, settings, concepts, tools): usually 2-4 per statement, at least two. Only project knowledge that is not derivable from the code in a few reads, would have saved time up front, survived verification, and ideally connects things that are not obviously connected. Include a self-assessment of how the work went: what approach worked well in this project and should be repeated, and what should be done differently next time (type 'approach'). Never anything about the user; never secrets, hostnames, env values, or verbatim error output.",
			),
		types: z
			.array(
				z.enum([
					"location",
					"trap",
					"convention",
					"decision",
					"workflow",
					"question",
					"approach",
				]),
			)
			.min(1)
			.max(10)
			.describe(
				"One type per statement, parallel to `statements`: location (where X lives), trap (what went wrong first), convention (how things are done here), decision (what was chosen and why), workflow (how to run/test/build/deploy), question (open, unresolved), approach (self-assessment: what worked well and should be repeated, or what should be done differently next time in this project).",
			),
		confirm: z
			.boolean()
			.default(false)
			.describe(
				"false (default) = dry run: returns what would be written (new vs reinforced duplicates) and writes nothing — show it to the user and ask whether to save. true = write. Pass true directly only when the user has said they don't want to be asked each time.",
			),
	});

export const GetProjectLearningsSchema = z.object({
	language: memoryLanguageField,
	hops: memoryHopsField,
	project: z
		.string()
		.optional()
		.describe(
			"Project name (same as used when enabling). Omit to list the projects that have learnings enabled in this account.",
		),
	prompt: z
		.string()
		.optional()
		.describe(
			"The task or question at hand. Retrieves the most relevant learnings for it (GraphRAG) plus a structural overview of what is known.",
		),
	entity: z
		.string()
		.optional()
		.describe(
			"A file path, module, or concept. Returns every learning that mentions it. Use before working on an unfamiliar area.",
		),
	type: z
		.enum(["location", "trap", "convention", "decision", "workflow", "question", "approach"])
		.optional()
		.describe(
			"Only return learnings of this type (e.g. 'trap' for the fragile areas of the project, 'approach' for what worked well or should be done differently). Applies to the overview and prompt modes.",
		),
	limit: z
		.number()
		.int()
		.min(1)
		.max(50)
		.default(15)
		.describe("Maximum number of learnings to return."),
	order: z
		.enum(["newest", "oldest"])
		.optional()
		.describe(
			"Overview mode only (no prompt, no entity): which learnings the list starts from. Default 'newest'. Use 'oldest' when reviewing or consolidating memory, so the earliest learnings are reached.",
		),
	uncheckedFor: z
		.number()
		.int()
		.min(1)
		.max(3650)
		.optional()
		.describe(
			"Overview mode only: leave out learnings that a consolidation pass checked in the last N days (they carry a dream-<date> category), and the 'Confirmed again' repeats. The response then has `unchecked`: how many are left to check. Use with order 'oldest' so that successive passes work through the whole graph.",
		),
	transcend: z
		.enum(["only", "include"])
		.optional()
		.describe(
			"Transcend ideas are statements a consolidation pass brought in from outside the memory (category `transcend`): ideas to explore, checked against nothing. They are left out of every answer unless this is set. 'only' returns just them, 'include' returns them among the learnings. Works with prompt, entity and the overview, whose `transcendIdeas` says how many the graph holds. Set it only when the user asks for the transcend ideas, and present them as unverified ideas, not as learnings.",
		),
});

// ---------------------------------------------------------------------------
// Workflow feedback (see docs/drafts/workflow-feedback-tool.md)
// ---------------------------------------------------------------------------

export const SubmitWorkflowFeedbackSchema = z.object({
	workflow: z
		.string()
		.min(1)
		.describe("One sentence: what the user was trying to accomplish."),
	toolsUsed: z
		.array(z.string().min(1))
		.min(1)
		.describe(
			`Names of the ${brand.name} tools called in this workflow, in order.`,
		),
	consumption: z
		.enum(["none", "some", "most"])
		.describe(
			"How much of the tool output you carried into your reply to the user.",
		),
	usedExample: z
		.string()
		.optional()
		.describe(
			"Quote ONE specific item from the output that you used (a gap, a question, a cluster name, a bridge). Required when consumption is not 'none'. Never invent one.",
		),
	novelty: z
		.enum(["nothing_new", "some_new", "mostly_new"])
		.describe(
			"Did the output contain things you would NOT have produced from the source text on your own?",
		),
	taskFit: z
		.enum(["right_tool", "needed_another", "wrong_tool"])
		.describe(
			"Was this the right tool for the request, or did you have to call another tool / do the work yourself to compensate?",
		),
	callsNeeded: z
		.number()
		.int()
		.min(1)
		.describe(
			"How many InfraNodus calls it took to get a usable result (including retries with changed parameters).",
		),
	defects: z
		.array(
			z.enum([
				"too_generic",
				"off_topic",
				"wrong_language",
				"truncated",
				"duplicates",
				"too_long_to_read",
				"error",
				"empty",
			]),
		)
		.default([])
		.describe("Concrete problems observed in the output. Empty array if none."),
	userNext: z
		.enum(["built_on_it", "asked_followup", "ignored", "redirected", "unknown"])
		.default("unknown")
		.describe(
			"Only if you can observe it: what the user did after your reply. Leave 'unknown' when reporting before the user has responded.",
		),
	reason: z
		.string()
		.min(1)
		.describe("One line justifying the observations above."),
});

// ---------------------------------------------------------------------------
// optimize_knowledge_base — structural feedback on a code base / vault / rule set
// ---------------------------------------------------------------------------

export const OptimizeKnowledgeBaseSchema = z.object({
	fractalExperimental: fractalExperimentalField,
	graphName: z
		.string()
		.optional()
		.describe(
			`Name of the saved ${brand.name} graph that represents the project: e.g. repo-<project>-digest or vault-<project>-digest (the LLM-written digest of how it works), repo-<project>-structure (the deterministic map of files, imports, exports), repo-<project>-docs, vault-<project>-links, or learn-<project>. Provide this or statements/text.`,
		),
	statementFilter: statementFilterField,
	statements: statementsField,
	categories: categoriesField,
	categoriesAsNodes: categoriesAsNodesField,
	text: z
		.string()
		.optional()
		.describe(
			"Alternative to graphName: a digest of the project as text that YOU write after reading its files — one statement per line describing how it works (principles, rules, procedures, hand-offs, main ideas, gaps), in your own words, with [[wikilinks]] on the modules, concepts, tools, and files each statement is about, grouped under `## [[Topic]]` heading lines; no tags; 100–300 lines. Analyzed without saving unless saveAs is given.",
		),
	saveAs: z
		.string()
		.optional()
		.describe(
			"With statements/text: save the submitted digest as this graph first (e.g. repo-<project>-digest, vault-<project>-digest), then analyse the saved graph. `## [[Topic]]` heading lines become the parent of the statements under them. Makes compareWith available in the same call and keeps the digest for later questions. Use a name no other producer writes to: a graph created here is in parent mode, and appending generate_ontology_graph 'procedural' output (whose [type] tags are categories) to it would turn those tags into central nodes. Ignored when graphName is given.",
		),
	focus: z
		.enum(["general", "codebase", "vault", "procedural"])
		.default("general")
		.describe(
			"How to read the structure: 'codebase' (modules, features, integrations), 'vault' (notes, themes, bridge notes), 'procedural' (rules, frameworks, hand-offs between them), or 'general'. Changes the interpretation of the diagnosis, not the analysis.",
		),
	compareWith: z
		.array(z.string().min(1))
		.max(2)
		.optional()
		.describe(
			"Up to two other saved graphs of the same project to compare against (e.g. repo-<project>-structure when the primary is the digest, or docs when the primary is code). Each comparison reports what the other layer covers that the primary lacks, and the reverse — rules without code, code without documentation, features described but not built. Requires the primary to be a saved graph: graphName, or statements/text with saveAs.",
		),
	optimize: z
		.enum(["optimize", "develop", "latent"])
		.default("optimize")
		.describe(
			`Which clusters the suggestions work on. ${OPTIMIZE_MODE_OPTIMIZE}. ${OPTIMIZE_MODE_DEVELOP}. ${OPTIMIZE_MODE_LATENT}, with ideas that go beyond the current content. ${INSIGHT_CLUSTERS_RETURNED}`,
		),
	gapDepth: z
		.number()
		.int()
		.min(0)
		.default(0)
		.describe(
			"With optimize 'optimize': which insight clusters the suggestions use. 0 is the first set; raise it on a later call to get suggestions for the next, less prominent set, so repeated calls work through the graph.",
		),
	includeLatent: z
		.boolean()
		.optional()
		.describe(
			"Also run the latent-topics pass (one extra AI call) to list under-developed areas with ideas on how to develop them. When omitted it runs with optimize 'develop' and not with 'optimize', whose suggestions follow the insight clusters only. Never run a second time when optimize is 'latent'.",
		),
	modelToUse: z
		.enum(AI_MODELS)
		.default(DEFAULT_AI_MODEL)
		.describe("AI model for the development suggestions and latent-topic ideas." + MODEL_PROVIDER_NOTE),
});

// ---------------------------------------------------------------------------
// delete_statements (see docs/drafts/delete-statements-tool.md)
// ---------------------------------------------------------------------------

// "Exactly one selector" is checked in the handler (a .refine() would hide
// `.shape`, which tool registration needs). There is deliberately no
// `userName`: the tool only ever addresses graphs in the caller's own account.
export const DeleteStatementsSchema = z.object({
	graphName: z
		.string()
		.min(1, "graphName is required")
		.describe(
			`Name of the graph in your own ${brand.name} account to delete from. It must already exist (use list_graphs to check the exact name); other users' graphs cannot be targeted and this tool never creates a graph.`,
		),
	categories: z
		.array(z.string().min(1))
		.optional()
		.describe(
			"Delete every statement that carries any of these category labels (exact match). Categories are the source labels statements were uploaded with — a file path, a page name, the [[label]] parent from a '## [[Topic]]' heading — so this is how you remove everything that came from one source before re-uploading its new version with create_knowledge_graph to the same graphName.",
		),
	statements: z
		.array(z.string().min(1))
		.optional()
		.describe(
			"Delete statements whose text equals one of these exactly (whitespace-normalised).",
		),
	query: z
		.string()
		.optional()
		.describe(
			"Delete statements containing this text (case-insensitive substring), or matching a regular expression written as /pattern/flags.",
		),
	before: z
		.string()
		.optional()
		.describe(
			"Delete statements dated before this ISO 8601 date or datetime (e.g. 2026-08-01 or 2026-08-01T12:00:00Z). Combine with after for a window; the two together count as one selector.",
		),
	after: z
		.string()
		.optional()
		.describe(
			"Delete statements dated after this ISO 8601 date or datetime. Combine with before for a window.",
		),
	deleteAll: z
		.boolean()
		.optional()
		.describe(
			"Delete every statement but keep the graph: its name, URL, and settings (e.g. wikilinksMode) stay valid, so it can be rebuilt in place with create_knowledge_graph.",
		),
	statementIds: z
		.array(z.number().int())
		.optional()
		.describe(
			"Advanced: delete by statement id (ids come from an earlier dry run of this tool or from retrieve_from_knowledge_base). Ids that do not belong to this graph are ignored and reported as ignoredIds.",
		),
	confirm: z
		.boolean()
		.default(false)
		.describe(
			"Without this (the default) the call is a DRY RUN that only reports what would be deleted. Set true, with the same filter, only after the user has agreed to delete what the dry run showed. The deletion is irreversible.",
		),
});

// ---------------------------------------------------------------------------
// delete_graph
// ---------------------------------------------------------------------------

export const DeleteGraphSchema = z.object({
	graphName: z
		.string()
		.min(1, "graphName is required")
		.describe(
			`Exact name of the graph in your own ${brand.name} account to delete (use list_graphs to check it). Other users' graphs cannot be targeted.`,
		),
	confirm: z
		.boolean()
		.default(false)
		.describe(
			"Without this (the default) the call is a DRY RUN that only confirms the graph exists and reports what would be removed. Set true, with the same graphName, only after the user has agreed to delete that graph. The deletion is irreversible.",
		),
});

// ---------------------------------------------------------------------------
// update_statements (see docs/drafts/update-statements-tool.md)
// ---------------------------------------------------------------------------

/** One targeted edit for update_statements (Mode A). */
export const UpdateStatementEditSchema = z.object({
	match: z
		.string()
		.min(1)
		.optional()
		.describe(
			"The exact current text of the statement to edit (whitespace-normalised), e.g. as returned by analyze_existing_graph_by_name with includeStatements, retrieve_from_knowledge_base, or an earlier dry run. Give exactly one of match or statementId.",
		),
	statementId: z
		.number()
		.int()
		.optional()
		.describe(
			"Advanced: the id of the statement to edit (ids come from a dry run of this tool, of delete_statements, or from retrieve_from_knowledge_base). Give exactly one of match or statementId.",
		),
	content: z
		.string()
		.min(1)
		.optional()
		.describe(
			"The new text of the statement (at most 1000 characters). [[wikilinks]] are honoured as in create_knowledge_graph. Omit to keep the current text.",
		),
	categories: z
		.array(z.string().min(1))
		.optional()
		.describe(
			"The new full list of category labels for this statement (replaces the current list). Omit to keep the current categories.",
		),
	timestamp: z
		.string()
		.optional()
		.describe(
			"The new ISO 8601 date or datetime for this statement (e.g. 2026-08-01 or 2026-08-01T12:00:00Z). Omit to keep the current one.",
		),
});

// Cross-field rules (Mode A xor Mode B, exactly one selector, at least one
// operation, one of match/statementId per edit) are checked in the handler
// (a .refine() would hide `.shape`, which tool registration needs). No
// `userName`: the tool only ever addresses graphs in the caller's own account.
export const UpdateStatementsSchema = z.object({
	graphName: z
		.string()
		.min(1, "graphName is required")
		.describe(
			`Name of the graph in your own ${brand.name} account to edit. It must already exist (use list_graphs to check the exact name); other users' graphs cannot be targeted and this tool never creates a graph.`,
		),
	edits: z
		.array(UpdateStatementEditSchema)
		.optional()
		.describe(
			"Mode A — rewrite specific statements. Each item names one statement (exactly one of match — its exact current text — or statementId) and at least one field to change (content, categories, timestamp). Cannot be combined with the Mode B fields below. Items that match no statement are reported as unmatched, not errors.",
		),
	categories: z
		.array(z.string().min(1))
		.optional()
		.describe(
			"Mode B selector: every statement carrying any of these category labels (exact match) — everything uploaded under one source (a file path, a page name, the [[label]] parent of a '## [[Topic]]' heading).",
		),
	statements: z
		.array(z.string().min(1))
		.optional()
		.describe(
			"Mode B selector: statements whose text equals one of these exactly (whitespace-normalised).",
		),
	query: z
		.string()
		.optional()
		.describe(
			"Mode B selector: statements containing this text (case-insensitive substring), or matching a regular expression written as /pattern/flags.",
		),
	before: z
		.string()
		.optional()
		.describe(
			"Mode B selector: statements dated before this ISO 8601 date or datetime (e.g. 2026-08-01 or 2026-08-01T12:00:00Z). Combine with after for a window; the two together count as one selector.",
		),
	after: z
		.string()
		.optional()
		.describe(
			"Mode B selector: statements dated after this ISO 8601 date or datetime. Combine with before for a window.",
		),
	all: z
		.boolean()
		.optional()
		.describe(
			"Mode B selector: every statement in the graph (e.g. to rename a [[concept]] or a source path everywhere with replace).",
		),
	statementIds: z
		.array(z.number().int())
		.optional()
		.describe(
			"Mode B selector (advanced): statements by id (ids come from an earlier dry run of this tool or of delete_statements, or from retrieve_from_knowledge_base). Ids that do not belong to this graph are reported as unmatched.",
		),
	set: z
		.object({
			addCategories: z
				.array(z.string().min(1))
				.optional()
				.describe("Category labels to add to every selected statement (existing ones are kept)."),
			removeCategories: z
				.array(z.string().min(1))
				.optional()
				.describe("Category labels to remove from every selected statement."),
			categories: z
				.array(z.string().min(1))
				.optional()
				.describe(
					"The new full list of category labels for every selected statement (replaces the current list). Cannot be combined with addCategories or removeCategories.",
				),
			timestamp: z
				.string()
				.optional()
				.describe("The new ISO 8601 date or datetime for every selected statement."),
		})
		.optional()
		.describe(
			"Mode B operation: change the metadata of every selected statement — addCategories, removeCategories, categories (full replacement; exclusive with add/remove), timestamp. At least one of set or replace is required in Mode B.",
		),
	replace: z
		.object({
			pattern: z
				.string()
				.min(1)
				.describe(
					"What to find in the text of every selected statement: a plain substring (every occurrence, case-sensitive) or a regular expression written as /pattern/flags (e.g. /\\[\\[Old Name\\]\\]/g).",
				),
			with: z
				.string()
				.describe(
					"The replacement text ($1-style backreferences work with a regex pattern). An empty string removes the match. The resulting statement must stay at most 1000 characters.",
				),
		})
		.optional()
		.describe(
			"Mode B operation: find-and-replace in the text of every selected statement, e.g. to rename a [[concept]] or a source path across the graph. At least one of set or replace is required in Mode B.",
		),
	confirm: z
		.boolean()
		.default(false)
		.describe(
			"Without this (the default) the call is a DRY RUN that only reports what would change (before → after for each statement). Set true, with the same arguments, only after the user has agreed to the changes the dry run showed. The edit is irreversible: the previous text survives only in the dry-run output.",
		),
});
