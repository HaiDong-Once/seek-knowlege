# 知识库检索工具数据库 Schema 草案

> 本文档面向当前 `MVP / V1` 已确认范围，只讨论当前实现真正需要的存储结构。本文档不提前引入 `V2` 的复杂模块，不把远程数据源、向量能力、知识包体系强行塞进首版 schema。

---

## 1. 文档目标

本草案的目标不是设计一个完美、一次到位的数据库，而是设计一套：

- **当前够用**
- **边界清楚**
- **易于实现**
- **后续可扩展**

的首版 schema。

该 schema 主要服务于：

- 本地知识源构建
- Markdown / Text 主链
- 基础 PDF 支持
- `L0 + L1 + L3` 三层索引
- SQLite + FTS5 检索
- `build / search / status`

---

## 2. 设计原则

### 2.1 先最小可用，再逐步扩展

首版只保留当前真实需要的对象，不预埋大而全模型。

### 2.2 结构清晰优先于抽象完整

首版应优先保证：

- 文档对象清楚
- section 边界清楚
- 证据片段清楚
- build 状态清楚

### 2.3 不把 V2 概念提前落库

以下能力暂不进入当前 schema 主体：

- Source Mirror
- Retrieval Router
- Knowledge Pack 完整体系
- 向量索引
- 复杂状态机

### 2.4 结果必须可追踪

无论怎么检索，结果都必须能回溯到：

- document
- section
- 原文位置范围
- build run

---

## 3. 当前确认的核心对象

当前版本只确认以下 5 个核心对象：

- `documents`
- `sections`
- `evidence_chunks`
- `fts_evidence_chunks`
- `build_runs`

说明：

- `sources` 暂不作为 MVP 强制表
- 若实现时发现确实需要存储 sourceSpec，可作为轻量附加表加入

---

## 4. 表结构草案

## 4.1 documents

表示一个原始文档对象，是知识构建的最上层实体。

### 用途

- 存储文档级元数据
- 作为 section 和 evidence 的父对象
- 支撑结果追踪

### 建议字段

```sql
CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  content_type TEXT NOT NULL,
  hash TEXT NOT NULL,
  file_size INTEGER,
  updated_at TEXT,
  created_at TEXT NOT NULL,
  last_built_at TEXT,
  build_run_id TEXT,
  parse_status TEXT NOT NULL DEFAULT 'success',
  parse_error_summary TEXT
);
```

### 字段说明

| 字段 | 说明 |
|------|------|
| `id` | 文档唯一标识，建议使用稳定 id |
| `path` | 原始文件路径，唯一 |
| `title` | 文档标题 |
| `content_type` | `markdown` / `text` / `pdf` |
| `hash` | 内容 hash，用于增量判断 |
| `file_size` | 文件大小，可选 |
| `updated_at` | 原始文件更新时间 |
| `created_at` | 首次入库时间 |
| `last_built_at` | 最近一次成功构建时间 |
| `build_run_id` | 最近一次构建 run id |
| `parse_status` | `success` / `failed` / `skipped` |
| `parse_error_summary` | 解析失败摘要 |

### 索引建议

```sql
CREATE INDEX idx_documents_build_run_id ON documents(build_run_id);
CREATE INDEX idx_documents_content_type ON documents(content_type);
CREATE INDEX idx_documents_hash ON documents(hash);
```

---

## 4.2 sections

表示文档中的结构单元，例如：

- Markdown 标题段
- Text 切分段
- PDF 逻辑段 / 页段

### 用途

- 保存结构边界
- 支撑 `L0` 地图与 `L1` 摘要
- 为 evidence 提供归属

### 建议字段

```sql
CREATE TABLE sections (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  parent_section_id TEXT,
  ordinal INTEGER NOT NULL,
  title TEXT,
  level INTEGER,
  start_line INTEGER,
  end_line INTEGER,
  start_offset INTEGER,
  end_offset INTEGER,
  abstract TEXT,
  section_type TEXT NOT NULL DEFAULT 'section',
  created_at TEXT NOT NULL,
  FOREIGN KEY (document_id) REFERENCES documents(id),
  FOREIGN KEY (parent_section_id) REFERENCES sections(id)
);
```

### 字段说明

| 字段 | 说明 |
|------|------|
| `id` | section 唯一标识 |
| `document_id` | 所属文档 |
| `parent_section_id` | 父 section，可空 |
| `ordinal` | 在文档中的顺序 |
| `title` | section 标题 |
| `level` | 标题层级 |
| `start_line` / `end_line` | 行号范围 |
| `start_offset` / `end_offset` | 文本偏移范围，可选 |
| `abstract` | 最小摘要（L1） |
| `section_type` | `heading` / `paragraph` / `page` / `section` |
| `created_at` | 创建时间 |

### 索引建议

```sql
CREATE INDEX idx_sections_document_id ON sections(document_id);
CREATE INDEX idx_sections_parent_section_id ON sections(parent_section_id);
CREATE INDEX idx_sections_document_ordinal ON sections(document_id, ordinal);
```

---

## 4.3 evidence_chunks

表示最终可检索、可引用的证据片段，是 `L3 Evidence` 的落地实体。

### 用途

- 作为检索主对象
- 作为 FTS5 索引源
- 作为最终 evidence 返回结果

### 建议字段

```sql
CREATE TABLE evidence_chunks (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  section_id TEXT,
  ordinal INTEGER NOT NULL,
  content TEXT NOT NULL,
  token_estimate INTEGER,
  start_line INTEGER,
  end_line INTEGER,
  start_offset INTEGER,
  end_offset INTEGER,
  content_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (document_id) REFERENCES documents(id),
  FOREIGN KEY (section_id) REFERENCES sections(id)
);
```

### 字段说明

| 字段 | 说明 |
|------|------|
| `id` | evidence 唯一标识 |
| `document_id` | 所属文档 |
| `section_id` | 所属 section，可空 |
| `ordinal` | 在文档中的证据顺序 |
| `content` | 证据正文 |
| `token_estimate` | 粗略 token 估算 |
| `start_line` / `end_line` | 行号范围 |
| `start_offset` / `end_offset` | 文本偏移 |
| `content_hash` | 内容 hash |
| `created_at` | 创建时间 |

### 索引建议

```sql
CREATE INDEX idx_evidence_document_id ON evidence_chunks(document_id);
CREATE INDEX idx_evidence_section_id ON evidence_chunks(section_id);
CREATE INDEX idx_evidence_document_ordinal ON evidence_chunks(document_id, ordinal);
CREATE INDEX idx_evidence_content_hash ON evidence_chunks(content_hash);
```

---

## 4.4 fts_evidence_chunks

这是 FTS5 虚拟表，用于全文检索。

### 用途

- 对 evidence content 建全文索引
- 支撑 `search` 主链

### 建议结构

```sql
CREATE VIRTUAL TABLE fts_evidence_chunks USING fts5(
  evidence_id UNINDEXED,
  document_id UNINDEXED,
  section_id UNINDEXED,
  title,
  content,
  tokenize = 'unicode61'
);
```

### 设计说明

- `evidence_id` 作为回表关联键
- `document_id` / `section_id` 不建立全文索引，仅做回传
- `title` 允许将 section 标题一并纳入全文检索
- `content` 为检索主体

### 同步建议

MVP 阶段不必做复杂触发器，可采用应用层同步：

- 写入 `evidence_chunks`
- 同步写入 `fts_evidence_chunks`

这样更直观，也更便于调试。

---

## 4.5 build_runs

记录一次构建过程，是状态和日志的核心支点之一。

### 用途

- 表达构建是否成功
- 记录统计信息
- 支撑 `status()`
- 支撑结果追踪与回溯

### 建议字段

```sql
CREATE TABLE build_runs (
  id TEXT PRIMARY KEY,
  source_spec_json TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,
  document_count INTEGER NOT NULL DEFAULT 0,
  section_count INTEGER NOT NULL DEFAULT 0,
  evidence_count INTEGER NOT NULL DEFAULT 0,
  parse_failed_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER,
  degraded INTEGER NOT NULL DEFAULT 0,
  error_summary TEXT,
  created_at TEXT NOT NULL
);
```

### 字段说明

| 字段 | 说明 |
|------|------|
| `id` | build run id |
| `source_spec_json` | 本次构建输入参数，JSON 字符串 |
| `started_at` / `finished_at` | 构建起止时间 |
| `status` | `running` / `success` / `failed` |
| `document_count` | 文档数 |
| `section_count` | section 数 |
| `evidence_count` | evidence 数 |
| `parse_failed_count` | 解析失败数 |
| `skipped_count` | 跳过数 |
| `duration_ms` | 构建耗时 |
| `degraded` | 是否处于降级状态 |
| `error_summary` | 错误摘要 |
| `created_at` | 创建时间 |

### 索引建议

```sql
CREATE INDEX idx_build_runs_status ON build_runs(status);
CREATE INDEX idx_build_runs_started_at ON build_runs(started_at);
```

---

## 5. 轻量 sources 表：是否要做

当前 MVP 文档里提到：

- `sources` 可以不作为强制表

这里给出结论：

### MVP 建议

**可以先不做独立 `sources` 表。**

原因：

- 当前只支持本地目录 / 文件
- SourceSpec 很简单
- 完全可以先放在 `build_runs.source_spec_json`

### 什么时候再做

当出现以下情况时，再引入 `sources` 表更合适：

- 同一个 source 需要多次 sync / build
- 需要 source 级状态管理
- 开始支持多个远程源
- 需要 source 级启停和配置管理

---

## 6. 当前推荐的最小关系模型

```text
build_runs
   └── documents
         └── sections
               └── evidence_chunks
                     └── fts_evidence_chunks
```

更准确地说：

- `documents.build_run_id` 指向最近一次构建来源
- `sections.document_id` 归属 document
- `evidence_chunks.document_id / section_id` 归属 document / section
- `fts_evidence_chunks.evidence_id` 归属 evidence

---

## 7. 当前 schema 对应的运行时能力

## 7.1 build

依赖：

- `documents`
- `sections`
- `evidence_chunks`
- `fts_evidence_chunks`
- `build_runs`

流程：

1. 创建 `build_runs`
2. 解析文档
3. 写入 `documents`
4. 写入 `sections`
5. 写入 `evidence_chunks`
6. 同步写入 `fts_evidence_chunks`
7. 更新 `build_runs` 状态

## 7.2 search

依赖：

- `fts_evidence_chunks`
- `evidence_chunks`
- `sections`
- `documents`

流程：

1. 用 FTS5 查 `fts_evidence_chunks`
2. 通过 `evidence_id` 回表到 `evidence_chunks`
3. 关联 `sections` / `documents`
4. 组装候选与 evidence 返回

## 7.3 status

依赖：

- `build_runs`
- 可选聚合 `documents / sections / evidence_chunks`

流程：

1. 找最近一次 build run
2. 读取状态、时间、错误摘要
3. 返回当前状态快照

---

## 8. 与未来扩展的兼容性

虽然本文只服务于 MVP / V1，但仍建议保留少量扩展余地。

## 8.1 向量能力

当前不进入 schema 主链，但未来可以追加：

- `embedding` 列
- `vec_evidence_chunks` 虚拟表

建议：

- 不现在建表
- 只在命名上保持可追加性

## 8.2 Source Mirror

未来如果支持远程源，可追加：

- `sources`
- `source_snapshots`

当前不必预建。

## 8.3 Knowledge Pack

当前只需：

- `.knowledge/manifest.json`

不需要额外数据库表。

---

## 9. 当前不建议进入 schema 的内容

为了避免过度设计，以下内容当前不建议入库：

- Router 规则表
- Query 模式配置表
- Prompt / context 组装表
- Skill 配置表
- 远程 source 生命周期表
- 复杂日志事件表
- 向量索引表

这些都可以在后续版本根据真实需求再加入。

---

## 10. 推荐的首版 SQLite 初始化顺序

建议初始化顺序：

1. `build_runs`
2. `documents`
3. `sections`
4. `evidence_chunks`
5. `fts_evidence_chunks`
6. 索引创建

理由：

- 先建普通表
- 再建 FTS5 表
- 最后统一建索引

---

## 11. 首版落地建议

如果按当前 schema 开始实现，建议顺序如下：

### Step 1

先实现：

- `documents`
- `sections`
- `evidence_chunks`
- `fts_evidence_chunks`

把 build / search 主链跑通。

### Step 2

再补：

- `build_runs`

完善 `status()` 和构建追踪。

### Step 3

最后再考虑是否引入：

- `sources`

如果当前实现发现 `source_spec_json` 已足够，就继续不加。

---

## 12. 最终建议

当前阶段，最合理的 schema 设计策略是：

- 对象少而清楚
- 主链优先
- 先支持 build / search / status
- 先把 `FTS5` 路线跑通
- 不把未来概念提前做成复杂表结构

一句话总结：

**首版 schema 的目标不是“为未来设计一切”，而是“为当前最小主链提供稳定支撑”。**
