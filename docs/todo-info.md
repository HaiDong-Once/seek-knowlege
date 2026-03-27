# todo-info

## 流程

### 1. 先冻结 MVP 范围

先明确一句话版本，后面不再反复摇摆：

- 只做本地 Markdown / Text
- 补基础 PDF
- 只做 build / search / status
- 只做 SQLite + FTS5
- 先 CLI，后 MCP
- 不接 Skill 主链
- 不做向量、远程源、HTML、复杂 planner

这一步的目标是：停止继续发散。

### 2. 把设计转成实现文档

建议优先补两份最关键的实现文档：

- 数据库 Schema 草案
- 模块职责清单

如果再加一个，我建议是：

- CLI 命令与输入输出约定

因为到这一步，已经足够开工。

### 3. 准备 MVP 测试素材

先不要写代码，先把验证材料准备好：

- 一个小型本地知识库样例目录
- 10 到 20 条固定 query
- 每条 query 对应预期文档/section/关键词

这一步很重要，因为后面你一边开发一边就能验证“到底是不是变好了”。

### 4. 先实现 Core 最短主链

代码实现顺序我建议这样：

- Source
- Parser
- Compiler
- Storage
- Search
- Status

目标不是优雅，而是先跑通这条链：

本地目录 -> 解析 -> 建索引 -> 搜索 -> 返回候选 + 证据

### 5. 先做 CLI，不急着做 MCP

先把这几个命令跑通：

- kb build
- kb search
- kb status

先别急着做 explain，也别急着做 MCP。

因为 CLI 是最容易调试主链的地方。

### 6. 边做边接最小日志和评测

不是等做完再补，而是开发时同步加上：

- build 日志
- search 日志
- status 状态
- 固定样例回归

这样你每做一步都知道：

- build 成没成功
- search 有没有命中
- 是不是变慢了
- 是不是误召回更多了

### 7. CLI 跑稳后再封装 MCP

当满足下面条件时，再做 MCP：

- build 稳定
- search 结果基本可用
- status 能看问题
- 固定样例集能稳定通过大部分核心 case

然后再把核心接口封成 MCP tools。

### 8. 用 Cursor 做第一轮真实接入验证

这时验证的是：

- MCP tool schema 是否合理
- 返回结构是否适合 Agent 使用
- 有没有缺少必要字段
- 是否需要补 explain

### 9. 最后再决定要不要接 Skill / OpenClaw

这一步不要预设一定要做，而是看价值：

- 如果只是包一层触发规则，那很简单
- 如果发现确实需要多轮探索、查询重写、结果组织，再加 Skill 增强

## 一条更实操的顺序

如果我帮你排成非常具体的执行顺序，就是：

1. 冻结 MVP 范围
2. 写 数据库 Schema 草案
3. 写 模块职责清单
4. 准备样例知识库和 query 样例集
5. 实现 build
6. 实现 search
7. 实现 status
8. 补日志和轻量评测
9. 用 CLI 验证
10. 封装 MCP
11. 用 Cursor 验证
12. 再考虑 Skill / OpenClaw

---

## 代办事项

### Core 为满足 Skill 接入还差的开发项

#### 1. 让 `execution.mode` 真正参与检索执行

当前 `SearchInput.execution.mode` 已在类型中定义，但核心检索流程并未实际消费该参数。

需要补齐：

- 明确 `map / lookup / read / explore` 在核心层的最小语义
- 在 `search(input)` 的执行路径中根据 `mode` 调整检索策略或结果组织
- 若 MVP 阶段暂时不实现 `mode` 语义，则不应把它作为“已支持能力”暴露给 MCP / Skill

#### 2. 让 `execution.entryLayer` 不只是写入 `meta`

当前 `entryLayer` 会被写入 `RetrievalResult.meta`，但不会真正影响检索入口。

需要补齐：

- 明确 `L0 / L1 / L3` 在当前核心检索中的最小执行语义
- 让 `entryLayer` 真正影响首轮检索从哪一层开始进入
- 保证返回的 `meta.entryLayer` 反映的是“实际执行入口”，而不只是“传入值回填”

#### 3. 补齐或收敛 `scope.tags` 的真实能力

当前 `SearchInput.scope.tags` 已在类型中定义，`hasScope()` 也会把它计入 scope 是否生效，但实际过滤逻辑并未支持 tags。

需要补齐：

- 决定 MVP 是否真正支持 tags 过滤
- 若支持，则补充构建 / 存储 / 检索链路中的 tags 元数据与过滤逻辑
- 若暂不支持，则应从 MCP / Skill 的正式能力中移除 tags，或至少避免 `scopeApplied` 对 tags 返回误导性结果

#### 4. 收紧 `scopeApplied` 的判定语义

当前 `meta.scopeApplied` 只要传入的 `scope` 非空且包含 `tags` / `paths` / `docTypes` 任一字段就可能返回 `true`，但这不等于 scope 已被真实执行。

需要补齐：

- 让 `scopeApplied` 只在“核心层实际应用了对应 scope 过滤”时返回 `true`
- 区分“传入了 scope”和“scope 真正生效”这两个语义
- 避免 Agent Skill 根据错误的 `scopeApplied` 判断是否需要二轮检索

#### 5. 明确 Core 对 Skill 接口的最小支持边界

当前核心层已部分支持 `SearchInput`，但“类型已存在”和“能力真正可用”之间仍有差距。

需要补齐：

- 明确哪些字段属于“已可用能力”
- 明确哪些字段属于“已预留但尚未生效”
- 在文档和 MCP 适配层中保持同一口径，避免 Skill 误把预留字段当成已支持字段使用

#### 6. 增加与 Skill 接口一致的回归测试

当前已有 `SearchInput` 基础测试，但还缺少“以 Skill 接入为目标”的能力验证。

建议补齐：

- `execution.mode` 生效语义测试
- `execution.entryLayer` 生效语义测试
- `scope.tags` 过滤测试或禁用测试
- `scopeApplied` 真实语义测试
- Core 返回结果能否稳定支撑 MCP / Skill 二轮决策的测试

### MCP 为满足 Skill 接入还差的开发项

#### 1. 将 `knowledge_search` 从旧式参数升级为结构化输入

当前 MCP 检索工具仍主要暴露：

- `query`
- `topK`
- `strategy`
- `verbose`

这不足以承接 Skill 的参数能力。

需要补齐：

- 让 `knowledge_search` 支持结构化输入
- 输入结构尽量与 Core 的 `SearchInput` 对齐
- 使 Agent Skill 可以通过 MCP 传递完整的 scope / execution / budget 信息

#### 2. 补齐 `scope` 相关入参透传能力

为了让 Skill 能做知识域收窄，MCP 至少需要支持并向 Core 透传：

- `scope.paths`
- `scope.tags`
- `scope.docTypes`

需要补齐：

- MCP schema 中新增这些字段
- MCP 内部将这些字段映射到 Core 的 `search(input, storage)`
- 对当前 Core 暂未完全支持的字段保持明确标注，避免 MCP 假装“已支持”

#### 3. 补齐 `execution` 相关入参透传能力

为了让 Skill 能控制检索方式，MCP 至少需要支持并向 Core 透传：

- `execution.mode`
- `execution.strategy`
- `execution.entryLayer`

需要补齐：

- MCP schema 中新增 `execution` 对象
- MCP 内部改为优先调用 `search(SearchInput, storage)`，而不是继续长期依赖旧式 `(query, options)` 调用
- 对 Core 尚未生效的执行参数，在 MCP 层明确区分“已透传”和“已真正生效”

#### 4. 补齐 `budget` 相关入参透传能力

为了让 Skill 控制候选与证据规模，MCP 至少需要支持并向 Core 透传：

- `budget.maxCandidates`
- `budget.maxEvidenceChunks`

需要补齐：

- MCP schema 中新增 `budget` 对象
- 优先使用 `budget.maxCandidates` 替代当前 `topK` 的主接口职责
- 若 `topK` 继续保留，应仅作为兼容层，而不应继续作为 Skill 面向 MCP 的主参数

#### 5. 让 MCP 返回结果完整保留 Core 的结构化信息

当前 MCP 返回中只有轻量 `meta`，主要用于说明压缩与数量信息，这不足以支撑 Skill 做结果组织与二轮判断。

需要补齐：

- 返回 `query`
- 返回 `strategy`
- 返回 Core 的 `meta`
- 返回结构化 `candidates`
- 返回结构化 `evidence`

其中 `meta` 至少应保留：

- `entryLayer`
- `degraded`
- `scopeApplied`

#### 6. 区分“Core 检索语义”和“MCP 展示裁剪语义”

当前 `verbose` 更偏返回展示控制，而不是检索计划本身。

需要补齐：

- 明确 `verbose` 只用于 MCP 输出裁剪，不属于 Skill 检索参数本体
- 避免把展示参数和检索执行参数混在一起设计
- 保证 Skill 通过 MCP 传的是检索计划，MCP 自己控制的是返回体裁剪

#### 7. 明确 MCP 对 Skill 的能力边界说明

即使 MCP schema 先把字段加上，也不代表底层能力已经完全可用。

需要补齐：

- 明确哪些字段已可透传且已生效
- 明确哪些字段已可透传但 Core 仍未完全执行
- 在文档、tool schema、实现行为三者之间保持一致口径

#### 8. 增加面向 Skill 接入的 MCP 回归测试

当前 MCP 仍偏旧式参数调用，缺少以 Skill 接入为目标的测试覆盖。

建议补齐：

- 结构化输入 schema 测试
- `scope / execution / budget` 参数透传测试
- Core `meta` 返回透传测试
- `topK` 与 `budget.maxCandidates` 兼容行为测试
- MCP 返回结果是否足够支撑 Skill 二轮决策的测试

### skill编写