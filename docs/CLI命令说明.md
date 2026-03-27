# CLI 命令说明

本文档说明当前 `packages/cli` 已实现的命令行能力，面向当前 `MVP` 范围，只覆盖已经支持的命令与行为。

---

## 1. 入口

当前项目根目录已提供脚本：

```bash
pnpm kb
```

等价于：

```bash
node ./packages/cli/dist/index.js
```

查看总帮助：

```bash
pnpm kb --help
```

当前支持的命令：

- `kb build`
- `kb search`
- `kb explain`
- `kb status`

---

## 2. 数据目录

CLI 以当前工作目录作为知识库根目录，默认在本地生成：

```text
.knowledge/
├── db.sqlite
└── logs/
```

其中：

- `db.sqlite` 为 SQLite 索引数据库
- `logs/` 为运行日志目录

---

## 3. `kb build`

用途：扫描本地文件源，完成全量构建。

帮助：

```bash
pnpm kb build --help
```

参数：

- `--source <path>`：必填，源目录或单文件路径
- `--include <glob>`：可选，包含规则，可重复传入
- `--exclude <glob>`：可选，排除规则，可重复传入
- `--embedding`：可选，启用向量嵌入生成（需安装 `sqlite-vec` 和 `@xenova/transformers`）
- `--embedding-provider <type>`：可选，embedding 提供方，可选 `local`（默认）或 `remote`
- `--embedding-model <name>`：可选，指定 embedding 模型名称，覆盖 `.env` 中的 `EMBEDDING_MODEL`。local 默认 `Xenova/all-MiniLM-L6-v2`，remote 默认 `text-embedding-3-small`
- `--embedding-dimension <n>`：可选，指定向量维度，覆盖 `.env` 中的 `EMBEDDING_DIMENSION`。local 默认 `384`，remote 默认 `1536`

示例：

```bash
pnpm kb build --source fixtures/files
```

```bash
pnpm kb build --source fixtures/files --include "**/*.md" --exclude "**/draft/**"
```

```bash
# 启用向量嵌入
pnpm kb build --source fixtures/files --embedding
```

```bash
# 指定模型和维度
pnpm kb build --source fixtures/files --embedding --embedding-model Xenova/all-MiniLM-L6-v2 --embedding-dimension 384
```

### 远程模型配置

使用远程在线模型时，连接信息通过项目根目录 `.env` 文件配置（参考 `.env.example`）：

```bash
cp .env.example .env
# 编辑 .env 填入 API 信息
```

`.env` 配置项：

| 环境变量 | 说明 | 必填 | 默认值 |
|---|---|---|---|
| `EMBEDDING_API_ENDPOINT` | API 端点，兼容 OpenAI `/v1/embeddings` 格式 | 是 | — |
| `EMBEDDING_API_KEY` | API Key | 是 | — |
| `EMBEDDING_MODEL` | 模型名称（可被 `--embedding-model` 覆盖） | 否 | `text-embedding-3-small` |
| `EMBEDDING_DIMENSION` | 向量维度（可被 `--embedding-dimension` 覆盖） | 否 | `1536` |
| `EMBEDDING_BATCH_SIZE` | 每批请求文本数 | 否 | `32` |
| `EMBEDDING_TIMEOUT_MS` | 请求超时毫秒 | 否 | `30000` |

参数优先级：CLI 参数 > 已有环境变量 > `.env` 文件 > 默认值。

远程模型示例：

```bash
# 使用远程模型（读 .env 中的 endpoint/key/model）
pnpm kb build --source fixtures/files --embedding --embedding-provider remote
```

```bash
# CLI 覆盖 .env 中的模型和维度
pnpm kb build --source fixtures/files --embedding --embedding-provider remote --embedding-model text-embedding-3-large --embedding-dimension 3072
```

行为说明：

- 如果 `--source` 指向单文件，会按 `local_file` 处理
- 如果 `--source` 指向目录，会按 `local_dir` 处理
- 构建时会初始化 schema、清空旧构建数据、重新写入索引
- 构建完成后会输出文档数、章节数、证据块数和耗时
- 启用 `--embedding` 时，构建阶段会额外对所有证据块生成向量嵌入（按 batch=32 处理），并同步到 `vec_embeddings` 虚拟表
- `--embedding-provider local`（默认）使用 `@xenova/transformers` 本地推理，`--embedding-provider remote` 调用远程 API（需在 `.env` 中配置连接信息）
- 如果 `sqlite-vec` 扩展不可用，向量索引创建会静默跳过，不影响 FTS 构建
- 如果 embedding 过程中部分 chunk 失败，构建状态会标记为 `degraded`
- 如果构建失败，进程会返回非零退出码

典型输出：

```text
构建完成: 25 文档, 1081 章节, 1483 证据块, 耗时 842ms
```

启用向量时的输出：

```text
构建完成: 25 文档, 1081 章节, 1483 证据块, 耗时 3200ms (向量已生成, provider=local)
```

远程模型时的输出：

```text
构建完成: 25 文档, 1081 章节, 1483 证据块, 耗时 8500ms (向量已生成, provider=remote)
```

---

## 4. `kb search`

用途：对已构建知识库执行检索。

帮助：

```bash
pnpm kb search --help
```

参数：

- `<query...>`：必填，检索语句，支持空格拼接
- `--json`：输出 JSON，适合脚本调用与评测
- `--top-k <n>`：候选与证据条数上限，默认 `10`
- `--strategy <name>`：检索策略，可选 `structure_first` 或 `evidence_first`
- `--mode <name>`：执行模式，可选 `map`、`lookup`、`read`、`explore`（与 MCP `execution.mode` 对齐）
- `--entry-layer <name>`：首轮入口层，可选 `L0`、`L1`、`L3`（与 MCP `execution.entryLayer` 对齐）
- `--rewrite <query>`：将检索实际使用的查询替换为给定文本（映射 `planHints.rewrittenQuery`，原位置参数仍作为展示用 query）

示例：

```bash
pnpm kb search MVP 范围是什么
```

```bash
pnpm kb search 这个系统有哪些模块 --strategy structure_first
```

```bash
pnpm kb search 渐进式检索怎么实现 --json --top-k 12
```

```bash
# 使用 mode 控制检索行为
pnpm kb search 系统有哪些模块 --mode map
```

```bash
# 指定入口层
pnpm kb search SSE 流式设计 --entry-layer L3
```

```bash
# 使用 rewrite 覆盖实际检索词
pnpm kb search 原始问题 --rewrite "改写后的检索词"
```

行为说明：

- 未指定 `--strategy` 时，会根据查询内容自动选择策略
- `--mode` 会影响默认 strategy 和 entryLayer 的推导（`map` → 结构优先/L0，`lookup` → 证据优先/L3，`read` → 结构优先/L1，`explore` → 自动规划/L1）
- 显式指定 `--strategy` 或 `--entry-layer` 会覆盖 mode 的默认推导
- 如果知识库包含向量嵌入数据，检索会自动启用 FTS + 结构 + 向量三路 RRF 融合；否则降级为 FTS + 结构双路
- 普通输出模式会打印策略、入口层、候选结果和摘要内容
- `--json` 模式下不会向 stdout 输出日志，便于外部程序直接解析
- 如果 `--strategy` 或 `--mode` 不是允许值，命令会报错并返回非零退出码

普通输出示意：

```text
策略: structure_first | 查询: 这个系统有哪些模块 | 入口层: L0

--- #1 模块职责清单 ---
章节: 2. 当前确认的模块划分
...
```

JSON 输出结构：

```json
{
  "query": "这个系统有哪些模块",
  "strategy": "structure_first",
  "meta": {
    "strategy": "structure_first",
    "entryLayer": "L0",
    "degraded": false,
    "scopeApplied": false
  },
  "plan": {
    "query": "这个系统有哪些模块",
    "intent": { "mode": "explore", "questionType": "fact" },
    "execution": { "strategy": "structure_first", "entryLayer": "L0", "targetLayers": ["L0", "L1", "L3"] },
    "budget": { "maxCandidates": 10, "maxEvidenceChunks": 10 },
    "meta": { "plannedBy": "default_planner", "planVersion": "1.0.0" }
  },
  "candidates": [
    {
      "document": "模块职责清单.md",
      "path": "/abs/path/docs/模块职责清单.md",
      "title": "模块职责清单.md",
      "section": "2. 当前确认的模块划分",
      "content": "...",
      "score": 1000
    }
  ],
  "evidence": [
    {
      "document": "模块职责清单.md",
      "path": "/abs/path/docs/模块职责清单.md",
      "section": "2. 当前确认的模块划分",
      "content": "..."
    }
  ]
}
```

说明：

- `document` 为文件名，便于评测脚本按 basename 判分
- `path` 为绝对路径
- `section` 为空字符串时表示未定位到明确章节

---

## 5. `kb status`

用途：查看当前索引状态。

帮助：

```bash
pnpm kb status --help
```

参数：

- `--json`：以 JSON 输出状态

示例：

```bash
pnpm kb status
```

```bash
pnpm kb status --json
```

普通输出示意：

```text
状态: success | 文档 25 | 章节 1081 | 证据块 1483
最近构建: 2026-03-18T02:41:03.735Z
```

JSON 输出结构：

```json
{
  "lastBuildStatus": "success",
  "lastBuildAt": "2026-03-18T02:41:03.735Z",
  "indexVersion": "88979c6e-cb98-42c2-8a2a-d2032881d20c",
  "degraded": false,
  "lastErrorSummary": null,
  "documentCount": 25,
  "sectionCount": 1081,
  "evidenceCount": 1483,
  "embeddingEnabled": true,
  "vectorIndexAvailable": true,
  "embeddedChunkCount": 1483
}
```

字段说明：

- `lastBuildStatus`：`idle | running | success | failed`
- `indexVersion`：当前索引版本，现阶段使用最近一次 `buildRunId`
- `degraded`：是否存在降级或部分异常（包括 embedding 部分失败、向量索引不可用等）
- `lastErrorSummary`：最近一次构建错误摘要
- `embeddingEnabled`：是否存在 embedding 数据
- `vectorIndexAvailable`：`sqlite-vec` 向量索引是否可用
- `embeddedChunkCount`：已生成 embedding 的证据块数量

---

## 6. `kb explain`

用途：执行检索并输出完整的 plan、trace 与结果，用于可解释性分析和调试。

帮助：

```bash
pnpm kb explain --help
```

参数：

- `<query...>`：必填，检索语句
- `--json`：输出结构化 JSON
- `--top-k <n>`：候选与证据条数上限，默认 `10`
- `--strategy <name>`：检索策略，可选 `structure_first` 或 `evidence_first`
- `--mode <name>`：执行模式，可选 `map`、`lookup`、`read`、`explore`
- `--entry-layer <name>`：首轮入口层，可选 `L0`、`L1`、`L3`
- `--rewrite <query>`：覆盖实际检索词

示例：

```bash
pnpm kb explain 系统整体架构是什么
```

```bash
pnpm kb explain 系统整体架构是什么 --json --mode read
```

普通输出示意：

```text
explain | 查询: 系统整体架构是什么
计划: mode=explore | strategy=structure_first | entryLayer=L1 | plannedBy=cli
trace: 5 步, 合计 12ms, fallback=false
  1. plan_query | normalize_scope | 0ms | out=25
  2. search_fts [L3] | fts_evidence | 3ms | out=42
  3. search_structure [L1] | section_title_tokens | 2ms | out=18
  4. search_vector [L3] | vector_knn | 5ms | out=30
  5. assemble_results [L1] | merge_rank_finalize | 2ms | out=10

候选 (3):
--- #1 V1架构蓝图.md ---
章节: 整体架构
...
```

---

## 7. 常见工作流

### 7.1 首次构建并检索

```bash
pnpm build
pnpm kb build --source fixtures/files
pnpm kb status
pnpm kb search 系统整体架构是什么
```

### 7.2 启用向量构建并检索

```bash
pnpm build
pnpm kb build --source fixtures/files --embedding
pnpm kb status --json   # 确认 embeddingEnabled=true, vectorIndexAvailable=true
pnpm kb search SSE 流式设计
pnpm kb explain SSE 流式设计 --json  # 查看 trace 中 search_vector 步骤
```

### 7.3 使用远程模型构建向量

```bash
cp .env.example .env
# 编辑 .env，填入 EMBEDDING_API_ENDPOINT 和 EMBEDDING_API_KEY
pnpm build
pnpm kb build --source fixtures/files --embedding --embedding-provider remote
pnpm kb status --json   # 确认 embeddingEnabled=true
pnpm kb search SSE 流式设计
```

### 7.4 用于回归评测

```bash
pnpm build
pnpm kb build --source fixtures/files
pnpm eval:regression
```

评测脚本底层会调用：

```bash
node ./packages/cli/dist/index.js search --json --top-k 12
```

---

## 8. 当前边界

当前 CLI 覆盖：

- 本地知识源构建（含可选向量嵌入）
- `build / search / explain / status`
- SQLite + FTS5 全文检索
- 向量 KNN 检索（需 `sqlite-vec` 扩展）
- FTS + 结构 + 向量三路 RRF 融合（自动降级）
- 控制台输出与本地日志

当前未提供：

- MCP 端的向量构建参数透传（MCP `knowledge_build` 工具尚未暴露 embedding 选项）
- Web 管理界面
- 增量构建（当前为全量重建）
