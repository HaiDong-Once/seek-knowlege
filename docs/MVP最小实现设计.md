# 知识库检索工具 MVP 最小实现设计

> 本文档用于把 `V1` 方案继续压缩成“第一版到底做什么”的最小实现。目标是尽快跑通主链，而不是提前覆盖所有设计想法。

---

## 1. MVP 目标

MVP 的目标不是做完整 `V1`，而是先做出一个**可运行、可验证、可调试**的最小版本，证明这条路线可行。

MVP 只需要证明四件事：

1. 本地知识源可以被成功构建。
2. 构建结果可以被检索。
3. 检索结果能返回候选对象和证据片段。
4. 这套能力可以先通过 CLI 跑通，再被 MCP 封装。

一句话说：

**MVP 要验证的是“这套 MCP-first 的轻量知识检索运行时主链能不能成立”。**

---

## 2. MVP 范围

## 2.1 必做范围

MVP 只做以下能力：

- 本地目录 / 本地文件知识源
- Markdown / Text
- 基础 PDF 支持
- SQLite + FTS5
- `L0 Knowledge Map`
- `L1 Abstract` 最小摘要
- `L3 Evidence`
- `build`
- `search`
- `status`
- CLI

## 2.2 暂缓到 V1 后半段或 V1.1

以下能力不进入 MVP 主链：

- HTML
- Excel
- 完整 explain
- MCP Server 完整封装
- Skill 适配
- 向量能力
- 查询模式系统
- 预算驱动检索
- 远程数据源
- Source Mirror
- Knowledge Pack

## 2.3 MVP 明确不做

- Web UI
- 多租户
- 复杂权限
- 复杂状态系统
- 完整日志平台
- 完整评测平台
- 多轮探索式子 Agent

---

## 3. MVP 产品形态

MVP 阶段采用：

**CLI-first 验证，面向 MCP-first 演进。**

这并不和 `MCP-first` 冲突，原因是：

- MCP 是主产品方向
- CLI 是最低成本的验证入口
- 核心能力先通过 CLI 跑通，再包装成 MCP 更稳

因此 MVP 的落地顺序是：

1. Core 跑通
2. CLI 跑通
3. 再封装 MCP

---

## 4. MVP 核心链路

MVP 只保留一条最短主链：

```text
Local Source
  -> Parse
  -> Build L0/L1/L3
  -> Store in SQLite + FTS5
  -> Search
  -> Return candidates + evidence
```

### 4.1 构建链

```text
输入目录 / 文件
  -> 扫描文件
  -> 过滤支持类型
  -> 解析文本
  -> 切分 section
  -> 生成最小知识地图
  -> 生成最小摘要
  -> 生成证据片段
  -> 写入 SQLite / FTS5
```

### 4.2 检索链

```text
query
  -> 查知识地图 / 文档结构
  -> 生成候选文档 / section
  -> 从 FTS5 获取证据片段
  -> 返回结构化结果
```

---

## 5. MVP 核心模块

MVP 只保留 6 个模块：

## 5.1 Source

负责：

- 接收本地目录 / 文件
- 过滤文件
- 枚举待处理输入

输入：

```ts
type SourceSpec =
  | { type: "local_dir"; path: string; include?: string[]; exclude?: string[] }
  | { type: "local_file"; path: string }
```

## 5.2 Parser

MVP 建议支持优先级：

### 第一优先级

- Markdown
- Text

### 第二优先级

- PDF

建议：

- HTML 放到后续版本
- Excel 不放进 MVP 主链
- 先把文本型内容链路跑稳

## 5.3 Compiler

MVP 只编译三层：

- `L0`
- `L1`
- `L3`

### L0

最少包含：

- 文档路径
- 标题层级
- 文件类型

### L1

最少包含：

- 文档摘要
- section 摘要

摘要策略建议：

- 先用规则生成
- 不把 LLM 摘要作为硬依赖

### L3

最少包含：

- 原文片段
- 来源路径
- 行号范围或片段位置

## 5.4 Storage

MVP 只采用：

- SQLite
- FTS5

建议最小表：

```text
documents
sections
evidence_chunks
fts_evidence_chunks
build_runs
```

MVP 可以先不做 `sources` 独立表，如果实现方便也可以保留。

## 5.5 Retrieval

MVP 不做复杂 planner。

只保留两种基础检索策略：

- `structure_first`
- `evidence_first`

判断逻辑可以非常简单：

- 如果 query 更像目录/主题定位问题，先走结构
- 如果 query 更像事实型问题，直接优先 evidence

## 5.6 Status / Logging

MVP 需要：

- 最小状态模型
- 最小结构化日志

但不需要：

- 完整日志系统
- 复杂状态机

---

## 6. MVP 数据模型建议

为了避免一上来就过度设计，MVP 只保留最小对象集合：

- `Document`
- `Section`
- `EvidenceChunk`
- `BuildRun`

### 6.1 Document

表示一个原始文档。

最少字段：

- `id`
- `path`
- `title`
- `contentType`
- `hash`
- `updatedAt`

### 6.2 Section

表示文档中的一个结构单元。

最少字段：

- `id`
- `documentId`
- `title`
- `level`
- `startLine`
- `endLine`
- `abstract`

### 6.3 EvidenceChunk

表示可检索、可引用的证据片段。

最少字段：

- `id`
- `documentId`
- `sectionId`
- `content`
- `startLine`
- `endLine`

### 6.4 BuildRun

表示一次构建过程。

最少字段：

- `id`
- `startedAt`
- `finishedAt`
- `status`
- `documentCount`
- `errorSummary`

---

## 7. MVP 对外接口

MVP 只保留三个核心能力：

```ts
build(spec: SourceSpec): Promise<BuildResult>
search(query: string): Promise<RetrievalResult>
status(): Promise<KnowledgeStatus>
```

### 7.1 BuildResult

```ts
type BuildResult = {
  runId: string
  documentCount: number
  sectionCount: number
  evidenceCount: number
  durationMs: number
}
```

### 7.2 RetrievalResult

```ts
type RetrievalResult = {
  query: string
  strategy: "structure_first" | "evidence_first"
  candidates: Array<{
    id: string
    title: string
    score: number
  }>
  evidence: Array<{
    documentId: string
    sectionId?: string
    content: string
    sourcePath: string
    startLine?: number
    endLine?: number
  }>
}
```

### 7.3 KnowledgeStatus

```ts
type KnowledgeStatus = {
  lastBuildStatus: "idle" | "running" | "success" | "failed"
  lastBuildAt?: string
  indexVersion: string
  degraded: boolean
  lastErrorSummary?: string
}
```

---

## 8. MVP CLI 设计

MVP 阶段只做 3 个命令：

```bash
kb build --source ./knowledge
kb search "XSS 防护措施有哪些"
kb status
```

### 8.1 为什么先不做 explain

不是 explain 不重要，而是 MVP 更重要的是先跑通主链：

- 能构建
- 能检索
- 能看状态

`explain` 可以在主链稳定后补进 V1。

---

## 9. MVP 阶段对 MCP 的处理方式

MVP 的主产品方向虽然是 `MCP-first`，但在实现顺序上，不建议一开始就把主要精力放在 MCP 封装上。

更合理的策略是：

- **现在就按 MCP 目标接口设计 Core**
- **现在先用 CLI 把主链跑通**
- **主链稳定后再封装 MCP**

### 9.1 为什么 MVP 仍然要考虑 MCP

即使当前阶段先不优先实现 MCP，仍然需要现在就考虑它的存在，因为如果完全不考虑，后面容易出现两类返工：

#### 1. Core 接口不适合 MCP

例如：

- 返回值过于随意
- 输出只适合人读，不适合工具消费
- 参数设计不稳定
- 缺少状态和结构化信息

#### 2. CLI 只适合本地调试，不适合后续适配

如果 CLI 和 Core 都是“临时拼出来”的形式，后续再接 MCP 时就会出现额外适配成本。

### 9.2 当前阶段的建议做法

当前阶段建议采取下面的取舍：

#### 1. 现在就做的

- 明确未来 MCP 会暴露哪些核心能力
- 让 Core 接口保持结构化
- 让返回结果天然适合工具消费

当前最小核心能力仍然是：

- `build`
- `search`
- `status`

#### 2. 现在不优先做的

- 完整 MCP Server 封装
- MCP tool schema 细节打磨
- MCP 客户端交互体验优化

这些都应建立在 CLI 主链稳定之后再做。

### 9.3 当前推荐结论

MVP 阶段关于 MCP 的最佳策略是：

- **先为 MCP 设计**
- **后为 MCP 实现**

也就是说：

- MVP 要把 MCP 当成目标接口来考虑
- 但不要把 MCP 当成第一实现任务

一句话总结：

**MVP 阶段需要考虑 MCP 设计，但不需要优先完成 MCP 实现。**

### 9.4 MVP 阶段对 Skill 的处理方式

MVP 阶段同样不建议直接实现完整 Skill 适配，但建议现在就为后续 `Skill` 接入预留最小边界。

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

这样做的目的不是让 `Skill` 进入 MVP 主链，而是避免后续在接入 `Skill` 时出现接口返工。

因此，更推荐的理解是：

- MVP 不做完整 Skill 系统
- 但现在就把 Skill 的最小接缝想清楚
- Skill 仍然是上层编排与增强层，不参与核心构建与检索主链

#### 9.4.1 核心层的最小适配要求

如果 MVP 阶段需要开发 `Skill` 能力，核心层建议做“轻适配”，而不是改造成完整 `Skill-aware core`。

更推荐的原则是：

- 只做接口级适配
- 只做少量数据结构适配
- 不让核心层直接理解具体某个 Skill 的业务语义

当前最需要调整的是 `retrieval` 与 `types`，其次是最小结果元信息；`parser`、`compiler`、`storage` 的基本职责不需要因为 Skill 而重写。

##### 1. Retrieval 接口需要支持结构化输入

如果检索接口只有：

```ts
search(query: string): Promise<RetrievalResult>
```

那么 `Skill` 的默认 scope、检索模式、入口层和预算都很难接入。

因此，MVP 更推荐把检索输入升级为结构化对象，例如：

```ts
search(input: {
  query: string
  scope?: {
    paths?: string[]
    tags?: string[]
    docTypes?: string[]
  }
  execution?: {
    mode?: "map" | "lookup" | "read" | "explore"
    strategy?: "structure_first" | "evidence_first"
    entryLayer?: "L0" | "L1" | "L3"
  }
  budget?: {
    maxCandidates?: number
    maxEvidenceChunks?: number
  }
}): Promise<RetrievalResult>
```

这样即使当前还不实现完整 `RetrievalPlan`，也已经具备后续承接 `planHints()` 的能力。

##### 2. Types 层需要预留 Skill 与 Search 的接缝

MVP 建议至少明确两类对象：

- `SkillPlanHints`
- `SearchInput` 或最小版 `RetrievalPlan`

这样可以避免后续出现：

- CLI 一套参数
- MCP 一套参数
- Skill 一套参数

最终导致接口分裂的问题。

##### 3. RetrievalResult 需要补最小 meta / trace

为了让 `postProcess()` 真正有用，检索结果不应只返回候选和证据，建议至少补充最小元信息，例如：

- 本次使用的 `strategy`
- 本次使用的 `entryLayer`
- 是否发生 fallback 或 degraded
- 当前命中的 scope

即使不做完整 trace，也建议保留最小 `meta` 字段，方便 Skill 做结果组织与调试。

##### 4. Build 层只做必要元数据适配

如果 MVP 阶段的 Skill 只按路径工作，那么 `build` 基本不需要改。

如果希望 Skill 支持更稳定的 scope 过滤，则建议构建阶段至少补充：

- `path`
- `docType`
- `tags`
- 更稳定的 `sectionId`

这些调整的目的不是让构建链变成 Skill 驱动，而是让后续的 Skill scope 和过滤条件能够真正落地。

##### 5. 当前阶段不建议做的事

- 核心层直接理解 `SkillProfile`
- 核心层负责 trigger / routing
- 核心层负责 query rewrite
- 核心层负责 result render style
- 为每个 Skill 建独立索引

一句话总结：

**MVP 阶段若要支持 Skill，核心层只需要补“结构化检索输入 + 最小结果元信息 + 少量构建元数据”，而不需要演进成 Skill 专用核心层。**

#### 9.4.2 MCP 层的最小适配要求

如果后续 `Skill` 是通过 Agent 调用 `MCP` 来连接核心检索能力，那么除了核心层支持 `SearchInput` 之外，`MCP` 也必须完成最小参数适配。

原因是：

- `Skill` 不应直接调用 Core
- Agent 更适合通过 MCP tool 触发检索
- 如果 MCP 仍然只暴露旧式 `query + topK + strategy` 参数，则 `Skill` 无法把默认 scope / mode / entryLayer / budget 正常传到核心层

因此，MVP 阶段即使不优先完成完整 MCP 封装，也建议先把 MCP 的目标参数能力设计清楚，并在实现时尽量与 Core 的 `SearchInput` 对齐。

##### 1. MCP 检索工具需要支持结构化输入

推荐 MCP 的检索工具至少支持：

```ts
knowledge_search(input: {
  query: string
  scope?: {
    paths?: string[]
    tags?: string[]
    docTypes?: string[]
  }
  execution?: {
    mode?: "map" | "lookup" | "read" | "explore"
    strategy?: "structure_first" | "evidence_first"
    entryLayer?: "L0" | "L1" | "L3"
  }
  budget?: {
    maxCandidates?: number
    maxEvidenceChunks?: number
  }
  verbose?: boolean
})
```

其中：

- `query`：用户问题或经过 Skill rewrite 的查询语句
- `scope`：用于限制知识域范围，承接 Skill 的默认范围能力
- `execution`：用于承接 Skill 的检索模式、策略与入口层偏好
- `budget`：用于控制候选与证据规模，避免 MCP 返回过长结果
- `verbose`：仅作为 MCP 返回内容裁剪控制，不属于核心检索计划本体

##### 2. MCP 应优先与 Core 的 SearchInput 对齐

推荐的调用关系应是：

```text
Agent Skill
  -> MCP knowledge_search
  -> Core search(SearchInput)
  -> RetrievalResult
```

也就是说：

- Skill 负责决定“传什么参数”
- MCP 负责把结构化参数转交给 Core
- Core 负责真正执行检索

MCP 不应再长期维持一套和 Core 分裂的独立参数体系，否则后续会出现：

- CLI 一套参数
- MCP 一套参数
- Skill 一套参数

最终导致适配成本再次上升。

##### 3. MCP 当前至少需要补齐的参数能力

若当前 MCP 只支持：

- `query`
- `topK`
- `strategy`

则仍不足以支撑 Skill。后续至少需要补齐：

- `scope.paths`
- `scope.tags`
- `scope.docTypes`
- `execution.mode`
- `execution.strategy`
- `execution.entryLayer`
- `budget.maxCandidates`
- `budget.maxEvidenceChunks`

其中：

- `budget.maxCandidates` 可承接当前 `topK` 的主要职责
- 旧参数若暂时保留，也建议只作为兼容层，而不应继续作为 MCP 的长期主接口

##### 4. MCP 返回结果也需要满足 Skill 消费要求

为了让 Agent Skill 能基于返回结果做结果组织与二轮检索判断，MCP 返回内容不应只是一段拼好的文本，至少应保留：

- `query`
- `strategy`
- `meta`
- `candidates`
- `evidence`

其中 `meta` 建议至少包含：

- `entryLayer`
- `degraded`
- `scopeApplied`

这样 Skill 才能进一步判断：

- 当前是否命中了预期问题域
- 首轮结果是摘要型还是证据型
- 当前 scope 是否真正生效
- 是否需要继续二轮检索

##### 5. 当前阶段的建议结论

如果 MVP 需要为 Agent Skill 做接入准备，那么 MCP 层最重要的工作不是先做复杂交互，而是先保证：

- MCP 能完整承接 Skill 所需的结构化检索参数
- MCP 到 Core 的参数语义保持一致
- MCP 返回结果保留足够的结构化信息供 Skill 消费

一句话总结：

**要让 Skill 真正可接入，除了 Core 支持 `SearchInput` 外，MCP 也必须补齐对 `scope / execution / budget / meta` 的最小适配能力。**

---

## 10. MVP 轻量日志与状态

MVP 只做最小日志能力：

- 控制台日志
- 本地结构化日志文件
- 状态摘要

建议目录：

```text
.knowledge/
├── db.sqlite
├── manifest.json
└── logs/
    ├── runtime.log
    └── build-<runId>.log
```

建议记录的最小事件：

- `build_started`
- `build_finished`
- `build_failed`
- `document_parsed`
- `document_parse_failed`
- `search_started`
- `search_finished`
- `search_no_result`
- `unexpected_error`

---

## 11. MVP 轻量评测方案

MVP 要考虑评测，但只做轻量方案。

### 11.1 评测目标

先回答：

- 构建是否完整
- 检索是否命中
- 调整后是变好还是变坏

### 11.2 MVP 评测最小组成

#### 1. 固定样例集

准备 10-20 条 query 即可，覆盖：

- 结构型问题
- 说明型问题
- 事实型问题

#### 2. 自动对比脚本

至少支持：

- `eval build`
- `eval search`

#### 3. 人工 review 输出

至少输出：

- top candidates
- top evidence
- query 耗时

### 11.3 MVP 指标

最少保留：

- `document_count`
- `section_count`
- `evidence_count`
- `top1_hit`
- `top3_hit`
- `no_result_count`
- `avg_search_duration_ms`

---

## 12. MVP 验收标准

MVP 完成时，至少应满足：

### 12.1 构建验收

- 能对一个本地目录成功构建索引
- 对不支持或解析失败文件有明确记录
- 构建失败时旧索引仍可保留

### 12.2 检索验收

- 对固定样例集，`top3` 至少有基本可用命中
- 返回结果中包含来源路径
- 返回结果中包含至少一条有效证据

### 12.3 运行验收

- `status` 可查看最近一次构建状态
- 查询异常不会直接导致系统不可用
- 在无向量能力时主链仍然可运行

---

## 13. MVP 明确不做

以下内容明确不进入 MVP：

- MCP tool 全量能力
- Skill 参与核心主链
- 远程数据源
- HTML 主链支持
- Excel 主链支持
- 向量检索
- 查询模式系统
- 预算驱动检索
- explain 独立能力
- Source Mirror
- Retrieval Router
- Knowledge Pack 体系
- 上下文组装接口

---

## 14. MVP 开发顺序

建议按下面顺序推进：

### Step 1

只打通 Markdown / Text：

- source
- parser
- compiler
- SQLite / FTS5
- search

### Step 2

补基础 PDF 支持。

### Step 3

补状态、日志、回归样例。

### Step 4

补 CLI 包装。

### Step 5

在 CLI 稳定后，再开始封装 MCP。

---

## 15. 最终收敛结论

MVP 不追求功能完整，而是只验证最关键的一件事：

**本地知识源 -> 构建索引 -> 渐进式检索 -> 返回证据，这条主链是否能稳定成立。**

因此，MVP 的最佳策略是：

- 功能最少
- 主链最短
- 接口最稳
- 反馈最直接

一句话总结：

**MVP 是用最小实现证明这套 MCP-first 轻量知识检索运行时值得继续做。**
