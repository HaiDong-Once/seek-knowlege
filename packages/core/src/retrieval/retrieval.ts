import type {
  EvidenceChunk,
  ExplainResult,
  PlanHints,
  RetrievalCandidate,
  RetrievalEvidence,
  RetrievalPlan,
  RetrievalResult,
  RetrievalStep,
  RetrievalStrategy,
  RetrievalTrace,
  SearchInput,
  RetrievalMeta,
  EntryLayer,
  ExecutionMode,
  QuestionType,
} from "../types/index.js";
import type { KnowledgeStorage } from "../storage/storage.js";
import { getKnowledgeStatus } from "../status/status.js";
import { createEmbedder, type Embedder } from "../embedding/embedder.js";

/** 与 RetrievalPlan.meta.planVersion 对齐 */
export const RETRIEVAL_PLAN_VERSION = "1.0.0";

/**
 * 模块级 Embedder 单例，检索时用于生成 query embedding。
 * 根据环境变量 EMBEDDING_PROVIDER 自动选择 local / remote，
 * 与构建时使用的模型保持一致。
 */
let _embedderPromise: Promise<Embedder> | null = null;
function getQueryEmbedder(): Promise<Embedder> {
  if (!_embedderPromise) {
    const provider = (process.env.EMBEDDING_PROVIDER ?? "local") as "local" | "remote";
    _embedderPromise = createEmbedder({
      enabled: true,
      provider,
    }).catch((err) => {
      _embedderPromise = null;
      throw err;
    });
  }
  return _embedderPromise;
}

const STRUCTURE_KEYWORDS =
  /目录|结构|页面|模块|组件|大纲|章节|有哪些|包括哪些|整体架构/;

/**
 * 域外判断：优先采用 `planHints.domain`，否则走内置关键词规则。
 * `out_of_domain` 且 `allowFallback !== true` 时视为域外（空结果）；
 * `in_domain` 时跳过内置规则；`uncertain` 或未提供则仅走内置规则。
 */
export function isOutOfDomainQuery(query: string, planHints?: PlanHints): boolean {
  const decision = planHints?.domain?.decision;
  if (decision === "in_domain") return false;
  if (decision === "out_of_domain") {
    return planHints?.execution?.allowFallback !== true;
  }
  const q = query.trim();
  if (/\bRedis\b/i.test(q) && /\bSentinel\b/i.test(q)) return true;
  if (/\bKubernetes\b/i.test(q) && /\bIngress\b/i.test(q)) return true;
  if (/\bPostgreSQL\b/i.test(q) && /逻辑复制/.test(q)) return true;
  return false;
}

const FTS_STOP = new Set(
  [
    "的",
    "了",
    "和",
    "与",
    "或",
    "哪些",
    "什么",
    "怎么",
    "如何",
    "吗",
    "呢",
    "吧",
    "啊",
    "是",
    "在",
    "有",
    "为",
    "要",
    "会",
    "可",
    "能",
    "都",
    "就",
    "还",
    "又",
    "也",
    "很",
    "更",
    "最",
    "但",
    "而",
    "及",
    "如果",
    "因为",
    "所以",
    "一个",
    "这个",
    "那个",
    "是否",
    "不会",
    "不能",
    "关于",
    "基于",
    "对于",
    "么",
    "嘛",
    "啥",
    "咋",
    "多少",
    "何时",
    "哪里",
    "哪种",
    "怎样",
    "主要",
    "包含",
    "应该",
    "需要",
    "可以",
    "将会",
    "还是",
    "或者",
    "以及",
    "还有",
    "什么",
    "哪些",
    "时",
    "用",
    "将",
    "被",
    "由",
    "从",
    "到",
    "对",
    "把",
    "让",
  ].map((s) => s),
);

/** 与 storage / 评测脚本一致的 query 分词 */
function tokenizeQueryTerms(query: string): string[] {
  const re = /[\u4e00-\u9fff]+|[A-Za-z0-9_\-/.]+/g;
  const found = query.match(re) ?? [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of found) {
    if (!seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
    if (out.length >= 14) break;
  }
  return out;
}

function escapeFtsToken(s: string): string {
  return s.replace(/"/g, '""');
}

function termSalience(t: string): number {
  if (/^[A-Za-z][A-Za-z0-9_\-]*$/.test(t)) {
    let sc = 200 + t.length * 3;
    if (/[a-z][A-Z]/.test(t)) sc += 100;
    else if (/[A-Z]/.test(t) && /[a-z]/.test(t)) sc += 120;
    else if (/^[A-Z]{2,}$/.test(t)) sc += 80;
    return sc;
  }
  if (/^\d+$/.test(t)) return 160;
  if (/^[\u4e00-\u9fff]+$/.test(t)) {
    let sc = 70 + t.length * 22;
    if (t.length >= 4) sc += 55;
    if (t.length >= 6) sc += 45;
    return sc;
  }
  if (t.length >= 4) return 80 + t.length;
  if (t.length >= 3) return 55;
  return 25 + t.length;
}

/** 从连续汉字中提取较短片段，避免超长短语 AND 导致零命中 */
function cjkRunsForFtsAnd(q: string): string[] {
  const runs = q.match(/[\u4e00-\u9fff]{3,}/g) ?? [];
  const out: string[] = [];
  for (const run of runs) {
    if (run.length <= 6) {
      out.push(run);
      continue;
    }
    out.push(run.slice(0, 4));
    const mid = run.slice(4, 8);
    if (mid.length >= 3) out.push(mid);
    if (run.length > 8) out.push(run.slice(-4));
  }
  return out;
}

function selectFtsTermsForAnd(query: string): string[] {
  const q = query.trim();
  const raw = tokenizeQueryTerms(q);
  const longHan = cjkRunsForFtsAnd(q);
  const merged = [...longHan, ...raw];
  let terms = merged.filter((t) => !FTS_STOP.has(t));
  if (terms.length === 0) terms = raw.length > 0 ? raw : merged;
  const seen = new Set<string>();
  const scored = terms.map((t) => ({ t, sc: termSalience(t) }));
  scored.sort((a, b) => b.sc - a.sc);
  const out: string[] = [];
  for (const { t } of scored) {
    if (!seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  return out;
}

function formatSingleTermForFts(t: string): string {
  if (/^[A-Za-z0-9_\-/.]+$/.test(t)) {
    return `"${escapeFtsToken(t)}"`;
  }
  const cjkRun = t.replace(/[\s\-_,.，。、]/g, "");
  if (/^[\u4e00-\u9fff]+$/.test(cjkRun) && cjkRun.length >= 2) {
    if (cjkRun.length <= 8) {
      return `"${escapeFtsToken(cjkRun)}"`;
    }
    const chars = [...cjkRun];
    return `(${chars.map((c) => `"${escapeFtsToken(c)}"`).join(" OR ")})`;
  }
  const chars = [...t].filter((c) => !/[\s\-_,.，。、]/.test(c));
  if (chars.length === 0) return `"${escapeFtsToken(t)}"`;
  if (chars.length <= 3) {
    return `"${escapeFtsToken(chars.join(""))}"`;
  }
  return `(${chars.map((c) => `"${escapeFtsToken(c)}"`).join(" OR ")})`;
}

/** 将超长单段中文拆成若干子串，避免 OR 单字召回过噪 */
function splitLongCjkTokens(terms: string[]): string[] {
  const out: string[] = [];
  for (const t of terms) {
    if (/^[\u4e00-\u9fff]{12,}$/.test(t)) {
      const win = 4;
      for (let i = 0; i < t.length; i += win) {
        out.push(t.slice(i, i + win));
      }
      continue;
    }
    out.push(t);
  }
  return out;
}

/**
 * FTS5 OR 子句（高召回，作回退）。
 * 导出供测试与兜底。
 */
export function buildFtsMatchQuery(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '""';
  let terms = tokenizeQueryTerms(trimmed);
  if (terms.length === 0) terms = [trimmed];
  terms = splitLongCjkTokens(terms);
  const parts: string[] = [];
  for (const t of terms) {
    parts.push(formatSingleTermForFts(t));
  }
  if (parts.length === 0) return `"${escapeFtsToken(trimmed)}"`;
  return parts.length === 1 ? parts[0]! : `(${parts.join(") OR (")})`;
}

function buildFtsAndQuery(terms: string[]): string {
  const parts = terms.map(formatSingleTermForFts).filter(Boolean);
  if (parts.length === 0) return '""';
  return parts.join(" AND ");
}

/** 减轻 @ 与空格对分词/FTS 的影响 */
function normalizeQueryForRetrieval(query: string): string {
  return query
    .replace(/文件\s*@\s*/g, "文件@")
    .replace(/(\S)\s*@\s*/g, "$1@")
    .trim();
}

function runFtsSearch(
  query: string,
  storage: KnowledgeStorage,
  limit: number,
  allowedDocumentIds?: string[],
  planHints?: PlanHints,
): { evidence_id: string; rank: number }[] {
  query = normalizeQueryForRetrieval(query);
  if (isOutOfDomainQuery(query, planHints)) return [];

  const salient = selectFtsTermsForAnd(query);
  const tryAnd = (n: number): { evidence_id: string; rank: number }[] => {
    const sub = salient.slice(0, Math.min(n, salient.length));
    if (sub.length < 2) return [];
    try {
      return storage.searchEvidenceFts(
        buildFtsAndQuery(sub),
        limit,
        allowedDocumentIds,
      );
    } catch {
      return [];
    }
  };

  let rows: { evidence_id: string; rank: number }[] = [];
  if (salient.length <= 1) {
    try {
      rows = storage.searchEvidenceFts(
        buildFtsMatchQuery(query),
        limit,
        allowedDocumentIds,
      );
    } catch {
      try {
        rows = storage.searchEvidenceFts(
          `"${escapeFtsToken(query.trim().slice(0, 200))}"`,
          limit,
          allowedDocumentIds,
        );
      } catch {
        rows = [];
      }
    }
    return rows;
  }

  const thresholds = [8, 7, 6, 5, 4, 3, 2] as const;
  for (const n of thresholds) {
    if (n > salient.length) continue;
    rows = tryAnd(n);
    const need = n >= 4 ? 2 : 1;
    if (rows.length >= need) break;
  }

  if (rows.length === 0) {
    try {
      rows = storage.searchEvidenceFts(
        buildFtsMatchQuery(query),
        limit,
        allowedDocumentIds,
      );
    } catch {
      try {
        rows = storage.searchEvidenceFts(
          `"${escapeFtsToken(query.trim().slice(0, 200))}"`,
          limit,
          allowedDocumentIds,
        );
      } catch {
        rows = [];
      }
    }
  }
  return rows;
}

export function planQuery(query: string): RetrievalStrategy {
  return STRUCTURE_KEYWORDS.test(query) ? "structure_first" : "evidence_first";
}

export interface SearchOptions {
  topK?: number;
  strategy?: RetrievalStrategy;
  /** 首轮检索入口层，L0=结构优先，L1=策略决定，L3=证据优先 */
  entryLayer?: EntryLayer;
}

/** 内部归一化后的检索参数；mode 参与默认 strategy/entryLayer 推导 */
interface NormalizedSearchParams {
  query: string;
  topK: number;
  strategy: RetrievalStrategy;
  entryLayer: EntryLayer;
  mode?: ExecutionMode;
  scope: SearchInput["scope"];
  budget: NonNullable<SearchInput["budget"]>;
}

interface InternalSearchOptions extends SearchOptions {
  allowedDocumentIds?: string[];
  traceSteps?: RetrievalStep[];
  traceState?: { fallbackUsed: boolean };
  planHints?: PlanHints;
}

function pushTraceStep(trace: RetrievalStep[] | undefined, step: RetrievalStep) {
  trace?.push(step);
}

function inferQuestionType(query: string): QuestionType | undefined {
  const q = query.trim();
  if (/对比|比较|区别|差异|还是/.test(q)) return "comparison";
  if (/如何|怎么|怎样/.test(q)) return "howto";
  if (/是什么|什么叫|定义|含义/.test(q)) return "definition";
  if (/哪些|包括|主要|是否/.test(q)) return "fact";
  return "open";
}

function defaultExecutionMode(input: SearchInput): ExecutionMode {
  return input.execution?.mode ?? "explore";
}

/** hints 补充 scope：仅当 input 对应维度未设置或非空列表时才采用 hints */
function mergeScope(
  base: SearchInput["scope"] | undefined,
  hint: SearchInput["scope"] | undefined,
): SearchInput["scope"] | undefined {
  if (!base && !hint) return undefined;
  const paths =
    base?.paths != null && base.paths.length > 0
      ? base.paths
      : hint?.paths;
  const tags =
    base?.tags != null && base.tags.length > 0
      ? base.tags
      : hint?.tags;
  const docTypes =
    base?.docTypes != null && base.docTypes.length > 0
      ? base.docTypes
      : hint?.docTypes;
  const out: NonNullable<SearchInput["scope"]> = {};
  if (paths != null && paths.length > 0) out.paths = paths;
  if (tags != null && tags.length > 0) out.tags = tags;
  if (docTypes != null && docTypes.length > 0) out.docTypes = docTypes;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** hints 覆盖 execution 中调用方未显式给出的字段（不含 allowFallback，其仅留在 planHints） */
function mergeExecution(
  base: SearchInput["execution"] | undefined,
  hint: PlanHints["execution"] | undefined,
): SearchInput["execution"] | undefined {
  if (!base && !hint) return undefined;
  const mode = base?.mode ?? hint?.mode;
  const strategy = base?.strategy ?? hint?.strategy;
  const entryLayer = base?.entryLayer ?? hint?.entryLayer;
  if (mode == null && strategy == null && entryLayer == null) return undefined;
  return { mode, strategy, entryLayer };
}

function mergeBudget(
  base: SearchInput["budget"] | undefined,
  hint: PlanHints["budget"] | undefined,
): SearchInput["budget"] | undefined {
  if (!base && !hint) return undefined;
  const maxCandidates = base?.maxCandidates ?? hint?.maxCandidates;
  const maxEvidenceChunks = base?.maxEvidenceChunks ?? hint?.maxEvidenceChunks;
  if (maxCandidates == null && maxEvidenceChunks == null) return undefined;
  return { maxCandidates, maxEvidenceChunks };
}

/**
 * 将 `planHints` 合并进 `SearchInput`，并给出用于 FTS/结构检索的 effective query（改写优先）。
 * 原始 `query` 保留在 `mergedInput.query`，供计划与可解释性使用。
 */
export function applyPlanHints(input: SearchInput): {
  mergedInput: SearchInput;
  effectiveQuery: string;
} {
  const hints = input.planHints;
  const rw = hints?.rewrittenQuery?.trim();
  const effectiveQuery =
    rw != null && rw.length > 0 ? rw : input.query;
  return {
    mergedInput: {
      ...input,
      scope: mergeScope(input.scope, hints?.scope),
      execution: mergeExecution(input.execution, hints?.execution),
      budget: mergeBudget(input.budget, hints?.budget) ?? input.budget,
      planHints: hints,
    },
    effectiveQuery,
  };
}

function computeTargetLayers(
  entryLayer: EntryLayer,
  strategy: RetrievalStrategy,
): EntryLayer[] {
  if (entryLayer === "L0") return ["L0", "L1", "L3"];
  if (entryLayer === "L3") return ["L3", "L1"];
  return strategy === "structure_first" ? ["L1", "L3"] : ["L3", "L1"];
}

function buildRetrievalPlanFromApplied(
  applied: ReturnType<typeof applyPlanHints>,
  plannedBy: RetrievalPlan["meta"]["plannedBy"],
): RetrievalPlan {
  const { mergedInput, effectiveQuery } = applied;
  const normalized = normalizeSearchInput(mergedInput, effectiveQuery);
  const mode = defaultExecutionMode(mergedInput);
  const hints = mergedInput.planHints;
  return {
    query: mergedInput.query,
    intent: {
      mode,
      questionType:
        hints?.intent?.questionType ?? inferQuestionType(mergedInput.query),
    },
    scope: mergedInput.scope,
    execution: {
      strategy: normalized.strategy,
      entryLayer: normalized.entryLayer,
      targetLayers: computeTargetLayers(normalized.entryLayer, normalized.strategy),
    },
    budget: normalized.budget,
    meta: {
      plannedBy: hints?.meta?.plannedBy ?? plannedBy,
      planVersion: RETRIEVAL_PLAN_VERSION,
    },
  };
}

/**
 * 从 SearchInput 生成 RetrievalPlan（先 applyPlanHints，再与 normalizeSearchInput 推导对齐）。
 */
export function buildRetrievalPlan(
  input: SearchInput,
  plannedBy: RetrievalPlan["meta"]["plannedBy"] = "default_planner",
): RetrievalPlan {
  return buildRetrievalPlanFromApplied(applyPlanHints(input), plannedBy);
}

function planToSearchInput(plan: RetrievalPlan): SearchInput {
  return {
    query: plan.query,
    scope: plan.scope,
    execution: {
      mode: plan.intent.mode,
      strategy: plan.execution.strategy,
      entryLayer: plan.execution.entryLayer,
    },
    budget: plan.budget,
  };
}

const DEFAULT_MAX_CANDIDATES = 10;
const DEFAULT_MAX_EVIDENCE_CHUNKS = 10;

function hasScope(scope: SearchInput["scope"]): boolean {
  if (!scope) return false;
  const hasPaths = scope.paths != null && scope.paths.length > 0;
  const hasTags = scope.tags != null && scope.tags.length > 0;
  const hasDocTypes = scope.docTypes != null && scope.docTypes.length > 0;
  return hasPaths || hasTags || hasDocTypes;
}

/** mode 对应的默认 strategy：map/read→结构优先，lookup→证据优先，explore→按问题规划 */
function defaultStrategyForMode(mode: ExecutionMode, query: string): RetrievalStrategy {
  switch (mode) {
    case "map":
    case "read":
      return "structure_first";
    case "lookup":
      return "evidence_first";
    case "explore":
      return planQuery(query);
    default:
      return planQuery(query);
  }
}

/** mode 对应的默认 entryLayer：map→L0，lookup→L3，read/explore→L1 */
function defaultEntryLayerForMode(mode: ExecutionMode): EntryLayer {
  switch (mode) {
    case "map":
      return "L0";
    case "lookup":
      return "L3";
    case "read":
    case "explore":
      return "L1";
    default:
      return "L1";
  }
}

function defaultEntryLayerForStrategy(strategy: RetrievalStrategy): EntryLayer {
  return strategy === "structure_first" ? "L1" : "L3";
}

function normalizeBudget(
  budget: SearchInput["budget"],
  mode?: ExecutionMode,
): NonNullable<SearchInput["budget"]> {
  const defaults =
    mode === "read"
      ? { maxCandidates: 6, maxEvidenceChunks: 12 }
      : mode === "explore"
        ? { maxCandidates: 12, maxEvidenceChunks: 24 }
        : {
            maxCandidates: DEFAULT_MAX_CANDIDATES,
            maxEvidenceChunks: DEFAULT_MAX_EVIDENCE_CHUNKS,
          };
  const maxCandidates = budget?.maxCandidates ?? defaults.maxCandidates;
  const maxEvidenceChunks =
    budget?.maxEvidenceChunks ??
    (budget?.maxCandidates != null
      ? budget.maxCandidates
      : defaults.maxEvidenceChunks);
  return {
    maxCandidates,
    maxEvidenceChunks,
  };
}

function deriveRetrievalTopK(
  budget: NonNullable<SearchInput["budget"]>,
): number {
  return Math.max(
    budget.maxCandidates ?? DEFAULT_MAX_CANDIDATES,
    Math.ceil((budget.maxEvidenceChunks ?? DEFAULT_MAX_EVIDENCE_CHUNKS) / 3),
  );
}

/**
 * @param retrievalQuery 用于 mode/strategy 推导与下游 FTS 的查询串；默认 `input.query`（改写场景下传入 effectiveQuery）。
 */
export function normalizeSearchInput(
  input: SearchInput,
  retrievalQuery?: string,
): NormalizedSearchParams {
  const q = retrievalQuery ?? input.query;
  const mode = input.execution?.mode;
  const strategy =
    input.execution?.strategy ??
    (mode ? defaultStrategyForMode(mode, q) : planQuery(q));
  const budget = normalizeBudget(input.budget, mode);
  const entryLayer =
    input.execution?.entryLayer ??
    (mode ? defaultEntryLayerForMode(mode) : defaultEntryLayerForStrategy(strategy));
  return {
    query: q,
    topK: deriveRetrievalTopK(budget),
    strategy,
    entryLayer,
    mode,
    scope: input.scope,
    budget,
  };
}

/**
 * 是否至少有一种 scope 维度被核心层实际执行（paths/docTypes 已实现；tags 在具备存储能力后纳入）。
 * 用于 meta.scopeApplied：仅当“真正参与结果收窄”时为 true。
 */
function scopeActuallyApplied(
  scope: SearchInput["scope"],
  tagsSupported: boolean,
): boolean {
  if (!scope) return false;
  const pathsUsed = scope.paths != null && scope.paths.length > 0;
  const docTypesUsed = scope.docTypes != null && scope.docTypes.length > 0;
  const tagsUsed = tagsSupported && scope.tags != null && scope.tags.length > 0;
  return pathsUsed || docTypesUsed || tagsUsed;
}

/**
 * Resolve allowed document IDs from scope constraints before retrieval.
 */
function resolveScopedDocumentIds(
  storage: KnowledgeStorage,
  scope: SearchInput["scope"],
): string[] | undefined {
  if (!scope || !hasScope(scope)) return undefined;
  const paths = scope.paths ?? [];
  const docTypes = scope.docTypes ?? [];
  const tags = scope.tags ?? [];
  let allowedDocs = paths.length > 0
    ? storage.getDocumentsByPaths(paths)
    : storage.getAllDocuments();
  if (docTypes.length > 0) {
    allowedDocs = allowedDocs.filter(d => docTypes.includes(d.contentType));
  }
  if (tags.length > 0) {
    const byTags = storage.getDocumentsByTagSet(tags);
    const tagDocIds = new Set(byTags.map(d => d.id));
    allowedDocs = allowedDocs.filter(d => tagDocIds.has(d.id));
  }
  return allowedDocs.map(d => d.id);
}

/**
 * 按 scope（paths / tags / docTypes）对检索结果做后过滤。
 * paths 为路径前缀匹配，docTypes 为 contentType 过滤，tags 为文档标签 AND 过滤。
 */
export function filterByScope(
  result: RetrievalResult,
  storage: KnowledgeStorage,
  scope: NonNullable<SearchInput["scope"]>,
): RetrievalResult {
  const paths = scope.paths ?? [];
  const docTypes = scope.docTypes ?? [];
  const tags = scope.tags ?? [];
  let allowedDocs =
    paths.length > 0
      ? storage.getDocumentsByPaths(paths)
      : storage.getAllDocuments();
  if (docTypes.length > 0) {
    allowedDocs = allowedDocs.filter((d) => docTypes.includes(d.contentType));
  }
  if (tags.length > 0) {
    const byTags = storage.getDocumentsByTagSet(tags);
    const tagPathSet = new Set(byTags.map((d) => d.path));
    allowedDocs = allowedDocs.filter((d) => tagPathSet.has(d.path));
  }
  const allowedPathSet = new Set(allowedDocs.map((d) => d.path));

  const pathAllowed = (path: string) => allowedPathSet.has(path);

  return {
    ...result,
    candidates: result.candidates.filter((c) => pathAllowed(c.path)),
    evidence: result.evidence.filter((e) => pathAllowed(e.path)),
  };
}

/**
 * 按 budget 截断 candidates 与 evidence。
 */
export function applyBudget(
  result: RetrievalResult,
  budget: NonNullable<SearchInput["budget"]>,
): RetrievalResult {
  const maxCandidates = budget.maxCandidates;
  const maxEvidenceChunks = budget.maxEvidenceChunks;
  return {
    ...result,
    candidates:
      maxCandidates != null && maxCandidates > 0
        ? result.candidates.slice(0, maxCandidates)
        : result.candidates,
    evidence:
      maxEvidenceChunks != null && maxEvidenceChunks > 0
        ? result.evidence.slice(0, maxEvidenceChunks)
        : result.evidence,
  };
}

function sectionMatchScore(title: string | null, terms: string[]): number {
  if (!title || terms.length === 0) return 0;
  return terms.filter((t) => title.includes(t)).length;
}

function countTermHits(text: string | null | undefined, terms: string[]): number {
  if (!text || terms.length === 0) return 0;
  const haystack = text.toLocaleLowerCase();
  let hits = 0;
  for (const term of terms) {
    const needle = term.trim().toLocaleLowerCase();
    if (needle && haystack.includes(needle)) hits += 1;
  }
  return hits;
}

/** 用于标题/路径加权的查询实体：连续中文、专有英文、长英文词 */
function extractQueryEntities(query: string): string[] {
  const q = normalizeQueryForRetrieval(query);
  const tokens = tokenizeQueryTerms(q);
  const seen = new Set<string>();
  const out: string[] = [];

  const add = (s: string): boolean => {
    const t = s.trim();
    if (t.length < 2 || seen.has(t)) return false;
    seen.add(t);
    out.push(t);
    return out.length >= 16;
  };

  const hanRuns = q.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  for (const run of hanRuns) {
    if (add(run)) return out;
    if (run.length >= 5 && add(run.slice(0, 5))) return out;
  }
  for (const t of tokens) {
    if (out.length >= 16) break;
    if (FTS_STOP.has(t)) continue;
    if (/^[A-Za-z][A-Za-z0-9_\-]*$/.test(t)) {
      if (/[A-Z]/.test(t) || t.length >= 4) add(t);
      continue;
    }
    if (/^[\u4e00-\u9fff]+$/.test(t) && t.length >= 2) add(t);
  }
  return out;
}

function entityPathTitleBonus(
  docTitle: string,
  sectionTitle: string,
  path: string,
  entities: string[],
): number {
  if (entities.length === 0) return 0;
  const dt = docTitle.toLocaleLowerCase();
  const st = sectionTitle.toLocaleLowerCase();
  const pt = path.toLocaleLowerCase();
  let bonus = 0;
  for (const e of entities) {
    const el = e.toLocaleLowerCase();
    if (el.length < 2) continue;
    if (dt.includes(el)) bonus += 15;
    if (st.includes(el)) bonus += 10;
    if (pt.includes(el)) bonus += 8;
  }
  return bonus;
}

function genericStructureHintScore(text: string): number {
  return STRUCTURE_KEYWORDS.test(text) ? 1 : 0;
}

function preferredCandidateBonus(
  candidate: RetrievalCandidate,
  planHints?: PlanHints,
): number {
  const prefs = planHints?.hints;
  if (!prefs) return 0;
  let b = 0;
  const pathLower = candidate.path.toLocaleLowerCase();
  const titleLower = (candidate.title ?? "").toLocaleLowerCase();
  const secLower = (candidate.section ?? "").toLocaleLowerCase();
  for (const pref of prefs.preferredDocuments ?? []) {
    const p = pref.trim().toLocaleLowerCase();
    if (p.length < 2) continue;
    if (pathLower.includes(p) || titleLower.includes(p)) b += 25;
  }
  for (const pref of prefs.preferredSections ?? []) {
    const p = pref.trim().toLocaleLowerCase();
    if (p.length < 2) continue;
    if (secLower.includes(p)) b += 20;
  }
  return b;
}

function preferredChunkBonus(
  docTitle: string,
  path: string,
  sectionTitle: string,
  planHints?: PlanHints,
): number {
  const prefs = planHints?.hints;
  if (!prefs) return 0;
  let b = 0;
  const pathLower = path.toLocaleLowerCase();
  const titleLower = docTitle.toLocaleLowerCase();
  const secLower = sectionTitle.toLocaleLowerCase();
  for (const pref of prefs.preferredDocuments ?? []) {
    const p = pref.trim().toLocaleLowerCase();
    if (p.length < 2) continue;
    if (pathLower.includes(p) || titleLower.includes(p)) b += 25;
  }
  for (const pref of prefs.preferredSections ?? []) {
    const p = pref.trim().toLocaleLowerCase();
    if (p.length < 2) continue;
    if (secLower.includes(p)) b += 20;
  }
  return b;
}

function buildScoringTerms(query: string, planHints?: PlanHints): string[] {
  const entities = extractQueryEntities(query);
  const base = selectFtsTermsForAnd(query).slice(0, 12);
  const out: string[] = [];
  const seen = new Set<string>();

  const push = (value: string): boolean => {
    if (!value || seen.has(value)) return false;
    seen.add(value);
    out.push(value);
    return out.length >= 28;
  };

  for (const term of planHints?.queryAliases ?? []) {
    const t = term.trim();
    if (t) push(t);
  }
  for (const term of planHints?.filters?.mustInclude ?? []) {
    const t = term.trim();
    if (t) push(t);
  }
  for (const term of planHints?.filters?.shouldInclude ?? []) {
    const t = term.trim();
    if (t) push(t);
  }

  for (const term of entities) push(term);
  for (const term of base) {
    push(term);
    if (/^[\u4e00-\u9fff]{4,}$/.test(term)) {
      for (let i = 0; i < term.length - 1 && out.length < 28; i++) {
        push(term.slice(i, i + 2));
      }
    }
    if (out.length >= 28) break;
  }

  return out;
}

function chunksFromStructurePath(
  query: string,
  storage: KnowledgeStorage,
  topK: number,
  allowedDocumentIds?: string[],
): EvidenceChunk[] {
  const terms = tokenizeQueryTerms(query);
  const fallbackTerms =
    terms.length > 0 ? terms : query.trim() ? [query.trim()] : [];
  const sections = storage.searchSectionsByTitleTokens(query, 500, allowedDocumentIds);
  const scored = sections.map((s) => ({
    section: s,
    score: sectionMatchScore(s.title, fallbackTerms),
  }));
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (a.section.ordinal ?? 0) - (b.section.ordinal ?? 0);
  });
  const seenSection = new Set<string>();
  const orderedSectionIds: string[] = [];
  for (const { section: s } of scored) {
    if (seenSection.has(s.id)) continue;
    seenSection.add(s.id);
    orderedSectionIds.push(s.id);
  }
  const chunkLimit = Math.max(topK * 6, 40);
  return storage.getEvidenceChunksBySectionIds(
    orderedSectionIds.slice(0, 100),
    chunkLimit,
  );
}

function rerankChunksByQueryOverlap(
  query: string,
  chunks: EvidenceChunk[],
  storage: KnowledgeStorage,
  planHints?: PlanHints,
): EvidenceChunk[] {
  const q = normalizeQueryForRetrieval(query);
  const qt = buildScoringTerms(q, planHints);
  if (qt.length === 0) return chunks;
  const secIds = [
    ...new Set(chunks.map((c) => c.sectionId).filter(Boolean) as string[]),
  ];
  const sections = storage.getSectionsByIds(secIds);
  const secTitle = new Map(sections.map((s) => [s.id, s.title ?? ""]));
  const docIds = [...new Set(chunks.map((c) => c.documentId))];
  const docsById = new Map(
    storage.getDocumentsByIds(docIds).map((d) => [d.id, d]),
  );
  const structureIntent = STRUCTURE_KEYWORDS.test(q);
  const entities = extractQueryEntities(q);

  // 统计每个文档命中多少 chunk，用于密度加权
  const docHitCount = new Map<string, number>();
  for (const ch of chunks) {
    docHitCount.set(ch.documentId, (docHitCount.get(ch.documentId) ?? 0) + 1);
  }

  // 计算文档级密度奖励（一次性奖励，不是每个chunk重复加）
  const docDensityBonus = new Map<string, number>();
  for (const [docId, hits] of docHitCount.entries()) {
    if (hits <= 1) {
      docDensityBonus.set(docId, 0);
    } else if (hits <= 3) {
      // 2-3 次命中：适度奖励
      docDensityBonus.set(docId, hits * 2);
    } else {
      // 超过 3 次：递增放缓，避免大文档垄断
      docDensityBonus.set(docId, 6 + Math.min((hits - 3), 3) * 1);
    }
  }

  const scored = chunks.map((ch, index) => {
    const title = ch.sectionId ? secTitle.get(ch.sectionId) ?? "" : "";
    const doc = docsById.get(ch.documentId);
    const docTitle = doc?.title ?? "";
    const path = doc?.path ?? "";
    const preview = ch.content.slice(0, 600);
    const titleHits = countTermHits(title, qt);
    const docTitleHits = countTermHits(docTitle, qt);
    const pathHits = countTermHits(path, qt);
    const contentHits = countTermHits(preview, qt);
    let signal =
      titleHits * 6 +
      docTitleHits * 4 +
      pathHits * 3 +
      contentHits * 2;
    signal += entityPathTitleBonus(docTitle, title, path, entities);
    if (titleHits > 0 && contentHits > 0) signal += 3;
    if (structureIntent && genericStructureHintScore(`${title}\n${docTitle}`) > 0) {
      signal += 4;
    }
    // P0 修复：文档密度加权 —— 文档整体奖励一次，不是每个chunk重复加
    const densityBonus = docDensityBonus.get(ch.documentId) ?? 0;
    signal += densityBonus;
    signal += preferredChunkBonus(docTitle, path, title, planHints);
    return { ch, signal, index };
  });
  scored.sort((a, b) => {
    if (b.signal !== a.signal) return b.signal - a.signal;
    return a.index - b.index;
  });
  return scored.map((x) => x.ch);
}

function getEvidenceChunksForQuery(
  query: string,
  storage: KnowledgeStorage,
  topK: number,
  allowedDocumentIds?: string[],
  planHints?: PlanHints,
): {
  chunks: EvidenceChunk[];
  rankById: Map<string, number>;
} {
  const q = normalizeQueryForRetrieval(query);
  const rows = runFtsSearch(
    q,
    storage,
    Math.max(topK * 14, 72),
    allowedDocumentIds,
    planHints,
  );
  const ids = rows.map((r) => r.evidence_id);
  const rankById = new Map(rows.map((r) => [r.evidence_id, r.rank]));
  let chunks = storage.getEvidenceChunksByIds(ids);
  chunks = rerankChunksByQueryOverlap(q, chunks, storage, planHints);
  return { chunks, rankById };
}

/**
 * 向量 KNN 召回：对 query 生成 embedding，然后 KNN 搜索
 */
async function getVectorChunks(
  query: string,
  storage: KnowledgeStorage,
  limit: number,
  allowedDocumentIds?: string[],
): Promise<EvidenceChunk[]> {
  if (!storage.hasVectorIndex() || !storage.hasEmbeddingData()) {
    return [];
  }

  try {
    // Generate query embedding using cached Embedder singleton
    const embedder = await getQueryEmbedder();
    const vectors = await embedder.embed([query]);
    const queryEmbedding = vectors[0]!;

    // KNN search
    const results = storage.searchVectorKnn(queryEmbedding, limit, allowedDocumentIds);
    if (results.length === 0) {
      return [];
    }

    // Get full chunk data
    const evidenceIds = results.map(r => r.evidenceId);
    return storage.getEvidenceChunksByIds(evidenceIds);
  } catch {
    // If anything goes wrong, return empty
    return [];
  }
}

/** 合并结果，附带来源信息 */
interface MergeResult {
  chunks: EvidenceChunk[];
  sourceMap: Map<string, string[]>;
}

function mergeAvailableChunks(
  ftsChunks: EvidenceChunk[],
  structChunks: EvidenceChunk[],
  vectorChunks: EvidenceChunk[],
  ftsFirst: boolean,
): MergeResult {
  if (vectorChunks.length === 0) {
    // Original two-way merge
    if (ftsChunks.length > 0 && structChunks.length > 0) {
      return rrfMergeChunks([
        { chunks: ftsChunks, weight: ftsFirst ? 1.2 : 1, label: "fts" },
        { chunks: structChunks, weight: ftsFirst ? 1 : 1.15, label: "structure" },
      ]);
    }
    if (ftsChunks.length > 0) {
      const sourceMap = new Map(ftsChunks.map((c) => [c.id, ["fts"]]));
      return { chunks: ftsChunks, sourceMap };
    }
    const sourceMap = new Map(structChunks.map((c) => [c.id, ["structure"]]));
    return { chunks: structChunks, sourceMap };
  }

  // Three-way merge with vector
  return rrfMergeChunks([
    { chunks: ftsChunks, weight: ftsFirst ? 1.2 : 1, label: "fts" },
    { chunks: structChunks, weight: ftsFirst ? 1 : 1.15, label: "structure" },
    { chunks: vectorChunks, weight: 1.1, label: "vector" },
  ]);
}

interface RankedChunkList {
  chunks: EvidenceChunk[];
  weight: number;
  /** 通道标签，用于标记结果来源 */
  label?: string;
}

/** RRF 合并结果，附带每个 chunk 的来源通道 */
interface RrfMergeResult {
  chunks: EvidenceChunk[];
  /** chunkId → 命中的通道标签集合，如 ["fts", "vector"] */
  sourceMap: Map<string, string[]>;
}

function rrfMergeChunks(
  lists: RankedChunkList[],
): RrfMergeResult {
  const score = new Map<string, number>();
  const byId = new Map<string, EvidenceChunk>();
  const sourceMap = new Map<string, string[]>();

  for (const { chunks, weight, label } of lists) {
    chunks.forEach((ch, i) => {
      byId.set(ch.id, ch);
      score.set(ch.id, (score.get(ch.id) ?? 0) + weight / (20 + i));
      if (label) {
        const sources = sourceMap.get(ch.id) ?? [];
        if (!sources.includes(label)) {
          sources.push(label);
          sourceMap.set(ch.id, sources);
        }
      }
    });
  }

  const ids = [...byId.keys()].sort((a, b) => (score.get(b)! - score.get(a)!));
  return { chunks: ids.map((id) => byId.get(id)!), sourceMap };
}

export function searchStructureFirst(
  query: string,
  storage: KnowledgeStorage,
  topK: number,
): Pick<RetrievalResult, "candidates" | "evidence"> {
  const chunks = chunksFromStructurePath(query, storage, topK);
  return assembleFromChunks(chunks, storage, topK);
}

export function searchEvidenceFirst(
  query: string,
  storage: KnowledgeStorage,
  topK: number,
): Pick<RetrievalResult, "candidates" | "evidence"> {
  const { chunks, rankById } = getEvidenceChunksForQuery(query, storage, topK);
  const { candidates, evidence } = assembleFromChunks(chunks, storage, topK);
  const scoreFromRank = (id: string, i: number) => {
    const r = rankById.get(id);
    if (r == null) return 1000 - i;
    return -r;
  };
  return {
    candidates: candidates.map((c, i) => ({
      ...c,
      score: scoreFromRank(c.id, i),
    })),
    evidence,
  };
}

function mergedSectionContent(
  storage: KnowledgeStorage,
  sectionId: string | null,
  fallback: string,
): string {
  if (!sectionId) return fallback;
  const own = storage.getEvidenceChunksForSection(sectionId);
  const ownText = own.map((c) => c.content).join("\n");
  const secs = storage.getSectionsByIds([sectionId]);
  const lev = secs[0]?.level ?? 99;
  if (ownText.length < 200 && lev > 1) {
    const sub = storage.getEvidenceChunksForSectionSubtree(sectionId);
    const full = sub.map((c) => c.content).join("\n\n");
    if (full.length > ownText.length + 80) {
      return full.length > 8500 ? `${full.slice(0, 8500)}\n…` : full;
    }
  }
  if (own.length === 0) return fallback;
  const j = own.map((c) => c.content).join("\n\n");
  return j.length > 6500 ? `${j.slice(0, 6500)}\n…` : j;
}

function assembleFromChunks(
  chunks: EvidenceChunk[],
  storage: KnowledgeStorage,
  topK: number,
  sourceMap?: Map<string, string[]>,
): Pick<RetrievalResult, "candidates" | "evidence"> {
  const docIds = [...new Set(chunks.map((c) => c.documentId))];
  const docs = storage.getDocumentsByIds(docIds);
  const docById = new Map(docs.map((d) => [d.id, d]));
  const sectionIds = [
    ...new Set(chunks.map((c) => c.sectionId).filter(Boolean) as string[]),
  ];
  const sections = storage.getSectionsByIds(sectionIds);
  const sectionById = new Map(sections.map((s) => [s.id, s]));

  const evidence: RetrievalEvidence[] = [];
  const candidates: RetrievalCandidate[] = [];
  const seenCandidate = new Set<string>();

  for (let i = 0; i < chunks.length && evidence.length < topK * 3; i++) {
    const ch = chunks[i]!;
    const doc = docById.get(ch.documentId);
    if (!doc) continue;
    const sec = ch.sectionId ? sectionById.get(ch.sectionId) : undefined;
    const sectionTitle = sec?.title ?? null;
    const body = mergedSectionContent(storage, ch.sectionId, ch.content);
    const source = sourceMap?.get(ch.id)?.join("+") ?? undefined;
    evidence.push({
      documentId: doc.id,
      document: doc.title,
      path: doc.path,
      sectionId: ch.sectionId,
      section: sectionTitle,
      content: body,
      startLine: ch.startLine,
      endLine: ch.endLine,
      source,
    });
    const candKey = `${ch.documentId}\0${ch.sectionId ?? ""}`;
    if (!seenCandidate.has(candKey) && candidates.length < topK) {
      seenCandidate.add(candKey);
      candidates.push({
        id: ch.id,
        document: doc.title,
        path: doc.path,
        title: doc.title,
        section: sectionTitle,
        content: body,
        score: 1000 - i,
        source,
      });
    }
  }

  return { candidates, evidence };
}

function finalizeCandidateOrder(
  query: string,
  candidates: RetrievalCandidate[],
  topK: number,
  planHints?: PlanHints,
): RetrievalCandidate[] {
  const q = normalizeQueryForRetrieval(query);
  const qt = buildScoringTerms(q, planHints);
  const structureIntent = STRUCTURE_KEYWORDS.test(q);
  const entities = extractQueryEntities(q);

  // P0 修复：统计每个文档有多少候选命中，用于密度加权
  // 同一个文档多个候选命中说明相关性更高，整体上浮
  const docHitCount = new Map<string, number>();
  for (const cand of candidates) {
    docHitCount.set(cand.path, (docHitCount.get(cand.path) ?? 0) + 1);
  }

  const ordered = [...candidates].sort((a, b) => {
    const scoreCandidate = (candidate: RetrievalCandidate): number => {
      const sectionHits = countTermHits(candidate.section, qt);
      const titleHits = countTermHits(candidate.title, qt);
      const pathHits = countTermHits(candidate.path, qt);
      const contentHits = countTermHits(candidate.content.slice(0, 600), qt);
      let signal =
        sectionHits * 6 +
        titleHits * 4 +
        pathHits * 3 +
        contentHits * 2;
      signal += entityPathTitleBonus(
        candidate.title ?? "",
        candidate.section ?? "",
        candidate.path,
        entities,
      );
      if (sectionHits > 0 && contentHits > 0) signal += 3;
      if (
        structureIntent &&
        genericStructureHintScore(`${candidate.section ?? ""}\n${candidate.title}`) > 0
      ) {
        signal += 4;
      }
      // P0 修复：文档密度加权 —— 同一个文档多个候选命中时加分
      const hitCount = docHitCount.get(candidate.path) ?? 0;
      if (hitCount > 1) {
        // 命中越多加分越多，封顶 +6 避免过度
        signal += Math.min(hitCount * 1.5, 6);
      }
      signal += preferredCandidateBonus(candidate, planHints);
      return signal;
    };

    const signalDiff = scoreCandidate(b) - scoreCandidate(a);
    if (signalDiff !== 0) return signalDiff;
    if (b.score !== a.score) return b.score - a.score;
    return a.path.localeCompare(b.path);
  });

  return ordered.slice(0, topK);
}

/**
 * 内部检索实现：不填充 meta，供 search() 两种入参共用。
 * entryLayer 决定首轮入口：L0→结构优先，L3→证据优先，L1→由 strategy 决定。
 * 传入 traceSteps 时写入各阶段耗时与产出（供 explain）。
 */
async function searchInternal(
  query: string,
  storage: KnowledgeStorage,
  options?: InternalSearchOptions,
): Promise<RetrievalResult> {
  const topK = options?.topK ?? 10;
  const trace = options?.traceSteps;
  const traceState = options?.traceState;
  const allowedDocumentIds = options?.allowedDocumentIds;

  if (isOutOfDomainQuery(query, options?.planHints)) {
    pushTraceStep(trace, {
      step: "search_fts",
      layer: "L3",
      action: "skipped_out_of_domain",
      durationMs: 0,
      outputCount: 0,
    });
    pushTraceStep(trace, {
      step: "assemble_results",
      action: "empty",
      durationMs: 0,
      outputCount: 0,
    });
    return {
      query,
      strategy: "evidence_first",
      candidates: [],
      evidence: [],
    };
  }

  const strategy = options?.strategy ?? planQuery(query);
  const entryLayer =
    options?.entryLayer ?? defaultEntryLayerForStrategy(strategy);

  if (strategy === "structure_first") {
    let t0 = performance.now();
    const { chunks: ftsChunks, rankById } = getEvidenceChunksForQuery(
      query,
      storage,
      topK,
      allowedDocumentIds,
      options?.planHints,
    );
    pushTraceStep(trace, {
      step: "search_fts",
      layer: "L3",
      action: "fts_evidence",
      durationMs: performance.now() - t0,
      outputCount: ftsChunks.length,
    });

    t0 = performance.now();
    const structChunks = chunksFromStructurePath(
      query,
      storage,
      topK,
      allowedDocumentIds,
    );
    pushTraceStep(trace, {
      step: "search_structure",
      layer: "L1",
      action: "section_title_tokens",
      durationMs: performance.now() - t0,
      outputCount: structChunks.length,
    });

    t0 = performance.now();
    const vectorChunks = await getVectorChunks(
      query,
      storage,
      Math.max(topK * 8, 40),
      allowedDocumentIds,
    );
    pushTraceStep(trace, {
      step: "search_vector",
      layer: "L3",
      action: "vector_knn",
      durationMs: performance.now() - t0,
      outputCount: vectorChunks.length,
    });

    const merged = mergeAvailableChunks(
      ftsChunks,
      structChunks,
      vectorChunks,
      entryLayer === "L3",
    );
    if (
      traceState &&
      ftsChunks.length === 0 &&
      structChunks.length === 0 &&
      vectorChunks.length > 0 &&
      merged.chunks.length > 0
    ) {
      traceState.fallbackUsed = true;
    }

    if (merged.chunks.length === 0) {
      pushTraceStep(trace, {
        step: "assemble_results",
        layer: entryLayer,
        action: "merge_rank_finalize",
        durationMs: 0,
        outputCount: 0,
        inputCount: 0,
      });
      return {
        query,
        strategy: "structure_first",
        candidates: [],
        evidence: [],
      };
    }
    t0 = performance.now();
    const { candidates, evidence } = assembleFromChunks(merged.chunks, storage, topK, merged.sourceMap);
    const ordered = finalizeCandidateOrder(
      query,
      candidates.map((c, i) => ({
        ...c,
        score:
          rankById.get(c.id) != null
            ? -rankById.get(c.id)!
            : 500 - i,
      })),
      topK,
      options?.planHints,
    );
    pushTraceStep(trace, {
      step: "assemble_results",
      layer: entryLayer,
      action: "merge_rank_finalize",
      durationMs: performance.now() - t0,
      outputCount: ordered.length,
      inputCount: merged.chunks.length,
    });
    return { query, strategy: "structure_first", candidates: ordered, evidence };
  }

  let t0 = performance.now();
  const { chunks: ftsChunks, rankById } = getEvidenceChunksForQuery(
    query,
    storage,
    topK,
    allowedDocumentIds,
    options?.planHints,
  );
  pushTraceStep(trace, {
    step: "search_fts",
    layer: "L3",
    action: "fts_evidence",
    durationMs: performance.now() - t0,
    outputCount: ftsChunks.length,
  });

  let structChunks: EvidenceChunk[] = [];
  if (entryLayer === "L3") {
    pushTraceStep(trace, {
      step: "search_structure",
      layer: "L1",
      action: "skipped",
      durationMs: 0,
      outputCount: 0,
      reason: "entry_layer_L3",
    });
  } else {
    t0 = performance.now();
    structChunks = chunksFromStructurePath(
      query,
      storage,
      topK,
      allowedDocumentIds,
    );
    pushTraceStep(trace, {
      step: "search_structure",
      layer: "L1",
      action: "section_title_tokens",
      durationMs: performance.now() - t0,
      outputCount: structChunks.length,
    });
  }

  t0 = performance.now();
  const vectorChunks = await getVectorChunks(
    query,
    storage,
    Math.max(topK * 8, 40),
    allowedDocumentIds,
  );
  pushTraceStep(trace, {
    step: "search_vector",
    layer: "L3",
    action: "vector_knn",
    durationMs: performance.now() - t0,
    outputCount: vectorChunks.length,
  });

  const merged = mergeAvailableChunks(
    ftsChunks,
    structChunks,
    vectorChunks,
    entryLayer !== "L0",
  );
  if (
    traceState &&
    ftsChunks.length === 0 &&
    structChunks.length === 0 &&
    vectorChunks.length > 0 &&
    merged.chunks.length > 0
  ) {
    traceState.fallbackUsed = true;
  }

  if (merged.chunks.length === 0) {
    pushTraceStep(trace, {
      step: "assemble_results",
      layer: entryLayer,
      action: "merge_rank_finalize",
      durationMs: 0,
      outputCount: 0,
      inputCount: 0,
    });
    return {
      query,
      strategy: "evidence_first",
      candidates: [],
      evidence: [],
    };
  }

  t0 = performance.now();
  const ev = assembleFromChunks(merged.chunks, storage, topK, merged.sourceMap);
  const ordered = finalizeCandidateOrder(
    query,
    ev.candidates.map((c, i) => ({
      ...c,
      score:
        rankById.get(c.id) != null
          ? -rankById.get(c.id)!
          : 1000 - i,
    })),
    topK,
    options?.planHints,
  );
  pushTraceStep(trace, {
    step: "assemble_results",
    layer: entryLayer,
    action: "merge_rank_finalize",
    durationMs: performance.now() - t0,
    outputCount: ordered.length,
    inputCount: merged.chunks.length,
  });
  return {
    query,
    strategy: "evidence_first",
    candidates: ordered,
    evidence: ev.evidence,
  };
}

/** explain / 内部 trace 路径：传入改写 query 与 planHints，避免与 plan.query（原始问句）脱节 */
export type SearchWithTraceExtras = {
  effectiveQuery?: string;
  planHints?: PlanHints;
};

/**
 * 带 trace 的检索，与 SearchInput 管线（scope、budget、meta）一致。
 */
export async function searchWithTrace(
  plan: RetrievalPlan,
  storage: KnowledgeStorage,
  extras?: SearchWithTraceExtras,
): Promise<{ result: RetrievalResult; trace: RetrievalTrace }> {
  const input = planToSearchInput(plan);
  const retrievalQ = extras?.effectiveQuery ?? plan.query;
  const normalized = normalizeSearchInput(input, retrievalQ);
  const totalStart = performance.now();
  const steps: RetrievalStep[] = [];
  const traceState = { fallbackUsed: false };

  const tPlan = performance.now();
  const allowedDocumentIds = resolveScopedDocumentIds(
    storage,
    normalized.scope,
  );
  pushTraceStep(steps, {
    step: "plan_query",
    action: "normalize_scope",
    durationMs: performance.now() - tPlan,
    outputCount: allowedDocumentIds?.length ?? storage.getAllDocuments().length,
    inputCount: 1,
  });

  let result = await searchInternal(normalized.query, storage, {
    topK: normalized.topK,
    strategy: normalized.strategy,
    entryLayer: normalized.entryLayer,
    allowedDocumentIds: allowedDocumentIds,
    traceSteps: steps,
    traceState: traceState,
    planHints: extras?.planHints,
  });

  const tPost = performance.now();
  const preFilterCandidates = result.candidates.length;
  const preFilterEvidence = result.evidence.length;
  if (normalized.scope && hasScope(normalized.scope)) {
    result = filterByScope(result, storage, normalized.scope);
  }
  result = applyBudget(result, normalized.budget);
  pushTraceStep(steps, {
    step: "output_finalize",
    action: "scope_filter_budget",
    durationMs: performance.now() - tPost,
    outputCount: result.candidates.length,
    inputCount: preFilterCandidates + preFilterEvidence,
  });

  const status = getKnowledgeStatus(storage);
  const tagsSupported = typeof storage.getDocumentsByTagSet === "function";
  const meta: RetrievalMeta = {
    strategy: result.strategy,
    entryLayer: normalized.entryLayer,
    degraded: status.degraded,
    scopeApplied:
      normalized.scope != null &&
      hasScope(normalized.scope) &&
      scopeActuallyApplied(normalized.scope, tagsSupported),
  };
  result = { ...result, meta };

  const trace: RetrievalTrace = {
    steps,
    fallbackUsed: traceState.fallbackUsed,
    totalDurationMs: performance.now() - totalStart,
  };
  return { result, trace };
}

/** 执行检索并返回 plan + trace + 完整结果（result 内含 plan/trace） */
export async function explain(
  input: SearchInput,
  storage: KnowledgeStorage,
  plannedBy: RetrievalPlan["meta"]["plannedBy"] = "default_planner",
): Promise<ExplainResult> {
  const applied = applyPlanHints(input);
  const plan = buildRetrievalPlanFromApplied(applied, plannedBy);
  const { result, trace } = await searchWithTrace(plan, storage, {
    effectiveQuery: applied.effectiveQuery,
    planHints: applied.mergedInput.planHints,
  });
  const full: RetrievalResult = { ...result, plan, trace };
  return { plan, trace, result: full };
}

/**
 * 知识库检索：支持结构化 SearchInput 或旧签名 (query, storage, options)。
 * 使用 SearchInput 时会应用 scope 过滤、budget 截断并填充 meta。
 */
export async function search(
  queryOrInput: string | SearchInput,
  storage: KnowledgeStorage,
  options?: SearchOptions,
): Promise<RetrievalResult> {
  const isSearchInput = (
    x: string | SearchInput,
  ): x is SearchInput =>
    typeof x === "object" && x !== null && "query" in x;

  if (isSearchInput(queryOrInput)) {
    const input = queryOrInput;
    const applied = applyPlanHints(input);
    const plan = buildRetrievalPlanFromApplied(applied, "default_planner");
    const normalized = normalizeSearchInput(
      applied.mergedInput,
      applied.effectiveQuery,
    );
    const allowedDocumentIds = resolveScopedDocumentIds(storage, normalized.scope);
    let result = await searchInternal(normalized.query, storage, {
      topK: normalized.topK,
      strategy: normalized.strategy,
      entryLayer: normalized.entryLayer,
      allowedDocumentIds: allowedDocumentIds,
      planHints: applied.mergedInput.planHints,
    });
    if (normalized.scope && hasScope(normalized.scope)) {
      result = filterByScope(result, storage, normalized.scope);
    }
    result = applyBudget(result, normalized.budget);
    const status = getKnowledgeStatus(storage);
    const tagsSupported = typeof storage.getDocumentsByTagSet === "function";
    const meta: RetrievalMeta = {
      strategy: result.strategy,
      entryLayer: normalized.entryLayer,
      degraded: status.degraded,
      scopeApplied:
        normalized.scope != null &&
        hasScope(normalized.scope) &&
        scopeActuallyApplied(normalized.scope, tagsSupported),
    };
    return { ...result, meta, plan };
  }

  return searchInternal(queryOrInput, storage, options);
}
