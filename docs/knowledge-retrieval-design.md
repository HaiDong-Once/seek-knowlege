# OpenClaw 知识检索架构全景分析

已经完整分析了整个知识检索架构，下面是详细整理。整个系统分为 5 个层次，从底层存储到上层 agent 接口，层层递进。

---

## 一、存储层（Storage Layer）

项目支持三种存储后端，通过配置切换。

### 1. SQLite + sqlite-vec（内置默认后端）

**位置：** `manager-sync-ops.ts`、`sqlite-vec.ts`、`manager-search.ts`

- 使用 Node.js 内置的 `node:sqlite` 的 `DatabaseSync`
- 向量存储通过 sqlite-vec 扩展加载（`loadSqliteVecExtension`），使用 `vec_distance_cosine` 做余弦距离计算
- 全文检索通过 SQLite FTS5，使用 `bm25()` 排序函数
- **数据库表结构：** chunks 表存文本块（id, path, start_line, end_line, text, embedding, source, model），vec_chunks 虚拟表做向量索引，fts_chunks 虚拟表做全文索引
- **数据库路径：** `~/.openclaw/memory/` 下按 agent 隔离

### 2. LanceDB（插件后端）

**位置：** `index.ts`

- 嵌入式列式向量数据库，零服务器依赖
- MemoryDB 类封装了 connect → createTable/openTable → vectorSearch 流程
- 使用 L2 距离，转换为相似度分数：`score = 1 / (1 + distance)`
- 支持 store/search/delete/count 操作
- 有独立的 Embeddings 类封装 OpenAI embedding 调用
- **额外功能：** prompt injection 检测（`looksLikePromptInjection`）、memory 安全转义（`escapeMemoryForPrompt`）、自动分类（`detectCategory`）

### 3. QMD（外部检索引擎后端）

**位置：** `qmd-manager.ts`、`qmd-process.ts`

- QMD 是一个独立的 CLI 工具，通过 spawn 子进程调用
- 支持三种搜索模式：query（混合）、search（BM25）、vsearch（向量）
- 支持 collection 管理：每个数据源（workspace、sessions、custom paths）是一个独立 collection
- 支持通过 McPorter（MCP 桥接）调用 QMD 的 search/vector_search/deep_search 工具
- 有完善的错误恢复机制：collection 缺失自动修复、null byte 修复、重复文档约束修复
- 支持 CJK（中日韩）文本的 BM25 查询规范化（`normalizeHanBm25Query`）
- 支持 scope 控制：按 channel/chatType/sessionKey 限制搜索范围（`qmd-scope.ts`）

---

## 二、Embedding 层（Embedding Provider Layer）

**位置：** `embeddings.ts` 及各 provider 文件

### 支持的 Embedding Provider（6 种）

| Provider | 文件 | 说明 |
| -------- | ---- | ---- |
| OpenAI | embeddings-openai.ts | text-embedding-3-small/large 等 |
| Gemini | embeddings-gemini.ts | Google embedding，支持多模态 |
| Voyage | embeddings-voyage.ts | Voyage AI embedding |
| Mistral | embeddings-mistral.ts | Mistral embedding |
| Ollama | embeddings-ollama.ts | 本地 Ollama 服务 |
| Local (node-llama-cpp) | embeddings.ts 内 createLocalEmbeddingProvider | 纯本地 GGUF 模型 |

### Provider 选择策略（createEmbeddingProvider）

- **auto 模式：** 先尝试 local → 依次尝试所有远程 provider → 全部失败则降级为 FTS-only 模式
- **显式指定 provider 时：** 尝试主 provider → 失败尝试 fallback → 都失败且是 auth 错误则降级 FTS-only
- **关键设计：** 即使没有任何 embedding provider 可用，系统也不会崩溃，而是降级为纯关键词搜索

### Embedding 处理

- **向量归一化：** `sanitizeAndNormalizeEmbedding`（embedding-vectors.ts）— 清理 NaN/Infinity 后 L2 归一化
- **批量处理：** batch-runner.ts 支持分组并发执行，有 OpenAI/Gemini/Voyage/HTTP 四种批量 provider
- **输入限制：** embedding-chunk-limits.ts 按 provider 的 max input tokens 自动拆分过大的 chunk
- **多模态支持：** multimodal.ts 支持图片（jpg/png/webp/gif/heic）和音频（mp3/wav/ogg/opus）的 embedding，目前仅 Gemini gemini-embedding-2-preview 支持

---

## 三、索引与分块层（Indexing & Chunking Layer）

### 分块策略（chunkMarkdown in internal.ts）

- 基于 token 数的滑动窗口分块（不是语义分块）
- **参数：** tokens（chunk 大小，按 4 chars/token 估算）、overlap（重叠字符数）
- 按行切分，保留行号映射（startLine/endLine），支持后续精确定位
- 超长行会被按 maxChars 切段
- 每个 chunk 生成 hash（用于增量更新去重）和 embeddingInput

### 数据源（Sources）

- **memory：** 用户的 MEMORY.md 和 memory/*.md 文件（工作区知识）
- **sessions：** agent 会话记录（`~/.openclaw/agents/<id>/sessions/*.jsonl`）

### Session 文件处理（session-files.ts）

- 解析 JSONL 格式的会话记录
- 只提取 user/assistant 角色的消息
- 自动脱敏（`redactSensitiveText`）
- 保留行号映射（JSONL 行号 → 内容行号）

### 同步管线（manager-sync-ops.ts）

- **文件监听：** 通过 watcher 监控 workspace 文件变化，自动触发增量同步
- **Session 监听：** 监控会话文件变化，支持增量 delta 更新（只处理新增行）
- **定时同步：** 可配置间隔自动同步
- **搜索触发同步：** 搜索时如果检测到 dirty 状态，异步触发同步
- **安全重建索引：** runSafeReindex 先写临时数据库，成功后原子交换（避免损坏主索引）
- **Fallback provider 切换：** 主 embedding provider 失败时自动切换到 fallback

---

## 四、检索层（Retrieval Layer）

### 混合检索（hybrid.ts）

核心函数 `mergeHybridResults`，流程：

1. 向量搜索结果 + 关键词搜索结果按 id 合并
2. 加权融合：`score = vectorWeight × vectorScore + textWeight × textScore`
3. 时间衰减（可选）：`applyTemporalDecayToHybridResults`
4. MMR 多样性重排（可选）：`applyMMRToHybridResults`

### 时间衰减（temporal-decay.ts）

- **指数衰减模型：** `multiplier = e^(-λ × age)`，其中 λ = ln2 / halfLifeDays
- **时间来源优先级：** 文件路径中的日期（如 `2024-01-15.md`）→ 文件 mtime
- **常青内容豁免：** MEMORY.md 和 memory/ 下非日期命名的文件不衰减
- 默认关闭，halfLifeDays 默认 30 天

### MMR 多样性重排（mmr.ts）

- **经典 MMR 算法：** `MMR = λ × relevance - (1-λ) × max_similarity_to_selected`
- **相似度计算：** Jaccard 相似度（基于 token 集合）
- 分数归一化到 [0,1] 后再计算 MMR
- 默认关闭，lambda 默认 0.7（偏向相关性）

### 查询预处理（query-expansion.ts）

- **关键词提取：** extractKeywords — 分词 → 去停用词 → 去无效词 → 去重
- **多语言支持：** 韩语尾缀剥离（`stripKoreanTrailingParticle`）
- **FTS 查询构建：** buildFtsQuery — token 化后用 `"token1" AND "token2"` 格式
- **LLM 查询扩展（可选）：** expandQueryWithLlm — 用 LLM 生成扩展关键词，失败降级到本地提取

### 搜索流程（MemoryIndexManager.search）

- 如果配置了 search-on-sync，先异步触发同步
- 无 embedding provider → 纯 FTS 模式（提取关键词，多词分别搜索后合并去重）
- 有 provider → 并行执行向量搜索 + 关键词搜索
- 混合模式关闭或 FTS 不可用 → 纯向量结果
- 混合合并 → minScore 过滤 → 如果严格过滤后无结果但有关键词命中，放宽阈值到 textWeight

### FallbackMemoryManager（search-manager.ts）

- QMD 后端优先，失败自动降级到内置 SQLite 后端
- 降级后从缓存中驱逐，下次请求重新尝试 QMD
- **状态透传：** 降级信息会反映在 status() 输出中

---

## 五、Agent 接口层（Tool & Context Engine Layer）

### Memory Tools（memory-tool.ts）

两个 agent tool：

| Tool | Schema | 功能 |
| ---- | ------ | ---- |
| memory_search | {query, maxResults?, minScore?} | 语义搜索 memory 文件和会话记录 |
| memory_get | {path, from?, lines?} | 按路径和行范围读取 memory 文件片段 |

**设计细节：**

- 搜索结果支持 citation 模式（on/off/auto），auto 模式下直接对话显示引用、群组/频道不显示
- QMD 后端有 maxInjectedChars 限制，防止注入过多上下文
- 不可用时返回结构化错误（区分 quota 耗尽 vs provider 配置错误），引导用户修复

### Context Engine（src/context-engine/）

插件化的上下文管理引擎，通过 `registerContextEngine` 注册，`resolveContextEngine` 按配置选择：

| 方法 | 用途 |
| ---- | ---- |
| bootstrap | 初始化 session 状态，可导入历史上下文 |
| ingest | 摄入单条消息 |
| ingestBatch | 批量摄入一个 turn 的消息 |
| afterTurn | turn 结束后的生命周期钩子（持久化、触发压缩） |
| assemble | 在 token 预算内组装模型上下文 |
| compact | 压缩上下文（摘要、裁剪旧 turn 等） |

当前只有 LegacyContextEngine（默认），大部分是 pass-through/no-op，实际逻辑在 SessionManager 和 attempt.ts 中。这个接口是为第三方 context engine 插件预留的扩展点。

### Plugin SDK 暴露的能力（types.ts）

插件可以通过 OpenClawPluginApi 注册：

- **registerTool** — 注册 agent tool（如 memory_search）
- **registerContextEngine** — 注册自定义 context engine
- **api.runtime.tools.createMemorySearchTool/createMemoryGetTool** — 复用内置 memory tool

---

## 六、配置体系

通过 `resolveMemorySearchConfig`（memory-search.ts）解析，支持：

| 配置项 | 说明 |
| ------ | ---- |
| enabled | 开关 |
| provider | embedding provider（auto/openai/gemini/voyage/mistral/ollama/local） |
| model | embedding 模型 |
| fallback | 备用 provider |
| sources | 数据源（memory/sessions） |
| query.hybrid | 混合检索参数（enabled, vectorWeight, textWeight, candidateMultiplier, mmr, temporalDecay） |
| query.maxResults, query.minScore | 搜索参数 |
| sync | 同步策略（onSearch, intervalMs, watchDebounceMs） |
| chunking | 分块参数（tokens, overlap） |
| multimodal | 多模态设置 |
| store | 存储路径 |
| remote | 远程 embedding 服务配置 |
| local | 本地模型配置 |
| outputDimensionality | 输出维度控制 |

通过 `resolveMemoryBackendConfig`（backend-config.ts）选择后端（builtin vs qmd），QMD 后端有额外的 collection、mcporter、scope、limits 等配置。

---

## 架构总结

```
┌─────────────────────────────────────────────────────┐
│                  Agent / Tool Layer                  │
│  memory_search  memory_get  ContextEngine.assemble   │
├─────────────────────────────────────────────────────┤
│              Retrieval Layer (hybrid.ts)             │
│  Vector Search ←→ Hybrid Merge ←→ Keyword Search    │
│       ↓ MMR rerank    ↓ temporal decay               │
├─────────────────────────────────────────────────────┤
│           Indexing Layer (manager-sync-ops.ts)       │
│  File Watcher → chunkMarkdown → Embedding → Store    │
│  Session Listener → delta sync → chunk → embed       │
├─────────────────────────────────────────────────────┤
│          Embedding Layer (embeddings.ts)             │
│  OpenAI│Gemini│Voyage│Mistral│Ollama│Local(llama)    │
│  auto-select → fallback → FTS-only degradation       │
├─────────────────────────────────────────────────────┤
│            Storage Layer (3 backends)                │
│  SQLite+sqlite-vec+FTS5 │ LanceDB │ QMD(external)   │
└─────────────────────────────────────────────────────┘
```

### 整体设计的几个亮点

- **渐进降级：** embedding 不可用 → FTS-only；QMD 不可用 → 内置 SQLite；全部不可用 → 返回结构化错误
- **增量同步：** 文件 watcher + session delta，避免全量重建
- **安全重建：** 临时数据库 + 原子交换，不会损坏主索引
- **多语言感知：** 韩语分词、CJK BM25 规范化、Unicode token 化
- **插件化扩展：** Context Engine 和 Memory 后端都可以通过插件替换
