# 知识检索做成 Skill 的思考

这个想法方向是对的，但有一些关键的取舍需要想清楚。下面从**可行性**、**优缺点**和**补充建议**三个维度来分析。

---

## 可行性分析

从架构分析来看，OpenClaw 的知识检索体系有大量可复用的设计模式，但代码本身和 OpenClaw 运行时深度耦合。

### 能直接复用的（设计模式/算法）

- 混合检索的加权融合策略（`hybrid.ts` 的 vectorWeight/textWeight 合并逻辑）
- MMR 多样性重排算法（`mmr.ts` 是纯函数，零依赖）
- 时间衰减模型（`temporal-decay.ts` 的指数衰减）
- BM25 rank 转 score 的归一化（`bm25RankToScore`）
- Markdown 分块策略（`chunkMarkdown` 的滑动窗口 + 行号映射）
- 查询预处理（停用词过滤、关键词提取、CJK 规范化）
- 渐进降级思路（embedding 不可用 → FTS-only → 结构化错误）

### 不能直接复用的（强耦合）

- MemoryIndexManager 依赖 OpenClaw 的 config 体系、agent scope、session 管理
- QmdMemoryManager 依赖 QMD CLI 工具和 McPorter MCP 桥接
- Embedding provider 创建依赖 OpenClaw 的 config 解析和 API key 管理
- 同步管线依赖 OpenClaw 的 watcher 和 session listener 基础设施
- Tool 注册依赖 OpenClawPluginApi

**结论：** “吸取架构”是对的，“直接封装现有代码”不现实，需要重新实现一个精简版。

---

## 优缺点分析

### 做成 Skill 的优点

- **跨平台天然可移植** — Skill 本质是 Markdown 指令 + 脚本，任何支持 tool-use 的 agent 都能用
- **零编译依赖** — 不需要 TypeScript 构建链，脚本直接执行
- **用户可定制** — 修改 SKILL.md 就能调整检索行为，不需要改代码
- **快速验证** — 在 OpenClaw 上跑通后，迁移到 Cursor/Claude Code/其他 agent 只需调整 tool 调用格式

### 做成 Skill 的缺点

- **性能瓶颈** — 每次检索都要启动脚本进程，没有常驻的数据库连接和向量索引缓存。OpenClaw 内置方案用 INDEX_CACHE（进程内 Map）缓存 manager 实例，skill 做不到
- **状态管理困难** — Skill 是无状态的，但知识库需要持久化索引。要么每次重建（慢），要么依赖外部存储（增加复杂度）
- **Embedding 调用成本** — 每次 ingest 都要调 embedding API，skill 没有内置的批量处理和增量更新机制
- **搜索质量上限** — 纯脚本很难实现 OpenClaw 那样的 sqlite-vec 向量搜索 + FTS5 混合检索 + MMR 重排的完整管线
- **数据源构建复杂** — “线上接口获取数据源”意味着要处理认证、分页、格式转换、增量同步，这些逻辑放在 skill 脚本里会很臃肿

### 做成 Skill 的根本矛盾

Skill 的设计哲学是“轻量指令 + 外部工具”，但知识检索是一个需要**常驻进程、持久化存储、增量更新**的重型服务，两者有本质冲突。

---

## 建议：分层架构，Skill 做编排，独立服务做重活

```
┌──────────────────────────────────────────────┐
│          Skill Layer (可移植)                  │
│  SKILL.md — 定义检索工作流和用户交互           │
│  scripts/query.sh — 调用检索服务的薄壳脚本     │
├──────────────────────────────────────────────┤
│       Retrieval Service (独立进程)             │
│  可选形态：                                    │
│  ├─ MCP Server（最佳跨平台方案）               │
│  ├─ HTTP API（通用但需要端口管理）              │
│  └─ CLI Tool（最简单但无缓存）                 │
├──────────────────────────────────────────────┤
│       Core Library (纯逻辑，零框架依赖)        │
│  chunking / embedding / hybrid-search / mmr   │
│  storage (SQLite+sqlite-vec+FTS5)             │
│  ingest (local files / HTTP fetch)            │
└──────────────────────────────────────────────┘
```

### 为什么推荐 MCP Server 作为中间层

- OpenClaw 已经原生支持 MCP（QMD 就是通过 McPorter MCP 桥接调用的）
- Claude Desktop、Cursor、Windsurf、Cline 等主流 agent 环境都支持 MCP
- MCP Server 是常驻进程，可以保持数据库连接和索引缓存
- 一次实现，所有支持 MCP 的 agent 都能用
- Skill 层只需要知道怎么调 MCP tool，迁移成本极低

---

## 具体方案

### Core Library 从 OpenClaw 吸取的设计

| 模块 | 来源 | 精简方式 |
| ---- | ---- | -------- |
| 分块 | chunkMarkdown | 保留滑动窗口 + 行号映射，加上按标题的语义分块 |
| 混合检索 | hybrid.ts | 保留加权融合，简化配置 |
| MMR | mmr.ts | 几乎可以原样复用（纯函数） |
| 存储 | sqlite-vec + FTS5 | 保留，这是最轻量的本地向量方案 |
| Embedding | embeddings.ts | 只保留 Ollama + OpenAI 两个 provider，去掉 auto-select 复杂度 |
| 降级 | 整体设计 | 保留 embedding 不可用 → FTS-only 的降级路径 |
| 查询扩展 | query-expansion.ts | 保留关键词提取，去掉 LLM 扩展（可选加回） |

### 去掉的复杂度

- QMD 外部引擎集成
- Session 文件监听和 delta 同步
- Agent scope 和 channel 权限控制
- 多模态 embedding
- 批量 embedding 的 OpenAI/Gemini batch API

### 数据源构建的设计

```ts
// 本地数据源
interface LocalSource {
  type: "local";
  paths: string[];   // 文件/目录路径
  glob?: string;     // 文件过滤（"**/*.md"）
  watch?: boolean;   // 是否监听变化
}

// 线上数据源
interface RemoteSource {
  type: "remote";
  provider: "github" | "notion" | "confluence" | "url";
  config: Record<string, unknown>;  // provider 特定配置
  syncInterval?: string;  // "1h" / "daily"
}

// 统一 ingest 接口
async function ingest(source: LocalSource | RemoteSource): Promise<IngestResult>;
```

- 本地源：直接读文件分块
- 远程源：先 fetch 到本地缓存，再走同一管线
- 增量更新：通过 content hash 判断（复用 OpenClaw 的 `hashText` 思路）

---

## 实施路径建议

1. **先做 CLI Tool** — 验证核心逻辑（分块 → embedding → 存储 → 检索），在 OpenClaw 里用 skill + `scripts/` 调用
2. **核心逻辑稳定后** — 包装成 MCP Server，同时在 OpenClaw 和其他 agent 环境测试
3. **最后补充** — 远程数据源支持和增量同步

这样既能快速在 OpenClaw 上验证，又不会被 skill 的无状态限制卡住，还能平滑迁移到其他平台。

---

如果这个方向可以，下一步可以开始搭建 core library 的骨架。
