import type {
  EntryLayer,
  ExecutionMode,
  PlanHints,
  QuestionType,
  RetrievalResult,
  RetrievalStrategy,
  SearchInput,
} from "@knowledge/core";

/** 与 Core `PlanHints` 一致，可直接作为 `SearchInput.planHints` 传入 */
export type SkillPlanHints = PlanHints;

export interface SkillProfile {
  name: string;
  description: string;
  /** 可选的领域触发词，由具体知识域注入，而不是写死在 runtime 中 */
  triggerTerms?: string[];
  defaultScope?: SearchInput["scope"];
  defaultExecution?: SearchInput["execution"];
  defaultBudget?: SearchInput["budget"];
}

type SkillScene = "explore" | "structure" | "read" | "lookup";

const POSITIVE_KNOWLEDGE_SHAPE =
  /设计|方案|架构|文档|说明|模块|职责|边界|负责|命令|参数|用法|示例|接口|配置|规则|guide|readme|docs?|documentation|design|architecture|module|package|command|option|usage|example|api|config/i;
const POSITIVE_TOOL_HINTS =
  /CLI|cli|MCP|mcp|knowledge_|knowledge-|skill|Skill|command|flag|option|subcommand/i;
const POSITIVE_QA =
  /怎么|如何|什么|哪些|哪里|为何|为什么|对比|总结|解释|查阅|查找|找.*文档|从.*文档|how|what|where|which|why|explain|compare|summar/i;
const NEGATIVE_CODE_ONLY =
  /^(fix|debug|lint)\b|只改|只修改|重写这个函数|改一下代码|纯报错|stack trace|TypeError|SyntaxError|^[\s{}();=]+$/i;
const NEGATIVE_CODE_ONLY_CN = /^(修复|调试)\b|帮我改代码|直接改文件|别检索/;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function countTermHits(query: string, terms?: string[]): number {
  if (!terms || terms.length === 0) return 0;

  let hits = 0;
  for (const term of terms) {
    const normalized = term.trim();
    if (normalized.length === 0) continue;
    const matcher = new RegExp(escapeRegex(normalized), "i");
    if (matcher.test(query)) hits += 1;
  }
  return hits;
}

/** 与 SKILL.md「触发场景」对齐的轻量识别：知识问答/文档检索倾向为 true */
export function match(query: string, profile?: Pick<SkillProfile, "triggerTerms">): boolean {
  const q = query.trim();
  if (q.length < 2) return false;
  if (NEGATIVE_CODE_ONLY.test(q) || NEGATIVE_CODE_ONLY_CN.test(q)) return false;

  let score = 0;
  if (POSITIVE_KNOWLEDGE_SHAPE.test(q)) score += 2;
  if (POSITIVE_TOOL_HINTS.test(q)) score += 2;
  if (POSITIVE_QA.test(q)) score += 1;
  score += Math.min(countTermHits(q, profile?.triggerTerms), 2);

  if (score >= 2) return true;
  if (score >= 1 && q.length >= 8) return true;
  return false;
}

/** 去掉常见客套，便于 FTS（对应 SKILL.md「query rewrite」的最小实现） */
export function rewriteQueryText(raw: string): string {
  return raw
    .trim()
    .replace(/^(请问|请|麻烦|能否|帮忙|想问一下|想问下)+/u, "")
    .replace(/(一下|可以吗|吗|呢)+$/u, "")
    .replace(/\s+/g, " ")
    .trim();
}

function sceneToQuestionType(scene: SkillScene): QuestionType {
  switch (scene) {
    case "explore":
      return "open";
    case "structure":
      return "definition";
    case "lookup":
      return "fact";
    case "read":
    default:
      return "howto";
  }
}

/** 从改写后的 query 抽取短语级别名，供 Core 评分加权（不进入 FTS 主查询） */
export function extractQueryAliases(raw: string): string[] {
  const q = raw.trim();
  if (!q.length) return [];

  const parts = q.split(/[\s,.;:!?，。；：、/\\[\]()（）【】]+/u).filter(Boolean);
  const seen = new Set<string>();
  const out: string[] = [];

  for (const p of parts) {
    const t = p.trim();
    if (t.length < 2) continue;
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length >= 12) break;
  }
  return out;
}

function triggerTermsHittingQuery(
  query: string,
  terms?: string[],
): string[] {
  if (!terms?.length) return [];
  const hits: string[] = [];
  for (const term of terms) {
    const normalized = term.trim();
    if (normalized.length === 0) continue;
    if (new RegExp(escapeRegex(normalized), "i").test(query)) {
      hits.push(normalized);
    }
  }
  return hits;
}

function classifyScene(q: string): SkillScene {
  if (/继续|深入|展开|更多|还有哪些|再查|进一步|多给|补充|二轮/i.test(q)) {
    return "explore";
  }
  if (
    /负责什么|哪个模块|模块.*职责|在哪|文档在哪|入口|结构|分布|主题地图|包边界/i.test(
      q,
    )
  ) {
    return "structure";
  }
  if (
    /参数|叫什么|名称是|值是|默认值|规则.*哪|哪一条|精确|片段|原文/i.test(q)
  ) {
    return "lookup";
  }
  return "read";
}

function sceneToExecution(scene: SkillScene): {
  mode: ExecutionMode;
  strategy: RetrievalStrategy;
  entryLayer: EntryLayer;
  budget?: SearchInput["budget"];
} {
  switch (scene) {
    case "explore":
      return {
        mode: "explore",
        strategy: "structure_first",
        entryLayer: "L1",
        budget: { maxCandidates: 12, maxEvidenceChunks: 18 },
      };
    case "structure":
      return {
        mode: "map",
        strategy: "structure_first",
        entryLayer: "L0",
        budget: { maxCandidates: 8, maxEvidenceChunks: 10 },
      };
    case "lookup":
      return {
        mode: "lookup",
        strategy: "evidence_first",
        entryLayer: "L3",
        budget: { maxCandidates: 8, maxEvidenceChunks: 14 },
      };
    case "read":
    default:
      return {
        mode: "read",
        strategy: "structure_first",
        entryLayer: "L1",
        budget: { maxCandidates: 8, maxEvidenceChunks: 12 },
      };
  }
}

function mergeScope(
  base?: SearchInput["scope"],
  overlay?: SearchInput["scope"],
): SearchInput["scope"] | undefined {
  if (!base && !overlay) return undefined;
  return { ...base, ...overlay };
}

function mergeExecution(
  base?: SearchInput["execution"],
  overlay?: SearchInput["execution"],
): SearchInput["execution"] | undefined {
  if (!base && !overlay) return undefined;
  return { ...base, ...overlay };
}

function mergeBudget(
  base?: SearchInput["budget"],
  overlay?: SearchInput["budget"],
): SearchInput["budget"] | undefined {
  if (!base && !overlay) return undefined;
  return { ...base, ...overlay };
}

/**
 * 根据问题类型生成首轮 mode / strategy / entryLayer / budget，并与 Profile 默认值合并。
 * 规则对齐 SKILL.md「按场景选择首轮模式」「常用检索策略」。
 */
export function planHints(query: string, profile: SkillProfile): SkillPlanHints {
  const rewritten = rewriteQueryText(query);
  const scene = classifyScene(rewritten);
  const exec = sceneToExecution(scene);
  const queryAliases = extractQueryAliases(rewritten);
  const shouldInclude = triggerTermsHittingQuery(rewritten, profile.triggerTerms);

  const hints: SkillPlanHints = {
    rewrittenQuery: rewritten,
    queryAliases: queryAliases.length > 0 ? queryAliases : undefined,
    intent: { questionType: sceneToQuestionType(scene) },
    scope: mergeScope(profile.defaultScope, undefined),
    execution: mergeExecution(profile.defaultExecution, {
      mode: exec.mode,
      strategy: exec.strategy,
      entryLayer: exec.entryLayer,
    }),
    budget: mergeBudget(profile.defaultBudget, exec.budget),
    meta: {
      plannedBy: "skill",
      skillName: profile.name,
    },
  };

  if (shouldInclude.length > 0) {
    hints.filters = { shouldInclude };
  }

  return hints;
}

export interface SkillPostProcessResult {
  summary: string;
  shouldContinue: boolean;
  nextHints?: SkillPlanHints;
}

/**
 * 根据首轮检索结果判断是否二轮探索，并给出下一轮参数建议（对齐 SKILL.md「多轮探索规则」）。
 */
export function postProcess(
  result: RetrievalResult,
  hints: SkillPlanHints,
): SkillPostProcessResult {
  const nCand = result.candidates.length;
  const nEv = result.evidence.length;
  const degraded = result.meta?.degraded === true;
  const mode = hints.execution?.mode ?? result.plan?.intent.mode;

  const parts: string[] = [];
  parts.push(`候选 ${nCand} 条，证据片段 ${nEv} 条。`);
  if (degraded) parts.push("结果可能退化（degraded），建议核对索引状态或收窄查询。");

  if (nCand === 0 && nEv === 0) {
    return {
      summary: parts.join(""),
      shouldContinue: true,
      nextHints: {
        ...hints,
        execution: {
          ...hints.execution,
          mode: "explore",
          strategy: "structure_first",
          entryLayer: "L1",
        },
        budget: mergeBudget(hints.budget, {
          maxCandidates: Math.max(hints.budget?.maxCandidates ?? 8, 12),
          maxEvidenceChunks: Math.max(hints.budget?.maxEvidenceChunks ?? 12, 18),
        }),
        domain: {
          decision: "uncertain",
          reason: "首轮无候选与证据，扩大探索并核对索引与 scope",
        },
      },
    };
  }

  if (degraded) {
    return {
      summary: parts.join(""),
      shouldContinue: true,
      nextHints: {
        ...hints,
        rewrittenQuery: hints.rewrittenQuery,
        domain: {
          decision: "in_domain",
          reason: "结果标记 degraded，以内域重试并核对索引状态",
        },
        budget: {
          maxCandidates: hints.budget?.maxCandidates,
          maxEvidenceChunks: hints.budget?.maxEvidenceChunks,
        },
      },
    };
  }

  const structureHeavy =
    (mode === "map" || mode === "read") &&
    nCand > 0 &&
    nEv < 2 &&
    /负责|参数|规则|值|什么叫|哪条/i.test(result.query);

  if (structureHeavy) {
    return {
      summary: parts.join(""),
      shouldContinue: true,
      nextHints: {
        ...hints,
        execution: {
          ...hints.execution,
          mode: "lookup",
          strategy: "evidence_first",
          entryLayer: "L3",
        },
        intent: { ...hints.intent, questionType: "fact" },
        budget: mergeBudget(hints.budget, {
          maxEvidenceChunks: Math.max(hints.budget?.maxEvidenceChunks ?? 12, 14),
        }),
        filters: (() => {
          const extra = extractQueryAliases(
            hints.rewrittenQuery ?? result.query,
          ).slice(0, 4);
          const mergedShould = [
            ...new Set([...(hints.filters?.shouldInclude ?? []), ...extra]),
          ];
          return mergedShould.length > 0
            ? { ...hints.filters, shouldInclude: mergedShould }
            : hints.filters;
        })(),
      },
    };
  }

  if (
    nEv >= 3 ||
    (nEv >= 1 && nCand >= 1 && (mode === "lookup" || mode === "explore"))
  ) {
    return { summary: parts.join(""), shouldContinue: false };
  }

  if (mode === "explore" && nEv < 2 && nCand > 0) {
    return {
      summary: parts.join(""),
      shouldContinue: true,
      nextHints: {
        ...hints,
        execution: {
          ...hints.execution,
          mode: "read",
          strategy: "structure_first",
          entryLayer: "L1",
        },
        intent: { ...hints.intent, questionType: "howto" },
      },
    };
  }

  if (nEv >= 2) {
    return { summary: parts.join(""), shouldContinue: false };
  }

  return {
    summary: parts.join(""),
    shouldContinue: nCand > 0 && nEv === 0,
    nextHints:
      nCand > 0 && nEv === 0
        ? {
            ...hints,
            execution: {
              ...hints.execution,
              mode: "lookup",
              strategy: "evidence_first",
              entryLayer: "L3",
            },
            intent: { ...hints.intent, questionType: "fact" },
            domain: {
              decision: "in_domain",
              reason: "有结构候选但缺证据，下沉 lookup 拉取片段",
            },
          }
        : undefined,
  };
}

/** 与仓库 SKILL.md 描述一致的默认配置，便于 Agent 侧直接引用 */
export const defaultKnowledgeSkillProfile: SkillProfile = {
  name: "knowledge-qa-orchestration",
  description:
    "知识问答与文档检索编排：query 包装、首轮检索参数默认值、结果组织与二轮探索建议。",
  defaultBudget: { maxCandidates: 8, maxEvidenceChunks: 12 },
};
