# Skill 能力接入设计

> 本文档用于收敛当前方案中 `Skill` 的确定接入方式。重点回答：`Skill` 在系统中的定位是什么、负责什么、如何与 `MCP` / `Retrieval Runtime` 协作，以及当前阶段应落地到什么程度。

---

## 1. 设计目标

`Skill` 的定位已经明确：

- `Skill` 是上层编排与增强层
- `Skill` 不进入核心检索主链
- `Skill` 不替代 `Core`、`MCP` 或 `Retrieval Runtime`

`Skill` 的核心目标不是直接承载知识系统本体，而是把“用户问题”更稳定地转换成“适合执行和组织的知识检索流程”。

因此，`Skill` 的价值主要体现在：

- 识别问题属于什么问题域
- 把问题映射成合适的检索计划
- 组织多轮检索与渐进式展开
- 输出更适合 Agent 消费的结果

---

## 2. 核心边界

### 2.1 Skill 负责什么

- 交互编排
- 触发规则
- 查询增强
- 结果包装
- 多轮探索组织
- 问题域识别
- 生成 `plan hints`
- 控制先看 `map / summary / evidence`
- 控制是否继续二轮探索

### 2.2 Skill 不负责什么

- 主构建链
- 主检索链
- 状态管理
- 索引持久化
- 复杂增量同步
- 底层 FTS / SQL / 向量调用细节
- parser / compiler / storage 实现

### 2.3 推荐分层关系

```text
User / Agent
  -> Skill
  -> MCP
  -> Retrieval Runtime
  -> Storage / Index
```

其中：

- `Skill` 负责决定“怎么查”
- `MCP` 负责暴露标准能力入口
- `Retrieval Runtime` 负责真正执行查找
- `Storage / Index` 只负责数据访问

---

## 3. Skill 的设计原则

### 3.1 面向问题域，而不是面向底层索引

`Skill` 最适合围绕“问题域”来设计，而不是围绕存储结构来设计。

例如：

- 设计文档 Skill
- CLI 说明 Skill
- 模块职责 Skill
- 构建诊断 Skill
- 日志解释 Skill

### 3.2 负责生成计划，不直接执行底层逻辑

`Skill` 的标准工作方式应是：

1. 判断当前问题是否命中某类场景
2. 根据场景生成查询策略或 `plan hints`
3. 调用 `MCP` 的标准工具执行
4. 对返回结果做重组、裁剪与呈现

### 3.3 作为渐进式检索的组织器

`Skill` 的价值不在于替代检索引擎，而在于组织渐进式披露过程，例如：

- 先决定查哪些知识域
- 决定优先查看 `map / summary / evidence` 哪一层
- 必要时自动重写 query
- 判断是否继续多轮探索
- 将多轮结果整理成适合 Agent 消费的输出

更准确地说：

```text
Skill = retrieval orchestration policy
```

而不是：

```text
Skill = retrieval engine
```

---

## 4. Skill 的能力模型

建议把 `Skill` 设计成两层对象：

- `SkillProfile`
- `SkillRuntime`

### 4.1 SkillProfile

`SkillProfile` 用于定义“这个 Skill 是谁、擅长什么、默认如何查”。

建议结构：

```ts
type SkillProfile = {
  id: string
  name: string
  intent: string
  description: string

  trigger: {
    keywords?: string[]
    paths?: string[]
    documentTags?: string[]
    questionTypes?: string[]
  }

  defaultScope?: {
    paths?: string[]
    docTypes?: string[]
    tags?: string[]
    sources?: string[]
  }

  retrievalPolicy: {
    preferredMode: "map" | "lookup" | "read" | "explore" | "hybrid"
    preferredStrategy: "structure_first" | "evidence_first" | "hybrid"
    entryLayer: "L0" | "L1" | "L3"
    allowExpand: boolean
    allowFallback: boolean
  }

  queryEnhancement?: {
    glossary?: Array<{ alias: string; canonical: string }>
    rewriteRules?: string[]
    mustInclude?: string[]
    exclude?: string[]
  }

  resultPolicy?: {
    resultStyle: "compact" | "balanced" | "detailed"
    maxCandidates?: number
    maxEvidenceChunks?: number
    preferSummaryFirst?: boolean
  }
}
```

`SkillProfile` 的价值在于：定义“怎么用知识”，而不是“知识怎么存”。

### 4.2 SkillRuntime

`SkillRuntime` 用于定义一次真实查询时的运行逻辑。

核心职责：

1. 接收用户问题
2. 匹配 `SkillProfile`
3. 生成 `plan hints`
4. 调用 `MCP` 检索
5. 判断是否继续展开
6. 组织结果输出

---

## 5. Skill 的标准接入流程

推荐主链如下：

```text
用户问题
  -> Skill Router 识别问题域
  -> 命中 Skill Profile
  -> Query Rewrite / Scope Narrowing
  -> 生成 plan hints
  -> Planner 生成最终 RetrievalPlan
  -> MCP 调用 retrieval/search/explain
  -> Skill 组织结果
  -> 输出给 Agent
```

对应成明确步骤：

1. `Skill` 先判断这是不是自己该处理的问题
2. 若命中，则补充默认范围、默认策略、默认预算
3. 需要时做 query rewrite、术语归一化和关键词补强
4. 把这些信息转成 `plan hints`
5. 由 Planner 生成最终 `RetrievalPlan`
6. 由 `Retrieval Runtime` 执行检索
7. `Skill` 根据 `candidates / evidence / trace` 判断是否继续展开
8. 最终输出结构化结果给 Agent

---

## 6. Skill 与 RetrievalPlan 的接缝

推荐采用：

- `Skill` 产出 `plan hints`
- 核心层产出最终 `RetrievalPlan`

而不是让 `Skill` 直接完全接管 plan。

### 6.1 SkillPlanHints

建议结构：

```ts
type SkillPlanHints = {
  skillId: string
  rewrittenQuery?: string

  scope?: {
    paths?: string[]
    docTypes?: string[]
    tags?: string[]
    sources?: string[]
  }

  execution?: {
    preferredMode?: "map" | "lookup" | "read" | "explore" | "hybrid"
    preferredStrategy?: "structure_first" | "evidence_first" | "hybrid"
    entryLayer?: "L0" | "L1" | "L3"
    allowExpand?: boolean
  }

  filters?: {
    mustInclude?: string[]
    exclude?: string[]
  }

  budget?: {
    maxCandidates?: number
    maxEvidenceChunks?: number
    maxDurationMs?: number
  }
}
```

其中 `scope` 的推荐语义应明确为“对已索引文档元数据的范围约束”，而不是“实时按文件系统路径查找”。

更具体地说：

- `scope.paths`
  - 用于按文档来源路径范围过滤已索引文档
  - 优先使用工作区相对路径前缀，例如 `docs/`、`packages/core/`
  - 同时兼容绝对路径前缀
- `scope.tags`
  - 用于按路径派生标签过滤，更适合比目录更抽象的问题域
- `scope.docTypes`
  - 用于按文档类型过滤，例如 `markdown`、`text`、`pdf`

推荐默认策略：

- Skill 默认优先生成相对路径范围，便于跨环境复用与调试
- 当知识域不能稳定映射到目录时，优先考虑 `scope.tags`

### 6.2 核心层处理职责

核心层负责：

- 校验 hints
- 与默认 planner 规则合并
- 生成最终 `RetrievalPlan`
- 执行检索
- 返回 `result + explain + trace`

推荐边界如下：

```text
Skill -> Plan Hints
Planner -> Final RetrievalPlan
Retrieval Engine -> Execute Plan
Storage -> Data Access
```

应坚持的约束：

- `Skill` 不直接操作底层索引
- `Skill` 不直接指定底层 SQL / FTS 细节
- Retrieval Engine 不理解具体某个 Skill 的业务语义
- Storage 只负责数据访问，不负责计划解释

---

## 7. Skill 的四类核心能力

### 7.1 问题域路由能力

作用：

- 判断问题属于哪个 Skill
- 决定默认知识域

能力包括：

- 关键词匹配
- 路径 / 标签匹配
- 问题类型识别
- 多 Skill 冲突时排序

### 7.2 查询增强能力

作用：

- 把自然问题转成更适合检索的形式

能力包括：

- query rewrite
- 术语归一化
- 同义词补全
- must include / exclude 注入
- 默认范围收窄

### 7.3 检索编排能力

作用：

- 决定检索先后和展开深度

能力包括：

- 先 `L0` 还是先 `L1`
- 是否先 summary 再 evidence
- 是否允许二轮探索
- 是否调用 `explain`
- 是否扩大或缩小预算

### 7.4 结果组织能力

作用：

- 把底层结构化结果组织成上层更好消费的输出

能力包括：

- 候选去重
- 证据筛选
- summary-first 输出
- evidence-first 输出
- 按问题域格式化结果

---

## 8. Skill 与构建阶段的关系

`Skill` 不应主导构建主链，但可以提供轻量 `BuildHints`。

推荐关系：

```text
Skill -> BuildHints
BuildHints -> Knowledge Build
Knowledge Build -> richer L0 / L1 / metadata
Skill -> PlanHints
PlanHints -> RetrievalPlan
RetrievalPlan -> Search / Explain / Trace
```

推荐原则：

- 构建前只做轻准备
- 构建中做一次主增强
- 构建后只做可选优化

`Skill` 在构建阶段更适合提供：

- 哪些路径更重要
- 哪些文档类型更重要
- 哪些标题模式更重要
- 哪些术语需要归一化
- 哪些 section 更适合作为入口

应坚持的约束：

- `Skill` 不直接控制 parser / compiler 的核心实现
- `Skill` 不为自己维护独立主索引
- 构建产物仍以 `document / section / evidence` 为核心对象
- 模型增强是可选增强层，不是无模型不可运行的硬依赖

---

## 9. 对外接口建议

如果后续需要实现统一接入，建议把 `Skill` 接口保持在很薄的一层：

```ts
match(input: UserQueryContext): SkillMatchResult
buildHints?(): BuildHints
planHints(input: UserQueryContext): SkillPlanHints
postProcess(result: RetrievalResult): SkillOutput
```

推荐语义：

- `match()`：判断是否命中
- `buildHints()`：可选，给构建阶段补充提示
- `planHints()`：核心，给检索阶段提供规划提示
- `postProcess()`：核心，负责结果组织

---

## 10. 当前阶段落地建议

### 10.1 MVP 范围

当前阶段建议只落地：

- `SkillProfile`
- `match()`
- `planHints()`
- `postProcess()`

第一版只支持：

- 默认 scope
- 默认 mode / strategy / entryLayer
- query rewrite
- 结果组织

### 10.2 暂不建议提前实现

- 多 Skill 协同规划
- Skill 自治式多轮 Agent
- Skill 独立索引
- 复杂动态路由器
- Skill-aware build system

### 10.3 推荐首批 Skill

结合当前文档体系，建议首批围绕问题域落地：

- `设计文档 Skill`
- `CLI 说明 Skill`
- `模块职责 Skill`
- `构建诊断 Skill`
- `日志解释 Skill`

---

## 11. 一句话结论

`Skill` 的确定接入方式应定义为：

**以 `SkillProfile` 为配置核心，以 `plan hints` 为检索接缝，以 `postProcess` 为结果出口的上层编排与增强层。**

它不进入核心检索主链，但负责把“问题类型”稳定映射成“可执行的检索计划”，并把结果组织成更适合 Agent 消费的知识输出。
