---
name: knowledge-qa-orchestration
description: 为本仓库中的知识问答与文档检索任务提供调用策略。适用于用户询问设计文档、CLI 用法、模块职责、知识库内容、检索结果解释等场景；触发后应调用 `knowledge-retrieval` MCP，并按查询包装、检索编排、结果组织、多轮探索规则执行。
---

# 知识问答编排 Skill

## 作用

当用户提出知识问答、文档查询、设计说明、命令说明、模块职责、方案解释等问题时，启用本 Skill。

本 Skill 只负责知识检索流程编排：

- 判断是否属于知识问答场景
- 选择 `knowledge-retrieval` MCP 的合适方法
- 重写查询参数
- 先确认是否要查看 `knowledge_status`
- 决定首轮使用哪种 `mode / strategy / entryLayer`
- 判断是否继续二轮探索
- 组织候选与证据后再回答用户

不要把本 Skill 写成检索引擎实现说明。

## 触发场景

当用户请求满足下列任一情况时，优先启用本 Skill：

- 询问仓库中的设计、方案、架构、实现说明
- 询问 CLI 命令、参数、用法、示例
- 询问模块职责、包边界、某部分“负责什么”
- 要求从知识库、文档、说明文件中找答案
- 要求基于已有文档做总结、对比、解释
- 要求继续深挖某个知识点或进行二轮检索

若问题明显不是知识检索问题，例如纯代码修改、纯报错修复、简单文件编辑，则不要套用本 Skill 主流程。

## 使用的 MCP

知识问答统一通过 `knowledge-retrieval` MCP 与核心能力交互。

可用工具：

- `knowledge_search`
  - 主检索入口
- `knowledge_status`
  - 查看知识库状态
- `knowledge_build`
  - 构建或重建索引

## MCP 方法说明

### `knowledge_search`

默认用于所有知识问答检索。

主参数：

- `query`
  - 必填，最终检索语句
- `scope`
  - 收窄知识域：`paths`、`tags`、`docTypes`
- `execution`
  - 表达检索偏好：`mode`、`strategy`、`entryLayer`
- `budget`
  - 控制返回规模：`maxCandidates`、`maxEvidenceChunks`
- `plan_hints`（可选）
  - 语义层提示，由 Skill / Agent 生成，经 MCP 传入后由 **Core Planner** 与默认推导合并，形成最终 `RetrievalPlan`
  - 典型子字段：
    - `rewrittenQuery`：去掉客套后的检索用语，可替代进入 FTS 的主查询文本（原始 `query` 仍可保留在计划与 trace 中）
    - `queryAliases`：同义或实体短语列表，用于**评分与重排加权**，不替代主 FTS 查询
    - `intent.questionType`：`fact` | `definition` | `howto` | `comparison` | `open`，覆盖或补充问题类型
    - `domain.decision`：`in_domain` | `out_of_domain` | `uncertain`，外部分域判断；`in_domain` 可跳过内部硬编码域外规则，`out_of_domain` 在不允许 fallback 时倾向空结果
    - `execution` / `scope` / `budget`：与顶层同名参数语义一致；Planner 按规则与顶层字段合并（hints 对 scope 多为**补缺**，对 execution 多为**覆盖未显式设置的项**）
    - `filters.mustInclude` / `shouldInclude` / `exclude`：参与评分项加权，不是底层 FTS 分词表
    - `hints.preferredDocuments` / `preferredSections` / `resultStyle`：候选排序与返回形态偏好
    - `meta.plannedBy` / `meta.skillName`：可观测性，标明计划来源（Skill 侧建议 `plannedBy: "skill"`）
  - **不要**在 `plan_hints` 里塞入底层实现细节（如 FTS token 列表、term salience、rerank 权重向量）；这些由 Core 内部处理。

兼容参数：

- `topK`
- `strategy`
- `entryLayer`

除兼容场景外，优先使用结构化的 `scope / execution / budget`，并把 Skill 侧语义决策收敛到 `plan_hints`（与顶层字段重复时，以各包文档约定的合并规则为准）。

### `knowledge_status`

首轮默认先调用，用于确认：

- 索引是否存在、是否可用
- 最近一次构建来源是否匹配当前问题要查的语料
- 是否需要先构建或重建

只有在 `knowledge_status` 确认当前索引来源与状态合理后，才继续做有依据的 `scope` 收窄。

### `knowledge_build`

仅在以下场景使用：

- 用户明确要求构建或重建
- 当前尚无索引，且用户希望先建立知识库
- 需要把新目录、新文件纳入索引后再查询

参数：

- `source`
- `include`
- `exclude`

## 核心流程

知识问答默认按这条链路执行：

```text
用户 query
  -> 进入 Skill
  -> 判断是否命中某类知识问答场景
  -> 生成 plan_hints（改写 query、意图、域、filters 等）并与 scope / execution / budget 对齐
  -> 调用 knowledge-retrieval（knowledge_search 传入 query + plan_hints 等）
  -> Core：PlanHints -> Planner -> 最终 RetrievalPlan -> 执行检索
  -> 获取候选/证据/状态（含 plan / trace 时可解释）
  -> 判断是否继续二轮探索（调整 plan_hints）
  -> 组织结果并回答用户
```

要点：**Skill 产出的是「提示」而非最终计划**；合并、冲突消解与可执行计划由 Core Planner 完成。

执行顺序：

1. 判断当前问题是否命中知识问答场景。
2. 先调用 `knowledge_status`，确认当前索引来源、最近构建状态与是否适合直接检索。
3. 识别问题类型（并映射到 `plan_hints.intent.questionType` 等）。
4. 基于 `knowledge_status` 结果做 query rewrite、术语归一化、有依据的 `scope` 收窄与默认参数补充；将改写与实体短语写入 `plan_hints`（如 `rewrittenQuery`、`queryAliases`）。
5. 调用 `knowledge_search`（携带 `plan_hints` 与必要的顶层 `scope` / `execution` / `budget`）。
6. 按 `meta / candidates / evidence` 组织结果。
7. 判断是否需要二轮探索。
8. 输出适合用户消费的回答。

首轮状态判断时，重点读取：

- `lastBuildStatus`
- `buildRunId`
- `sourceSpecJson`
- `parseFailedCount`
- `skippedCount`
- `durationMs`

进入检索结果判断后，重点读取：

- `meta.entryLayer`
- `meta.scopeApplied`
- `meta.degraded`
- `meta.returnedCandidates`
- `meta.returnedEvidence`

## 策略编排规则

### 1. 先判断问题属于哪类知识场景

至少区分这几类：

- 结构定位型
  - 例如“这个模块负责什么”“设计文档在哪”
- 说明阅读型
  - 例如“这个方案怎么设计”“某个命令怎么用”
- 事实定位型
  - 例如“参数叫什么”“某条规则写在哪”
- 探索展开型
  - 例如“继续展开讲”“再深入一点”“还有哪些相关内容”

### 2. 按场景选择首轮模式

默认规则：

- 结构定位型
  - 先看 `map`
- 说明阅读型
  - 先用 `read`
- 事实定位型
  - 先用 `lookup`
- 探索展开型
  - 先用 `explore`，再按需切到 `read` 或 `lookup`

当问题指向非常明确时，不要先跑过宽的探索式检索。

### 3. 生成查询包装

在调用 `knowledge_search` 前，先把用户原始问题处理成更适合检索的参数。

优先处理：

- query rewrite
- 术语归一化
- 关键词补强
- scope narrowing
- budget 控制

必要时补充：

- 问题域默认路径
- 文档类型偏好
- 默认 `mode / strategy / entryLayer`
- 候选关键词补强（落入 `plan_hints.queryAliases` 或 `filters.shouldInclude`，而非杜撰 FTS 细节）
- 领域触发词命中时，可将命中词放入 `plan_hints.filters.shouldInclude` 以加强排序相关性

### 4. 把策略落到请求参数

默认按以下结构生成请求（示例，字段按实际需要取舍）：

```ts
{
  query,
  scope: {
    paths,
    tags,
    docTypes,
  },
  execution: {
    mode,
    strategy,
    entryLayer,
  },
  budget: {
    maxCandidates,
    maxEvidenceChunks,
  },
  plan_hints: {
    rewrittenQuery,
    queryAliases,
    intent: { questionType },
    domain: { decision, reason },
    filters: { mustInclude, shouldInclude, exclude },
    hints: { preferredDocuments, preferredSections, resultStyle },
    meta: { plannedBy: "skill", skillName },
  },
  verbose,
}
```

典型调用习惯：顶层 `query` 仍传用户可见或原始问句；若已做改写，将改写结果放入 `plan_hints.rewrittenQuery`，由 Planner 决定是否用于实际检索文本。

参数原则：

- `scope`
  - 用于声明检索范围约束，作用对象是已构建索引中的文档元数据，不是实时文件系统扫描
  - `scope.paths` 用于按文档来源路径范围过滤已索引文档
  - `scope.paths` 优先使用工作区相对路径前缀，如 `docs/`、`packages/core/`
  - 绝对路径前缀也可用，但默认不必优先生成
  - `scope.tags` 用于按路径派生标签过滤，适合比目录更抽象的知识域
  - `scope.docTypes` 用于按文档类型过滤，例如 `markdown`、`text`、`pdf`
- `mode`
  - 表达“怎么查”
- `strategy`
  - 表达“先偏结构还是先偏证据”
- `entryLayer`
  - 表达“首轮从哪层进入”
- `budget`
  - 控制结果规模，避免返回过长
- `plan_hints`
  - 承载 Skill 侧语义决策，与 Planner 输出共同构成可观测的「提示 → 计划」链路
- `verbose`
  - 只用于展示裁剪控制

## 常用检索策略

### `map`

- 找文档入口
- 找模块分布
- 找主题结构

- `strategy: structure_first`
- `entryLayer: L0` 或 `L1`
- 建议 `plan_hints.intent.questionType: "definition"`（模块边界、定义类）
- `filters`：可放用户提到的模块名、仓库特有域名词，作 `shouldInclude`

### `read`

- 阅读设计说明
- 阅读方案摘要
- 解释某个主题

- `strategy: structure_first`
- `entryLayer: L1`
- 建议 `plan_hints.intent.questionType: "howto"` 或 `"open"`（视是否在讲流程/设计叙述而定）
- `queryAliases`：补充方案名、组件名等同指代

### `lookup`

- 定位精确信息
- 查参数、规则、原文片段
- 回答事实型问题

- `strategy: evidence_first`
- `entryLayer: L3`
- 建议 `plan_hints.intent.questionType: "fact"`
- `filters.shouldInclude`：参数名、规则关键词、错误码等短词

### `explore`

- 问题较宽
- 首轮结果不够
- 需要相关项扩展

- 更大的 `budget`
- 允许二轮探索
- 建议 `plan_hints.intent.questionType: "open"`
- 二轮可收紧 `queryAliases` / `filters`，或把 `domain.decision` 从 `uncertain` 调整为 `in_domain` 以鼓励在内域继续检索

## 多轮探索规则

只有在首轮结果不足以回答用户时，才进入二轮探索。

适合继续的情况：

- 首轮只找到结构，没有足够证据
- 结果命中了相关主题，但没有回答到用户问题本身
- 存在多个候选，需要进一步收窄
- 用户明确要求“继续展开”“更详细”“再找更多证据”

不适合继续的情况：

- 已有明确证据可以直接回答
- 用户问题是精确定位型，且首轮已命中
- 继续扩展只会引入更多噪音

二轮探索时优先做这些动作之一：

- 结合 `knowledge_status` 重新判断是否应收窄 `scope`
- 重写 `query`，并同步更新 `plan_hints.rewrittenQuery` / `queryAliases`
- 从 `map` 切到 `read`
- 从 `read` 切到 `lookup`
- 增加或减少 `budget`
- 调整 `plan_hints.domain`（例如首轮无命中时用 `uncertain` 标明扩大探索；怀疑误杀域外规则时用 `in_domain` 并简短 `reason`）
- 调整 `plan_hints.filters`（放宽或更换 `shouldInclude`，慎用 `mustInclude` 以免过窄）

不要无条件连续发起多轮检索。

如果出现以下情况，先考虑查 `knowledge_status`，而不是盲目继续搜索：

- query 已明确，但连续无结果
- 返回结果数量异常少，且怀疑索引未准备好
- `meta.degraded` 显示当前结果可能退化

## 结果组织规则

从 `knowledge-retrieval` 返回后，先整理再回答。

至少做：

- 区分候选与证据
- 去除明显重复项
- 先回答用户真正问的点
- 用证据支撑结论
- 如果结果仍不充分，明确说明不确定性

回答时优先遵循：

- 结构型问题：先给路径/模块/主题地图，再给关键说明
- 说明型问题：先给摘要，再补关键证据
- 事实型问题：先给结论，再给证据片段
- 多轮型问题：明确说明这是在首轮基础上的进一步展开

## 停止条件

满足任一条件即可停止继续检索：

- 已有足够证据支持回答
- 用户问题已被直接覆盖
- 新一轮检索没有明显新增信息
- 继续探索只会扩大噪音
- 当前知识库状态不支持继续深入，且需要先让用户确认是否重建索引

## 禁止事项

- 不要跳过 `knowledge-retrieval`
- 不要把 `verbose` 当成检索策略参数
- 不要在没有依据时伪造知识库结论
- 不要把单次 `knowledge_search` 的原始返回直接抛给用户
- 不要在用户没要求时擅自执行 `knowledge_build`
- 不要在 `plan_hints` 中编造底层检索实现参数（FTS 分词、固定 rerank 权重等），保持语义层抽象

## 快速执行模板

当命中本 Skill 时，按下面心智顺序执行：

1. 这是不是知识问答问题？
2. 当前索引来自哪里，是否应该先查 `knowledge_status`？
3. 是否应先用 `map`、`read`、`lookup` 还是 `explore`？
4. 对应生成 `plan_hints`（改写、意图、域、filters、meta）与顶层 `scope` / `execution` / `budget` 是否一致？
5. 是否需要先做 query rewrite 或有依据的 `scope` 收窄？
6. 首轮结果够不够？要不要二轮探索（如何改 `plan_hints`）？
7. 最终怎样组织候选与证据，形成对用户最有用的回答？
