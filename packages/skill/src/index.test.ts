import { describe, expect, it } from "vitest";
import type { PlanHints, RetrievalResult } from "@knowledge/core";
import {
  defaultKnowledgeSkillProfile,
  extractQueryAliases,
  match,
  planHints,
  postProcess,
  rewriteQueryText,
} from "./index.js";

function emptyResult(query: string): RetrievalResult {
  return {
    query,
    strategy: "structure_first",
    candidates: [],
    evidence: [],
    meta: {
      strategy: "structure_first",
      entryLayer: "L1",
      degraded: false,
      scopeApplied: false,
    },
  };
}

describe("match", () => {
  it("识别设计/文档类知识问答", () => {
    expect(match("Agentic 系统方案是怎么设计的？")).toBe(true);
    expect(match("packages/core 模块负责什么？")).toBe(true);
    expect(match("kb search 命令有哪些参数")).toBe(true);
  });

  it("默认不依赖仓库专有术语", () => {
    expect(match("Agentic 蓝图")).toBe(false);
  });

  it("允许通过 profile 注入领域触发词", () => {
    expect(
      match("Agentic 蓝图", {
        triggerTerms: ["Agentic", "蓝图"],
      }),
    ).toBe(true);
  });

  it("对明显代码修改/调试倾向返回 false", () => {
    expect(match("fix TypeError in parser")).toBe(false);
    expect(match("只改这个函数，别检索")).toBe(false);
  });

  it("过短输入为 false", () => {
    expect(match("a")).toBe(false);
    expect(match("  ")).toBe(false);
  });
});

describe("rewriteQueryText", () => {
  it("去掉常见客套前缀/后缀", () => {
    expect(rewriteQueryText("请问 CLI 怎么用")).toBe("CLI 怎么用");
    expect(rewriteQueryText("帮忙查一下架构设计可以吗")).toBe("查一下架构设计");
  });
});

describe("extractQueryAliases", () => {
  it("按分隔符拆分并去重", () => {
    expect(extractQueryAliases("CLI 怎么用")).toEqual(["CLI", "怎么用"]);
    expect(extractQueryAliases("a")).toEqual([]);
  });
});

describe("planHints", () => {
  const profile = defaultKnowledgeSkillProfile;

  it("结构定位型 -> map + structure_first + L0", () => {
    const h = planHints("这个模块负责什么？", profile);
    expect(h.execution?.mode).toBe("map");
    expect(h.execution?.strategy).toBe("structure_first");
    expect(h.execution?.entryLayer).toBe("L0");
    expect(h.intent?.questionType).toBe("definition");
  });

  it("说明阅读型 -> read + L1", () => {
    const h = planHints("这个方案怎么设计的？", profile);
    expect(h.execution?.mode).toBe("read");
    expect(h.execution?.entryLayer).toBe("L1");
    expect(h.intent?.questionType).toBe("howto");
  });

  it("事实定位型 -> lookup + evidence_first + L3", () => {
    const h = planHints("这个参数默认值叫什么？", profile);
    expect(h.execution?.mode).toBe("lookup");
    expect(h.execution?.strategy).toBe("evidence_first");
    expect(h.execution?.entryLayer).toBe("L3");
    expect(h.intent?.questionType).toBe("fact");
  });

  it("探索展开型 -> explore + 更大 budget", () => {
    const h = planHints("再深入讲讲还有哪些相关内容", profile);
    expect(h.execution?.mode).toBe("explore");
    expect(h.budget?.maxCandidates).toBe(12);
    expect(h.budget?.maxEvidenceChunks).toBe(18);
    expect(h.intent?.questionType).toBe("open");
  });

  it("合并 profile 默认 scope，scene 覆盖 execution", () => {
    const h = planHints("怎么用？", {
      ...profile,
      triggerTerms: ["Agentic"],
      defaultScope: { paths: ["docs/"] },
      defaultExecution: { strategy: "evidence_first" },
    });
    expect(h.scope?.paths).toEqual(["docs/"]);
    expect(h.execution?.mode).toBe("read");
    expect(h.execution?.strategy).toBe("structure_first");
  });

  it("产出 queryAliases 与 meta.plannedBy", () => {
    const h = planHints("请问 CLI 怎么用", profile);
    expect(h.queryAliases?.length).toBeGreaterThan(0);
    expect(h.meta?.plannedBy).toBe("skill");
    expect(h.meta?.skillName).toBe(profile.name);
  });

  it("命中 profile.triggerTerms 时生成 filters.shouldInclude", () => {
    const h = planHints("Agentic 蓝图怎么用", {
      ...profile,
      triggerTerms: ["Agentic", "蓝图"],
    });
    expect(h.filters?.shouldInclude).toContain("Agentic");
    expect(h.filters?.shouldInclude).toContain("蓝图");
  });

  it("SkillPlanHints 可赋值给 Core PlanHints", () => {
    const h = planHints("模块职责", profile);
    const asCore: PlanHints = h;
    expect(asCore.rewrittenQuery).toBeDefined();
  });
});

describe("postProcess", () => {
  it("无候选无证据时建议二轮 explore", () => {
    const hints = planHints("x", defaultKnowledgeSkillProfile);
    const r = postProcess(emptyResult("x"), hints);
    expect(r.shouldContinue).toBe(true);
    expect(r.nextHints?.execution?.mode).toBe("explore");
    expect(r.nextHints?.domain?.decision).toBe("uncertain");
    expect(r.nextHints?.meta?.plannedBy).toBe("skill");
  });

  it("degraded 时建议继续并保留 query", () => {
    const hints = planHints("q", defaultKnowledgeSkillProfile);
    const res: RetrievalResult = {
      ...emptyResult("q"),
      candidates: [{ id: "1", document: "d", path: "p", title: "t", section: null, content: "c", score: 1 }],
      meta: { strategy: "structure_first", entryLayer: "L1", degraded: true, scopeApplied: false },
    };
    const r = postProcess(res, hints);
    expect(r.shouldContinue).toBe(true);
    expect(r.nextHints?.rewrittenQuery).toBe(hints.rewrittenQuery);
    expect(r.nextHints?.domain?.decision).toBe("in_domain");
  });

  it("证据充足时停止", () => {
    const hints = planHints("参数规则", defaultKnowledgeSkillProfile);
    const res: RetrievalResult = {
      ...emptyResult("参数规则"),
      strategy: "evidence_first",
      candidates: [
        { id: "1", document: "d", path: "p", title: "t", section: null, content: "c", score: 1 },
      ],
      evidence: [
        {
          documentId: "d1",
          document: "d",
          path: "p",
          sectionId: null,
          section: null,
          content: "e1",
          startLine: 1,
          endLine: 2,
        },
        {
          documentId: "d1",
          document: "d",
          path: "p",
          sectionId: null,
          section: null,
          content: "e2",
          startLine: 3,
          endLine: 4,
        },
        {
          documentId: "d1",
          document: "d",
          path: "p",
          sectionId: null,
          section: null,
          content: "e3",
          startLine: 5,
          endLine: 6,
        },
      ],
      meta: { strategy: "evidence_first", entryLayer: "L3", degraded: false, scopeApplied: false },
    };
    const r = postProcess(res, { ...hints, execution: { ...hints.execution, mode: "lookup" } });
    expect(r.shouldContinue).toBe(false);
    expect(r.summary).toContain("候选");
  });

  it("结构轮有候选但缺证据且问题偏事实时建议 lookup 二轮", () => {
    const hints = planHints("模块职责", defaultKnowledgeSkillProfile);
    const res: RetrievalResult = {
      ...emptyResult("参数规则是什么"),
      candidates: [
        { id: "1", document: "d", path: "p", title: "t", section: null, content: "c", score: 1 },
      ],
      evidence: [],
      meta: { strategy: "structure_first", entryLayer: "L1", degraded: false, scopeApplied: false },
    };
    const r = postProcess(res, { ...hints, execution: { ...hints.execution, mode: "read" } });
    expect(r.shouldContinue).toBe(true);
    expect(r.nextHints?.execution?.mode).toBe("lookup");
    expect(r.nextHints?.intent?.questionType).toBe("fact");
  });

  it("nextHints 继承首轮扩展字段", () => {
    const hints = planHints("Agentic 设计", {
      ...defaultKnowledgeSkillProfile,
      triggerTerms: ["Agentic"],
    });
    const r = postProcess(emptyResult("x"), hints);
    expect(r.nextHints?.queryAliases).toEqual(hints.queryAliases);
    expect(r.nextHints?.filters?.shouldInclude).toContain("Agentic");
  });
});
