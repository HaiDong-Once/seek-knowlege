import { basename } from "node:path";
import { explain, normalizeSearchInput } from "@knowledge/core";
import type {
  KnowledgeLogger,
  KnowledgeStorage,
  RetrievalCandidate,
  RetrievalEvidence,
} from "@knowledge/core";
import {
  KNOWLEDGE_SEARCH_TOOL,
  KnowledgeSearchParamsSchema,
  searchParamsToSearchInput,
  type KnowledgeSearchParams,
} from "./knowledge-search.js";

const PREVIEW_CONTENT_LIMIT = 480;

export const KnowledgeExplainParamsSchema = KnowledgeSearchParamsSchema;
export type KnowledgeExplainParams = KnowledgeSearchParams;

export const KNOWLEDGE_EXPLAIN_TOOL = {
  name: "knowledge_explain",
  description:
    "执行检索并返回 plan、trace 与候选/证据；参数与 knowledge_search 一致（scope / execution / budget / plan_hints），用于调试与可解释性",
  inputSchema: KNOWLEDGE_SEARCH_TOOL.inputSchema,
};

function slimContent(content: string, verbose: boolean): string {
  if (verbose || content.length <= PREVIEW_CONTENT_LIMIT) {
    return content;
  }
  return `${content.slice(0, PREVIEW_CONTENT_LIMIT)}…`;
}

function mapCandidate(c: RetrievalCandidate, verbose: boolean) {
  return {
    id: c.id,
    document: basename(c.path),
    path: c.path,
    title: c.title,
    section: c.section ?? "",
    content: slimContent(c.content, verbose),
    score: c.score,
    source: c.source ?? "",
  };
}

function mapEvidence(e: RetrievalEvidence, verbose: boolean) {
  return {
    documentId: e.documentId,
    document: basename(e.path),
    path: e.path,
    sectionId: e.sectionId,
    section: e.section ?? "",
    content: slimContent(e.content, verbose),
    startLine: e.startLine,
    endLine: e.endLine,
    source: e.source ?? "",
  };
}

export interface RunKnowledgeExplainOptions {
  logger?: KnowledgeLogger;
}

/**
 * 执行 knowledge_explain：结构化参数与 Core explain 对齐。
 */
export async function runKnowledgeExplain(
  storage: KnowledgeStorage,
  params: KnowledgeExplainParams,
  options?: RunKnowledgeExplainOptions,
): Promise<{
  plan: unknown;
  trace: unknown;
  query: string;
  strategy: string;
  meta?: unknown;
  candidates: unknown[];
  evidence: unknown[];
}> {
  const verbose = params.verbose ?? false;
  const input = searchParamsToSearchInput(params);
  const normalizedInput = normalizeSearchInput(input);
  const logger = options?.logger;
  const started = Date.now();

  logger?.logEvent("explain_started", {
    query: normalizedInput.query,
    strategy: normalizedInput.strategy,
    executionMode: normalizedInput.mode,
    entryLayer: normalizedInput.entryLayer,
  });

  const { plan, trace, result } = await explain(input, storage, "mcp");

  const payload = {
    plan,
    trace,
    query: result.query,
    strategy: result.strategy,
    meta: result.meta,
    candidates: result.candidates.map((c) => mapCandidate(c, verbose)),
    evidence: result.evidence.map((e) => mapEvidence(e, verbose)),
  };

  logger?.logEvent("explain_finished", {
    query: result.query,
    strategy: result.strategy,
    durationMs: Date.now() - started,
    traceSteps: trace.steps.length,
    candidateCount: payload.candidates.length,
    evidenceCount: payload.evidence.length,
  });

  return payload;
}
