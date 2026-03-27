# 飞书知识库数据构建与检索测试报告

## 一、项目架构概述
### 项目结构
```
knowledge-retrieval/                                                                                                             
  ├── packages/          # 核心包目录                                                                                              
  │   ├── cli/          # 命令行接口                                                                                               
  │   ├── core/         # 核心库（引擎）                                                                                           
  │   ├── mcp/          # MCP 服务器                                                                                               
  │   └── skill/        # AI 技能编排                                                                                              
  ├── fixtures/         # 测试数据                                                                                                 
  ├── docs/             # 文档                                                                                                     
  ├── scripts/          # 工具脚本                                                                                                 
  └── .knowledge/      # 生成的知识库（SQLite 数据库） 
```

### 工作流程
#### 构建流程：                                                                                                                       
  源 → 扫描 → 解析 → 编译 → 存储
  1. 源扫描 - 递归列出所有源项                                                                                                     
  2. 文档解析 - 提取内容                                                                                                           
  3. 编译 - 分割成章节和证据块                                                                                                     
  4. 存储 - 写入临时 SQLite 数据库                                                                                                 
  5. 索引 - 构建 FTS 索引                                                                                                          
  6. 嵌入 - 生成向量嵌入                                                                                                           
  7. 原子交换 - 用临时数据库替换主数据库                                                                                           
                                                                                                                                   
  #### 检索流程：                                                                                                                       
  查询 → 分类 → 计划 → 搜索 → 排序 → 结果                                                                                          
  1. 输入标准化 - 验证并规范化搜索输入                                                                                             
  2. 计划生成 - 确定最优检索策略                                                                                                   
  3. 策略执行 - FTS + 向量搜索组合                                                                                                 
  4. 排序 - 使用 FTS + 向量相似性评分                                                                                              
  5. 过滤 - 应用范围和预算约束                                                                                                     
  6. 结果格式化 - 返回结构化结果  

### 系统架构
```
                                                                                                                                 
  ┌─────────────────┐                                                                                                              
  │   CLI (kb)      │                                                                                                              
  │  @knowledge/cli │                                                                                                              
  └────────┬────────┘                                                                                                              
           │                                                                                                                       
  ┌────────▼────────┐                                                                                                              
  │   MCP Server    │                                                                                                              
  │ @knowledge/mcp  │                                                                                                              
  └────────┬────────┘                                                                                                              
           │                                                                                                                       
  ┌────────▼──────────┐                                                                                                            
  │  AI Skill         │                                                                                                            
  │ @knowledge/skill  │                                                                                                            
  └────────┬──────────┘                                                                                                            
           │                                                                                                                       
  ┌────────▼──────────────┐                                                                                                        
  │  Core Engine          │                                                                                                        
  │  @knowledge/core      │                                                                                                        
  │  ┌──────────────────┐ │                                                                                                        
  │  │ Storage (SQLite) │ │                                                                                                        
  │  └────────┬─────────┘ │                                                                                                        
  │           │           │                                                                                                        
  │  ┌────────▼──────────┐│                                                                                                        
  │  │ Source Management ││                                                                                                        
  │  │ (Local/Honghu/   ││                                                                                                         
  │  │ Feishu)          ││                                                                                                         
  │  └────────┬──────────┘│                                                                                                        
  │           │           │                                                                                                        
  │  ┌────────▼──────────┐│                                                                                                        
  │  │ Document Parsing  ││                                                                                                        
  │  │ (MD/PDF/Text)     ││                                                                                                        
  │  └────────┬──────────┘│                                                                                                        
  │           │           │                                                                                                        
  │  ┌────────▼──────────┐│                                                                                                        
  │  │ Compilation       ││                                                                                                        
  │  │ (Sections/Chunks) ││                                                                                                        
  │  └────────┬──────────┘│                                                                                                        
  │           │           │                                                                                                        
  │  ┌────────▼──────────┐│                                                                                                        
  │  │ Embedding         ││                                                                                                        
  │  │ (local or remote) ││                                                                                                        
  │  └────────┬──────────┘│                                                                                                        
  │           │           │                                                                                                        
  │  ┌────────▼──────────┐│                                                                                                        
  │  │ Retrieval         ││                                                                                                        
  │  │ (FTS + Vector)    ││                                                                                                        
  │  └───────────────────┘│                                                                                                        
  └───────────────────────┘   
```


## 二、知识库构建流程

```
1. 输入: 飞书知识空间 ID + 根节点 ID
   ↓
2. 递归遍历文档树，获取所有页面节点
   ↓
3. 拉取每个页面的最新内容（Block 格式）
   ↓
4. 解析 Block 为纯文本，按标题层级分段结构化
   ↓
5. 文本切块（按段落/章节）
   ↓
6. （可选）调用 Embedding API 生成向量
   ↓
7. 构建倒排索引 + 向量索引
   ↓
8. 保存索引文件到本地
```

构建完成后，可以通过 CLI 命令 `pnpm kb search <query>` 进行实时检索测试。

## 三、飞书知识库(Dive)接入流程

### 3.1 需要的权限

| 权限类型 | 权限 scope | 说明 |
|----------|-----------|------|
| 日历权限 | `calendar:readonly` | （可选）访问日历信息 |
| 文档权限 | `drive:readonly` | 读取云文档内容 |
| 知识库权限 | `wiki:readonly` | 访问知识空间、获取文档树 |

获取凭证：
- `app_id` / `app_secret`: 在飞书开发者后台创建应用获取
- `app_ticket`: 应用启用后系统推送
- 短期 `access_token`: 通过 app_id + app_secret 换取，有效期 2 小时

### 3.2 核心接口说明

| 接口 | 方法 | 作用 |
|------|------|------|
| `https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal` | POST | 获取租户 access_token |
| `https://open.feishu.cn/open-apis/wiki/v2/spaces/{spaceID}/nodes` | GET | 获取知识空间节点子节点，遍历文档树 |
| `https://open.feishu.cn/open-apis/docx/v1/documents/{docID}/raw_content` | GET | 获取文档原始 Markdown 内容 |

### 3.3 Dive 文档解析要点

- 当前实现直接使用 `raw_content` API，已返回 Markdown 格式，无需手动拼接 Block
- 保留标题层级信息，用于构建结构化检索

## 三、详细接入流程与接口说明

### 3.4 配置参数

#### 飞书知识库（`feishu` 类型）
```typescript
{
  type: "feishu";
  spaceId: string;          // 知识空间 ID
  startNodeToken?: string;  // 起始根节点 ID（可选，不填则遍历整个空间）
  appId?: string;          // 飞书应用 ID（可选，优先从环境变量 FEISHU_APP_ID 读取）
  appSecret?: string;      // 飞书应用密钥（可选，优先从环境变量 FEISHU_APP_SECRET 读取）
}
```

#### 飞书云文档（`feishu_drive` 类型）
```typescript
{
  type: "feishu_drive";
  folderToken?: string;    // 文件夹 token（可选，不填则扫描根目录）
  appId?: string;          // 飞书应用 ID（可选）
  appSecret?: string;      // 飞书应用密钥（可选）
}
```

### 3.5 认证流程

Wiki 和 Drive 使用相同的租户令牌获取方式：

接口： `POST https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal`

请求体：
```json
{
  "app_id": "<your-app-id>",
  "app_secret": "<your-app-secret>"
}
```

响应：
```json
{
  "code": 0,
  "msg": "ok",
  "tenant_access_token": "<token>"
}
```

代码位置：`packages/core/src/source/feishu-source.ts:66-80`

---

## 3.6 飞书知识库（Wiki）接入流程详情

### 整体构建流程

```
1. 获取租户访问凭证 (tenant_access_token)
   ↓
2. 从起始节点开始，BFS 递归遍历所有节点
   ↓
3. 只收集 obj_type = "doc" 或 "docx" 的文档
   ↓
4. 逐个拉取每个文档的 raw_content
   ↓
5. 返回结构化的 RemoteSourceItem 数组
```

### 接口说明

| 接口 | 方法 | 参数 | 作用 | 代码位置 |
|------|------|------|------|---------|
| `https://open.feishu.cn/open-apis/wiki/v2/spaces/{spaceId}/nodes` | GET | - `page_size`: 50 (固定)<br>- `parent_node_token`: 父节点 token (不传则列出空间根节点) | 获取知识空间节点的子节点，用于遍历文档树 | `packages/core/src/source/feishu-source.ts:82-98` |
| `https://open.feishu.cn/open-apis/docx/v1/documents/{documentId}/raw_content` | GET | - `documentId`: 文档 ID | 获取文档原始内容（已转换为 Markdown 格式）<br>错误处理：403 权限错误返回空字符串跳过，其他非 0 code 抛出异常 | `packages/core/src/source/feishu-source.ts:130-145` |

**遍历方式：BFS 广度优先搜索**
- 队列中保存 `{ parentToken, pathPrefix }`
- 遇到有子节点的节点，将其加入队列继续遍历
- 只保留 `doc` / `docx` 类型文档到结果集
- 路径格式：`父路径/节点标题`

---

## 3.7 飞书云文档（Drive）接入流程详情

### 整体构建流程

```
1. 获取租户访问凭证 (tenant_access_token)
   ↓
2. 从指定文件夹（默认根目录）开始，BFS 递归遍历
   ↓
3. 自动处理分页，收集所有文件
   ↓
4. 只收集 type = "doc" / "docx" 的文档，遇到 folder 递归进入
   ↓
5. 逐个拉取文档 raw_content
   ↓
6. 返回结构化的 RemoteSourceItem 数组
```

### 接口说明

| 接口 | 方法 | 参数 | 作用 | 代码位置 |
|------|------|------|------|---------|
| `https://open.feishu.cn/open-apis/drive/v1/files` | GET | - `page_size`: 50<br>- `folder_token`: 文件夹 token (不传表示根目录)<br>- `page_token`: 分页令牌 | 列出文件夹下的文件，自动分页：如果 `has_more = true`，继续请求下一页直到获取完所有文件 | `packages/core/src/source/feishu-drive-source.ts:86-117` |
| `https://open.feishu.cn/open-apis/docx/v1/documents/{documentId}/raw_content` | GET | - `documentId`: 文档 ID | 获取文档原始内容（已转换为 Markdown 格式），与 Wiki 共享同一个 API | `packages/core/src/source/feishu-drive-source.ts:144-159` |

**遍历方式：BFS 广度优先搜索**
- 队列保存待处理的文件夹 token
- 遍历文件时：如果是 `doc`/`docx` 加入结果集，如果是 `folder` 加入队列

---

### 3.8 文档解析说明

当前实现中：

1. 无需手动解析 Block：飞书 `raw_content` API 已经返回解析好的 Markdown 格式，不需要自己递归处理 Block 结构

2. 标题层级自动保留：原始内容中已经保留了 `# 标题` 的 Markdown 格式，后续由通用 Markdown 解析器提取章节结构

3. 结果封装：每个文档封装为 `RemoteSourceItem`，包含：
   - `path`: 文档路径（Wiki 保持层级路径，Drive 使用 `feishu-drive://token/name` 格式）
   - `contentType`: 固定为 `"markdown"`
   - `fileSize`: UTF-8 字节大小
   - `hash`: SHA256 哈希
   - `updatedAt`: 更新时间
   - `textContent`: 完整文本内容
   - `remoteId`: 飞书节点 token

### 3.9 主要差异对比

| 对比项 | 飞书 Wiki (feishu) | 飞书 Drive (feishu_drive) |
|--------|-------------------|--------------------------|
| API 入口 | `wiki/v2/spaces/{space}/nodes` | `drive/v1/files` |
| 遍历起点 | 知识空间 + 起始节点 | 文件夹（支持根目录） |
| 组织形式 | 树形层级结构 | 文件夹层级结构 |
| 文档筛选 | 只收集 `doc`/`docx` | 只收集 `doc`/`docx` |
| 内容获取 | `docx/v1/documents/{}/raw_content` | 相同 API |
| 路径格式 | 保持层级关系 `A/B/C` | `feishu-drive://token/name` |

### 3.10 使用示例

#### CLI 构建飞书知识库
```bash
pnpm kb build --source-type feishu --space-id <space-id> --start-node-token <node-id>
```

#### CLI 构建飞书云文档
```bash
pnpm kb build --source-type feishu_drive --folder-token <folder-token>
```

#### 环境变量配置（.env）
```env
FEISHU_APP_ID=your_app_id
FEISHU_APP_SECRET=your_app_secret
```

## 四、测试知识库信息

### 4.1 数据源信息

| 项目 | 信息 |
|------|------|
| 数据源类型 | 飞书知识库 (`feishu`) |
| 知识空间 ID | `7520102448661364740` |
| 起始根节点 ID | `RnWYwpqBliXT2EkkUbGc94nXnpe` |
| 构建时间 | 2026-03-26 |

### 4.2 数据集统计

使用 `pnpm kb status` 查看构建结果：

```
> pnpm kb status
状态: success | 文档 137 | 章节 139 | 证据块 262
最近构建: 2026-03-26T08:03:27.043Z
```

详细统计信息：

| 指标 | 数值 |
|------|------|
| 文档总数 | 137 |
| 章节数 | 139 |
| 证据块总数 | 262 |
| 构建耗时 | 97.4 秒 |
| 解析失败文档数 | 0 |
| 跳过文档数 | 0 |
| 构建状态 | success |

### 4.3 测试集信息

测试集：`fixtures/tests-feishu/test-query.json`，共 20 个测试用例，覆盖团队管理各场景问题。

评测指标说明：
- 路径命中率: 期望文档出现在 TOP-K 中的比例
- MRR (Mean Reciprocal Rank): 平均倒数排名，衡量排序质量
- 关键词覆盖率: 期望关键词出现在证据块中的比例

---

### 4.1 无向量构建（仅关键词检索）

测试结果 (TOP_K=12):

| 指标 | 值 |
|------|-----|
| 测试用例总数 | 20 |
| Top-12 路径命中率 | 45.00% (9/20) |
| MRR | 45.00% |
| 关键词覆盖率 | 46.15% (30/65) |
| 平均检索耗时 | 362.6ms |

分析：
- 仅关键词检索只能匹配字面相似度，对于语义相关问题召回率较低
- 适合精确关键词查询，但对语义理解类问题表现不佳

---

### 4.2 有向量构建（混合检索 + aliyun/text-embedding-v4）

开启向量索引后，采用关键词+语义混合检索，测试结果如下：

| TOP_K | 路径命中率 | MRR | 关键词覆盖率 | 平均耗时 |
|-------|-----------|-----|-------------|---------|
| TOP_K=12 | 100.00% (20/20) | 100.00% | 100.00% (65/65) | 1490.4ms |
| TOP_K=3 | 95.00% (19/20) | 95.00% | 98.46% (64/65) | 1604.0ms |
| TOP_K=1 | 65.00% (13/20) | 65.00% | 69.23% (45/65) | 2216.4ms |

详细结果 TOP_K=12 (有向量)

| ID | 查询 | 结果 |
|----|------|------|
| feishu_001 | 费用报销申请单据的默认使用日期是多久，最多可以延期几次？ | ✓ |
| feishu_002 | IoT项目提测时冒烟用例的责任人如何划分？ | ✓ |
| feishu_003 | 云端性能测试中，什么情况下需要进行性能测试？ | ✓ |
| feishu_004 | 云端接口测试培训中，HTTP状态码500代表什么？ | ✓ |
| feishu_005 | metersphere工具在云端测试中主要用于什么？ | ✓ |
| feishu_006 | TCL Home APP兼容性测试中BUG的P0级定义是什么？ | ✓ |
| feishu_007 | 虚拟设备创建实践中，用户登录接口的请求域名是什么？ | ✓ |
| feishu_008 | RN页面点检机制中，平台导入的单品需要比对哪些内容？ | ✓ |
| feishu_009 | 产测流程中，家用空调产测模式下模组默认连接的路由器SSID和密码是什么？ | ✓ |
| feishu_010 | 云端测试中日志查询平台的测试预发环境地址是什么？ | ✓ |
| feishu_011 | MCU模拟器需要增加哪些新需求？ | ✓ |
| feishu_012 | 云端接口测试做前置工作时需要学习哪些核心工具？ | ✓ |
| feishu_013 | IoT单品项目Alpha阶段的软件释放标准中，S级复杂度项目允许的A类问题数上限是多少？ | ✓ |
| feishu_014 | 全场景可见可说项目的需求背景是什么？ | ✓ |
| feishu_015 | 国内IoT项目测试checklist中，设备配网模式下不操作需要检查什么？ | ✓ |
| feishu_016 | 云端性能测试中摸底测试的目的是什么？ | ✓ |
| feishu_017 | 埋点测试的前置准备需要做哪些事情？ | ✓ |
| feishu_018 | 多联机网关注册及导入的步骤有哪些？ | ✓ |
| feishu_019 | 基于appium的IOS UI自动化操作需要使用哪些软件？ | ✓ |
| feishu_020 | 模拟物模型全量上报方案的设计目标是什么？ | ✓ |

结论：
- 向量 + 关键词混合检索大幅提升召回质量
- 在 TOP_K=12 下100%命中所有测试用例
- 即使在 TOP_K=3 严格条件下，仍然保持 95% 命中率

## 五、总结

1. 向量嵌入带来巨大提升：相比纯关键词检索，加入 `text-embedding-v4` 向量后，Top-12 命中率从 45% → 100%，提升非常显著

2. 混合检索架构有效：关键词匹配保证精确词匹配，语义向量保证语义理解，两者结合效果最佳

3. 工程可用性：
   - 平均检索耗时在 1.5s 以内（含向量计算），可满足交互式场景
   - 飞书 API 拉取稳定，递归构建流程可靠
   - 权限模型清晰，接入流程不复杂

4. 推荐配置：生产环境使用 `TOP_K=5~12` 可以兼顾召回率和上下文窗口大小，获得最佳效果。

---

*测试时间: 2026-03-26*
*向量模型: aliyun/text-embedding-v4*


### 测试结果汇总

| Case ID | Query 概要 | 最终结果 | 定稿轮 | 关键词覆盖率 |
|---------|------------|----------|--------|--------------|
| feishu_001 | 费用报销默认使用日期、最多延期几次 | ✅ 通过 | 首轮 | 3/3 (100%) |
| feishu_002 | IoT项目提测时冒烟用例责任人划分 | ✅ 通过（多轮） | 第四轮 | 3/3 (100%) |
| feishu_003 | 云端性能测试什么情况下需要做 | ✅ 通过 | 首轮 | 3/3 (100%) |
| feishu_004 | HTTP状态码500代表什么 | ✅ 通过（多轮） | 二轮 | 3/3 (100%) |
| feishu_005 | metersphere工具在云端测试中用途 | ✅ 通过 | 首轮 | 3/3 (100%) |
| feishu_006 | TCL Home APP兼容性测试BUG的P0级定义 | ✅ 通过（多轮） | 二轮 | 3/3 (100%) |
| feishu_007 | 虚拟设备创建实践中用户登录接口请求域名 | ✅ 通过 | 首轮 | 3/3 (100%) |
| feishu_008 | RN页面点检机制中平台导入单品需要比对哪些内容 | ✅ 通过 | 首轮 | 3/3 (100%) |
| feishu_009 | 家用空调产测模式下模组默认路由器SSID和密码 | ✅ 通过 | 首轮 | 3/3 (100%) |
| feishu_010 | 云端测试中日志查询平台测试预发环境地址 | ✅ 通过（多轮） | 二轮 | 2/2 (100%) |

总体通过率：10/10 = 100%（以允许多轮检索为评测口径）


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