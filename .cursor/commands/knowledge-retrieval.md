# knowledge-retrieval

使用 `knowledge-retrieval` MCP 处理本仓库中的知识问答、文档检索、方案说明、CLI 用法、模块职责说明等问题。

## 适用场景

- 查询设计文档、方案、架构说明
- 查询 CLI 命令、参数、用法
- 查询模块职责、包边界、某部分负责什么
- 基于知识库结果继续做二轮探索

## 可用工具

### `knowledge_search`

默认主入口，用于知识检索。

优先使用结构化参数：

```json
{
  "query": "用户问题或重写后的检索语句",
  "scope": {
    "paths": ["docs/"],
    "tags": ["design"],
    "docTypes": ["markdown"]
  },
  "execution": {
    "mode": "read",
    "strategy": "structure_first",
    "entryLayer": "L1"
  },
  "budget": {
    "maxCandidates": 8,
    "maxEvidenceChunks": 12
  },
  "verbose": false
}
```

参数说明：

- `query`：必填，最终检索语句
- `scope`：收窄知识域，支持 `paths / tags / docTypes`
  - 作用对象是已构建索引中的文档元数据，不是实时文件系统扫描
  - `scope.paths` 用于按文档来源路径范围过滤已索引文档
  - `scope.paths` 支持工作区相对路径前缀，如 `docs/`、`packages/core/`
  - 也支持绝对路径前缀
  - `scope.tags` 用于按标签过滤
  - `scope.docTypes` 用于按文档类型过滤
- `execution`：检索偏好，支持 `mode / strategy / entryLayer`
- `budget`：控制候选与证据规模
- `verbose`：只控制返回裁剪，不属于检索策略本体

兼容参数：

- `topK`
- `strategy`
- `entryLayer`

除兼容场景外，优先使用 `scope / execution / budget`。

返回结果重点关注：

- `query`
- `strategy`
- `meta`
  - `compact`
  - `requestedTopK`
  - `returnedCandidates`
  - `returnedEvidence`
  - `entryLayer`
  - `degraded`
  - `scopeApplied`
- `candidates`
- `evidence`

使用建议：

- 用 `meta.entryLayer` 判断本轮实际从哪层进入
- 用 `meta.scopeApplied` 判断 scope 是否真的生效
- 用 `meta.degraded` 判断当前结果是否可能退化
- 用 `returnedCandidates / returnedEvidence` 判断是否需要继续二轮探索

### `knowledge_status`

用于确认：

- 索引是否存在
- 最近构建是否成功
- 当前是否适合直接检索

### `knowledge_build`

用于构建或重建知识库。

仅在以下情况使用：

- 用户明确要求构建或重建
- 当前没有索引，且用户希望先建立知识库
- 用户要求把新目录或新文件纳入索引

参数：

- `source`
- `include`
- `exclude`

## 推荐流程

1. 判断问题是否属于知识问答场景。
2. 默认优先调用 `knowledge_search`。
3. 必要时先做 query rewrite、术语归一化、scope 收窄。
4. 根据问题类型设置 `mode / strategy / entryLayer`。
5. 读取 `meta / candidates / evidence`，判断结果是否足够。
6. 若首轮结果不足，再决定是否二轮探索。
7. 若怀疑索引不存在、构建失败、结果明显异常，再调用 `knowledge_status`。
8. 只有在用户确认或场景明确需要时，才调用 `knowledge_build`。

## 状态分支判断

以下情况优先考虑先查 `knowledge_status`：

- 多次检索无结果，且 query 已较明确
- 结果明显异常，怀疑索引未构建或构建失败
- 用户明确询问“知识库是否已构建”“当前索引状态如何”

以下情况才考虑 `knowledge_build`：

- `knowledge_status` 显示 `lastBuildStatus` 为 `idle` 或 `failed`
- 用户明确要求重建
- 需要把指定目录或文件纳入索引

## 检索策略默认建议

- 结构定位型问题：
  - `mode: "map"`
  - `strategy: "structure_first"`
  - `entryLayer: "L0"` 或 `L1`
- 说明阅读型问题：
  - `mode: "read"`
  - `strategy: "structure_first"`
  - `entryLayer: "L1"`
- 事实定位型问题：
  - `mode: "lookup"`
  - `strategy: "evidence_first"`
  - `entryLayer: "L3"`
- 探索展开型问题：
  - `mode: "explore"`
  - 适当放大 `budget`

## 结果处理要求

- 不要把 MCP 原始返回直接抛给用户
- 先区分候选与证据
- 先回答用户真正关心的问题
- 用证据支撑结论
- 只有首轮结果不足时才继续二轮探索

## 禁止事项

- 不要跳过 `knowledge-retrieval` 自行编造知识库结果
- 不要把 `verbose` 当成检索策略参数
- 不要在用户没要求时擅自执行 `knowledge_build`
