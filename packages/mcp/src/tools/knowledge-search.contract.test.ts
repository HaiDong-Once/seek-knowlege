import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { basename, resolve } from "node:path";
import { readFileSync } from "node:fs";
import { buildKnowledge, KnowledgeStorage } from "@knowledge/core";
import {
  KNOWLEDGE_SEARCH_TOOL,
  KnowledgeSearchParamsSchema,
  runKnowledgeSearch,
} from "./knowledge-search.js";
import {
  KNOWLEDGE_EXPLAIN_TOOL,
  KnowledgeExplainParamsSchema,
  runKnowledgeExplain,
} from "./knowledge-explain.js";
import { runKnowledgeStatus } from "./knowledge-status.js";

type RegressionCase = {
  id: string;
  query: string;
  expectation: {
    acceptable_documents: string[];
    expected_keywords: string[];
  };
};

const FIXTURE_DIR = resolve(import.meta.dirname, "../../../../fixtures/files");
const FIXTURE_BUILD_EXCLUDE = ["**/测试集使用说明.md"];
const REGRESSION_SUITE_PATH = resolve(
  import.meta.dirname,
  "../../../../fixtures/regression/mvp-query-suite.json",
);
const SKILL_PATH = resolve(import.meta.dirname, "../../../../packages/skill/SKILL.md");

const regressionSuite = JSON.parse(
  readFileSync(REGRESSION_SUITE_PATH, "utf8"),
) as { query_cases: RegressionCase[] };

function getCase(id: string): RegressionCase {
  const queryCase = regressionSuite.query_cases.find((item) => item.id === id);
  if (!queryCase) {
    throw new Error(`Missing regression case: ${id}`);
  }
  return queryCase;
}

function resultDocs(result: Awaited<ReturnType<typeof runKnowledgeSearch>>): string[] {
  return result.candidates.map((candidate) =>
    basename((candidate as { path: string }).path),
  );
}

let storage: KnowledgeStorage;

beforeAll(async () => {
  storage = new KnowledgeStorage(":memory:");
  await buildKnowledge(
    { type: "local_dir", path: FIXTURE_DIR, exclude: FIXTURE_BUILD_EXCLUDE },
    storage,
  );
});

afterAll(() => {
  storage.close();
});

describe("knowledge_search MCP contract", () => {
  it("keeps Skill text and MCP schema aligned on structured search parameters", () => {
    const skillText = readFileSync(SKILL_PATH, "utf8");
    const parsed = KnowledgeSearchParamsSchema.parse({
      query: "headers",
      scope: {
        paths: ["docs/"],
        tags: ["development-guide"],
        docTypes: ["markdown"],
      },
      execution: {
        mode: "lookup" as const,
        strategy: "evidence_first" as const,
        entryLayer: "L3" as const,
      },
      budget: {
        maxCandidates: 3,
        maxEvidenceChunks: 5,
      },
      verbose: false,
    });

    expect(skillText).toContain("scope / execution / budget");
    expect(skillText).toContain("mode");
    expect(skillText).toContain("map");
    expect(skillText).toContain("lookup");
    expect(skillText).toContain("read");
    expect(skillText).toContain("explore");
    expect(skillText).toContain("先调用 `knowledge_status`");
    expect(skillText).toContain("sourceSpecJson");
    expect(skillText).toContain("verbose");
    expect(skillText).toContain("只控制返回体裁剪");
    expect(skillText).not.toContain("`must include`");
    expect(skillText).not.toContain("`map / summary / evidence`");
    expect(skillText).not.toContain("先看 `summary`");

    expect(KNOWLEDGE_EXPLAIN_TOOL.inputSchema).toBe(KNOWLEDGE_SEARCH_TOOL.inputSchema);
    expect(KNOWLEDGE_SEARCH_TOOL.inputSchema.properties).toHaveProperty("scope");
    expect(KNOWLEDGE_SEARCH_TOOL.inputSchema.properties).toHaveProperty("execution");
    expect(KNOWLEDGE_SEARCH_TOOL.inputSchema.properties).toHaveProperty("budget");
    expect(KNOWLEDGE_SEARCH_TOOL.inputSchema.properties).toHaveProperty("verbose");
    expect(
      KNOWLEDGE_SEARCH_TOOL.inputSchema.properties.execution.properties.mode.enum,
    ).toEqual(["map", "lookup", "read", "explore"]);
    expect(
      KNOWLEDGE_SEARCH_TOOL.inputSchema.properties.scope.properties.docTypes.items.enum,
    ).toEqual(["markdown", "md", "text", "txt", "pdf"]);
    expect(parsed.execution?.mode).toBe("lookup");
    expect(parsed.scope?.tags).toEqual(["development-guide"]);
  });

  it("surfaces fixture build source via status before callers narrow scope", () => {
    const status = runKnowledgeStatus(storage);

    expect(status.lastBuildStatus).toBe("success");
    expect(status.buildRunId).toBeTypeOf("string");
    expect(status.sourceSpecJson).toContain(FIXTURE_DIR);
    expect(status.sourceSpecJson).toContain("\"type\":\"local_dir\"");
    expect(status.documentCount).toBeGreaterThan(0);
    expect(status.sectionCount).toBeGreaterThan(0);
    expect(status.evidenceCount).toBeGreaterThan(0);
  });

  it("normalizes supported docType aliases and rejects unsupported docTypes early", async () => {
    const aliasParsed = KnowledgeSearchParamsSchema.parse({
      query: "Agentic 系统",
      scope: { docTypes: ["md"] },
    });

    expect(aliasParsed.scope?.docTypes).toEqual(["md"]);
    expect(() =>
      KnowledgeSearchParamsSchema.parse({
        query: "Agentic 系统",
        scope: { docTypes: ["ts"] },
      }),
    ).toThrow();

    const result = await runKnowledgeSearch(storage, {
      query: "Agentic 系统",
      scope: { docTypes: ["md"] },
    });
    expect(result.candidates.length).toBeGreaterThan(0);
  });

  it("preserves Core mode defaults when MCP callers only provide execution.mode", async () => {
    const result = await runKnowledgeSearch(storage, {
      query: "Agentic 系统主要包含哪些页面？",
      execution: { mode: "explore" },
    });

    expect(result.strategy).toBe("structure_first");
    expect(result.meta.entryLayer).toBe("L1");
    expect(result.meta.requestedTopK).toBe(12);
    expect(result.meta.returnedCandidates).toBeLessThanOrEqual(12);
  });

  it("treats verbose as payload shaping only, without changing retrieval decisions", async () => {
    const compact = await runKnowledgeSearch(storage, {
      query: "统一 API 请求默认会自动注入哪些 headers？",
      execution: { mode: "lookup" },
    });
    const verbose = await runKnowledgeSearch(storage, {
      query: "统一 API 请求默认会自动注入哪些 headers？",
      execution: { mode: "lookup" },
      verbose: true,
    });

    expect(compact.strategy).toBe(verbose.strategy);
    expect(compact.meta.entryLayer).toBe(verbose.meta.entryLayer);
    const cDocs = resultDocs(compact);
    const vDocs = resultDocs(verbose);
    const pairLen = Math.min(3, cDocs.length, vDocs.length);
    expect(cDocs.slice(0, pairLen)).toEqual(vDocs.slice(0, pairLen));
    expect(compact.meta.compact).toBe(true);
    expect(verbose.meta.compact).toBe(false);
    expect(
      ((verbose.candidates[0] as { content?: string } | undefined)?.content?.length ?? 0),
    ).toBeGreaterThanOrEqual(
      ((compact.candidates[0] as { content?: string } | undefined)?.content?.length ?? 0),
    );
  });

  it("supports Skill-style tag scoping and surfaces scopeApplied in meta", async () => {
    const queryCase = getCase("mvp-020");
    const result = await runKnowledgeSearch(storage, {
      query: queryCase.query,
      scope: { tags: ["development-guide"] },
      execution: { mode: "lookup" },
    });

    expect(result.meta.scopeApplied).toBe(true);
    expect(result.candidates.length).toBeGreaterThan(0);
    expect(resultDocs(result).every((d) => d === "development-guide.md")).toBe(true);
    expect(
      queryCase.expectation.expected_keywords.some((keyword) =>
        (result.evidence[0] as { content?: string } | undefined)?.content?.includes(keyword),
      ),
    ).toBe(true);
  });

  it("keeps no-result regression cases empty through MCP output shaping", async () => {
    const queryCase = getCase("mvp-021");
    const result = await runKnowledgeSearch(storage, {
      query: queryCase.query,
      execution: { mode: "lookup" },
    });

    expect(result.meta.entryLayer).toBe("L3");
    expect(result.candidates).toHaveLength(0);
    expect(result.evidence).toHaveLength(0);
  });

  it("knowledge_explain returns plan, trace, and mcp-plannedBy", async () => {
    const queryCase = getCase("mvp-001");
    const parsed = KnowledgeExplainParamsSchema.parse({
      query: queryCase.query,
      execution: { mode: "lookup" },
      topK: 4,
    });
    const out = await runKnowledgeExplain(storage, parsed);

    expect(out.plan).toMatchObject({
      query: queryCase.query,
      meta: { plannedBy: "mcp" },
    });
    expect(out.trace).toMatchObject({
      fallbackUsed: expect.any(Boolean),
      totalDurationMs: expect.any(Number),
    });
    expect(Array.isArray((out.trace as { steps: unknown[] }).steps)).toBe(true);
    expect((out.trace as { steps: { step: string }[] }).steps.length).toBeGreaterThan(0);
    expect(out.strategy).toBeTypeOf("string");
    expect(Array.isArray(out.candidates)).toBe(true);
    expect(Array.isArray(out.evidence)).toBe(true);
  });

  it("knowledge_search with plan_hints.rewrittenQuery returns more hits than nonsense query alone", async () => {
    const queryCase = getCase("mvp-001");
    const nonsense = "zzzz___no_match___mvp_contract";
    const baseline = await runKnowledgeSearch(storage, {
      query: nonsense,
      execution: { mode: "lookup" },
    });
    const rewritten = await runKnowledgeSearch(storage, {
      query: nonsense,
      plan_hints: { rewrittenQuery: queryCase.query },
      execution: { mode: "lookup" },
    });

    expect(baseline.candidates.length).toBe(0);
    expect(rewritten.candidates.length).toBeGreaterThan(0);
  });

  it("knowledge_search with plan_hints.domain out_of_domain returns empty", async () => {
    const queryCase = getCase("mvp-001");
    const result = await runKnowledgeSearch(storage, {
      query: queryCase.query,
      execution: { mode: "lookup" },
      plan_hints: { domain: { decision: "out_of_domain" } },
    });

    expect(result.candidates).toHaveLength(0);
    expect(result.evidence).toHaveLength(0);
  });

  it("knowledge_explain merges plan_hints into plan intent and meta", async () => {
    const queryCase = getCase("mvp-001");
    const parsed = KnowledgeExplainParamsSchema.parse({
      query: queryCase.query,
      execution: { mode: "lookup" },
      topK: 4,
      plan_hints: {
        intent: { questionType: "definition" },
        meta: { plannedBy: "skill", skillName: "knowledge-retrieval" },
      },
    });
    const out = await runKnowledgeExplain(storage, parsed);
    const plan = out.plan as {
      query: string;
      intent: { questionType?: string };
      meta: { plannedBy?: string };
    };

    expect(plan.query).toBe(queryCase.query);
    expect(plan.intent.questionType).toBe("definition");
    expect(plan.meta.plannedBy).toBe("skill");
  });
});
