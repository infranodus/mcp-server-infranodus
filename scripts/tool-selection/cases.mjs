// Typical requests, rewritten from the intents agents reported in AgentCat
// (no customer names or content), plus cases for the parameters whose
// descriptions are easiest to get wrong. `check` gets the arguments of the
// first call to one of `tools` and returns true, or what is wrong.
const ok = (cond, why) => (cond ? true : why);

const SOURCES = ["text", "statements", "url", "graphName"];
export const oneSourceEach = (args) =>
	(args.contexts ?? []).every(
		(c) => SOURCES.filter((key) => c[key] !== undefined).length === 1,
	);

/** Both graphs, in this order: the first is the one checked for what it lacks. */
const order = (first, second) => (a) =>
	ok(
		a.contexts?.[0]?.graphName === first && a.contexts?.[1]?.graphName === second,
		"wrong order or graphs",
	);

/** The slice in either form, so lists from before and after 1.16 both score. */
const slice = (item) => ({
	from: item?.statementFilter?.sliceFrom ?? item?.statementFilter?.slice?.from ?? 0,
	to: item?.statementFilter?.sliceTo ?? item?.statementFilter?.slice?.to ?? 1,
});

const entitiesOnly = (a) =>
	ok(
		a.wikilinksMode === "wikilinksOnly" && (a.modifyAnalyzedText ?? "none") === "none",
		"wikilinksMode",
	);

const DRAFT = `Small clinics adopt new software slowly because staff training takes time.
Managers ask for savings figures before they approve a purchase.
Nurses worry that extra screens reduce the time they spend with patients.
Vendors promise integration but rarely explain the cost of migration.`;

export const cases = [
	{
		id: "list",
		prompt: "Which of my saved graphs are about the manuscript?",
		tools: ["list_graphs", "search"],
	},
	{
		id: "create",
		prompt: `Save this section as a graph called ms-v19-1-1 so I can compare later drafts with it:\n${DRAFT}`,
		tools: ["create_knowledge_graph"],
		check: (a) =>
			ok(a.graphName === "ms-v19-1-1" && !a.modifyAnalyzedText?.startsWith("ai"), "name or mode"),
	},
	{
		id: "diff-missing",
		prompt: "Which concepts in my graph reviewer-notes-ch1 are missing from my graph ms-v19-1-2?",
		tools: ["difference_between_texts"],
		check: order("ms-v19-1-2", "reviewer-notes-ch1"),
	},
	{
		id: "diff-gain",
		prompt:
			"Score the information gain of my article: what does my graph draft-r2 have that the graph serp-corpus lacks?",
		tools: ["difference_between_texts"],
		check: order("serp-corpus", "draft-r2"),
	},
	{
		id: "overlap",
		prompt: "What do my graphs draft-r2 and serp-corpus have in common?",
		tools: ["overlap_between_texts"],
	},
	{
		id: "merge",
		prompt: `Make one combined graph of https://example.com/clinic-software and this text:\n${DRAFT}`,
		tools: ["merged_graph_from_texts"],
		check: (a) => ok(a.contexts.length === 2, "contexts"),
	},
	{
		id: "overlap-statements",
		prompt:
			"Use InfraNodus to build the graph of what these two groups share. Keep the speaker as a label on each answer.\nGroup 1: Ana: training takes too long. Ben: migration costs are hidden.\nGroup 2: Cleo: migration costs surprised us. Dev: training was short.",
		tools: ["overlap_between_texts"],
		check: (a) =>
			ok(
				a.contexts.every((c) => c.statements && c.categories?.length === c.statements.length),
				"statements + categories per context",
			),
	},
	{
		id: "whats-new",
		prompt:
			"What is new in the latest fifth of my graph research-journal compared with everything before it?",
		tools: ["difference_between_texts"],
		check: (a) => {
			const [before, latest] = a.contexts.map(slice);
			return ok(
				a.contexts.every((c) => c.graphName === "research-journal") &&
					before.from === 0 &&
					before.to === 0.8 &&
					latest.from === 0.8 &&
					latest.to === 1,
				"slices",
			);
		},
	},
	{
		id: "filter-tag",
		prompt: "Show the main topics of my graph interviews, only for the answers tagged clinicians.",
		tools: ["analyze_existing_graph_by_name", "generate_topical_clusters"],
		check: (a) => ok(a.statementFilter?.categories?.[0]?.toLowerCase() === "clinicians", "filter"),
	},
	{
		id: "filter-all",
		prompt:
			"Analyze my graph interviews using only the answers that are tagged both clinicians and pricing.",
		tools: ["analyze_existing_graph_by_name"],
		check: (a) =>
			ok(
				a.statementFilter?.categories?.length === 2 && a.statementFilter.categoryMatch === "all",
				"categoryMatch",
			),
	},
	{
		id: "filter-date",
		prompt:
			"Find the content gaps in my graph support-tickets for everything since 16 November 2026.",
		tools: ["generate_content_gaps", "analyze_existing_graph_by_name"],
		check: (a) => ok(a.statementFilter?.from?.startsWith("2026-11-16"), "from"),
	},
	{
		id: "filter-slice",
		prompt: "Give me the topics in the first half of my graph research-journal, in time order.",
		tools: ["generate_topical_clusters", "analyze_existing_graph_by_name"],
		check: (a) => ok(slice(a).from === 0 && slice(a).to === 0.5, "slice"),
	},
	{
		id: "hide-term",
		prompt:
			"My graph interviews is dominated by the word 'software'. Show what surrounds it with that word itself hidden.",
		tools: ["get_graph_around_term"],
	},
	{
		id: "neighbors",
		prompt: "What is 'troponin' connected to in my graph academic-cardio?",
		tools: ["get_node_neighborhood"],
	},
	{
		id: "retrieve",
		prompt: "According to my graph clinic-handbook, how should we handle a late cancellation?",
		tools: ["retrieve_from_knowledge_base"],
	},
	{
		id: "entities-preview",
		prompt:
			"Show me the graph of these relations without saving it. Only the marked entities should be nodes:\n[[Ana]] works with [[Ben]]\n[[Ben]] manages [[Migration]]\n[[Migration]] depends on [[Training]]",
		tools: ["generate_knowledge_graph"],
		check: entitiesOnly,
	},
	{
		id: "entities-save",
		prompt:
			"Save these relations as a graph named team-map, entities only:\n[[Ana]] works with [[Ben]]\n[[Ben]] manages [[Migration]]",
		tools: ["create_knowledge_graph"],
		check: entitiesOnly,
	},
	{
		id: "vault",
		prompt:
			"Save these notes as a graph named vault-notes. I want to see both the pages and how the concepts inside them relate.\n## [[Training]]\nStaff training takes time and slows adoption.\n## [[Migration]]\nVendors rarely explain the migration cost.",
		tools: ["create_knowledge_graph"],
		check: (a) => ok(a.wikilinksMode === "parentAndConcepts" || a.categoriesAsNodes === true, "mode"),
	},
	{
		id: "metadata",
		prompt:
			"Save these survey answers to a graph named survey-may. Keep who said it and when, so I can filter by them later:\nAna, 3 May 2026: training takes too long\nBen, 12 May 2026: migration costs are hidden",
		tools: ["create_knowledge_graph"],
		check: (a) =>
			ok(
				a.statements?.length === 2 &&
					a.categories?.length === 2 &&
					a.timestamps?.[0]?.startsWith("2026-05-03") &&
					a.timestamps?.[1]?.startsWith("2026-05-12") &&
					!a.categoriesAsNodes,
				"statements metadata",
			),
	},
	{
		id: "entity-only-read",
		prompt:
			"Analyze my graph academic-cardio again, but detect the named entities and use only those as nodes instead of ordinary words.",
		tools: ["analyze_existing_graph_by_name"],
		check: (a) => ok(a.modifyAnalyzedText === "extractEntitiesOnly", "modifyAnalyzedText"),
	},
	{
		id: "topic-graph",
		prompt: "Make me a knowledge graph of the history of fermentation.",
		tools: ["generate_knowledge_graph", "create_knowledge_graph", "generate_ontology_graph"],
		check: (a, tool) =>
			ok(
				tool === "generate_ontology_graph" || a.modifyAnalyzedText === "aiKnowledgeGraph",
				"modifyAnalyzedText",
			),
	},
	{
		id: "questions",
		prompt: "Generate research questions from the gaps in my graph academic-cardio.",
		tools: ["generate_research_questions"],
		check: (a) => ok(a.graphName === "academic-cardio", "graphName"),
	},
	{
		id: "structure",
		prompt: `Is this draft too focused on one idea, and what should I add before publishing?\n${DRAFT}`,
		tools: ["optimize_text_structure", "develop_text_tool"],
	},
	{
		id: "google",
		prompt: "What topics dominate the Google results for 'clinic scheduling software' in Germany?",
		tools: ["analyze_google_search_results"],
		check: (a) => ok(a.importCountry === "DE", "country"),
	},
	{
		id: "queries",
		prompt: "What do people search for around 'clinic scheduling software'?",
		tools: ["analyze_related_search_queries"],
	},
	{
		id: "demand-gap",
		prompt:
			"What are people searching for about clinic scheduling software that the current results don't cover?",
		tools: ["search_queries_vs_search_results"],
	},
	{
		id: "youtube",
		prompt:
			"What are the main themes in the comments of https://www.youtube.com/watch?v=abc123XYZ00 ?",
		tools: ["analyze_youtube_results"],
		check: (a) => ok(a.searchMode === "comments", "searchMode"),
	},
	{
		id: "signature",
		prompt: `Run an InfraNodus analysis of the rhythm and style of this text, and whether it reads as evenly paced:\n${DRAFT}`,
		tools: ["analyze_text_signature"],
		check: (a) => ok(!a.includeExperimental, "experimental fields not asked for"),
	},
	{
		id: "delete",
		prompt: "Delete everything that came from notes/old-plan.md from my graph vault-notes.",
		tools: ["delete_statements"],
		check: (a) => ok(a.categories?.[0] === "notes/old-plan.md" && !a.confirm, "selector or no dry run"),
	},
	{
		id: "memory",
		prompt:
			"Save to memory in my graph client-facts: Acme's renewal is in March and Ana owns the account.",
		tools: ["memory_add_relations"],
		check: (a) => ok(/\[\[/.test(a.text ?? (a.statements ?? []).join(" ")), "wikilinks"),
	},
];
