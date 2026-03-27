import { Command } from "commander";
import { existsSync, readFileSync, statSync, mkdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  buildKnowledge,
  createLogger,
  explain,
  getKnowledgeStatus,
  KnowledgeStorage,
  normalizeSearchInput,
  search,
} from "@knowledge/core";
import type {
  EntryLayer,
  ExecutionMode,
  RetrievalStrategy,
  SearchInput,
  SourceSpec,
} from "@knowledge/core";

function collect(value: string, prev: string[]): string[] {
  return prev.concat([value]);
}

function knowledgeDir(cwd: string): string {
  return join(cwd, ".knowledge");
}

function dbPath(cwd: string): string {
  return join(knowledgeDir(cwd), "db.sqlite");
}

function openStorage(cwd: string): KnowledgeStorage {
  mkdirSync(knowledgeDir(cwd), { recursive: true });
  return new KnowledgeStorage(dbPath(cwd));
}

function summarizeHitPaths(items: Array<{ path: string }>): string[] {
  return Array.from(new Set(items.map((item) => item.path))).slice(0, 5);
}

type CliRetrievalOptions = {
  strategy?: string;
  mode?: string;
  entryLayer?: string;
  /** 映射到 SearchInput.planHints.rewrittenQuery，用于调试时覆盖 FTS 使用的检索词 */
  rewrite?: string;
};

type SearchCommandOptions = {
  json?: boolean;
  topK: string;
} & CliRetrievalOptions;

type ExplainCommandOptions = {
  json?: boolean;
  topK: string;
} & CliRetrievalOptions;

type SearchCommandDeps = {
  cwd?: string;
  stdout?: (message: string) => void;
  stderr?: (message: string) => void;
};

const EXECUTION_MODES: ExecutionMode[] = ["map", "lookup", "read", "explore"];
const ENTRY_LAYERS: EntryLayer[] = ["L0", "L1", "L3"];

/**
 * 从 CLI 选项构造 Core SearchInput；校验失败时写 stderr 并返回 null。
 */
export function buildCliSearchInput(
  query: string,
  topK: number,
  opts: CliRetrievalOptions,
  stderr: (message: string) => void,
): SearchInput | null {
  let strategy: RetrievalStrategy | undefined;
  if (opts.strategy) {
    if (
      opts.strategy !== "structure_first" &&
      opts.strategy !== "evidence_first"
    ) {
      stderr("--strategy 须为 structure_first 或 evidence_first");
      return null;
    }
    strategy = opts.strategy;
  }

  let mode: ExecutionMode | undefined;
  if (opts.mode) {
    if (!EXECUTION_MODES.includes(opts.mode as ExecutionMode)) {
      stderr("--mode 须为 map、lookup、read 或 explore");
      return null;
    }
    mode = opts.mode as ExecutionMode;
  }

  let entryLayer: EntryLayer | undefined;
  if (opts.entryLayer) {
    if (!ENTRY_LAYERS.includes(opts.entryLayer as EntryLayer)) {
      stderr("--entry-layer 须为 L0、L1 或 L3");
      return null;
    }
    entryLayer = opts.entryLayer as EntryLayer;
  }

  const input: SearchInput = {
    query,
    budget: {
      maxCandidates: topK,
      maxEvidenceChunks: topK,
    },
  };

  if (mode !== undefined || strategy !== undefined || entryLayer !== undefined) {
    input.execution = {};
    if (mode !== undefined) {
      input.execution.mode = mode;
    }
    if (strategy !== undefined) {
      input.execution.strategy = strategy;
    }
    if (entryLayer !== undefined) {
      input.execution.entryLayer = entryLayer;
    }
  }

  const rewrittenQuery = opts.rewrite?.trim();
  if (rewrittenQuery) {
    input.planHints = { rewrittenQuery };
  }

  return input;
}

export async function runSearchCommand(
  queryParts: string[],
  opts: SearchCommandOptions,
  deps?: SearchCommandDeps,
): Promise<void> {
  const query = queryParts.join(" ").trim();
  const stdout = deps?.stdout ?? ((message: string) => console.log(message));
  const stderr = deps?.stderr ?? ((message: string) => console.error(message));

  if (!query) {
    stderr("请提供检索语句");
    process.exitCode = 1;
    return;
  }

  const cwd = deps?.cwd ?? process.cwd();
  // --json 时禁止向 stdout 打日志，便于评测脚本整段解析 JSON
  const logger = createLogger({
    rootDir: cwd,
    console: !opts.json,
    context: { caller: "cli" },
  });
  const storage = openStorage(cwd);
  await storage.initSchema();

  const topK = Math.max(1, parseInt(opts.topK, 10) || 10);
  const searchInput = buildCliSearchInput(query, topK, opts, stderr);
  if (!searchInput) {
    process.exitCode = 1;
    storage.close();
    return;
  }

  const outputMode = opts.json ? "json" : "text";
  const normalizedInput = normalizeSearchInput(searchInput);
  const startedAt = new Date().toISOString();
  const started = Date.now();

  logger.logEvent("search_started", {
    query: normalizedInput.query,
    topK,
    strategy: normalizedInput.strategy,
    mode: normalizedInput.mode,
    entryLayer: normalizedInput.entryLayer,
    outputMode,
  });

  try {
    const result = await search(searchInput, storage);

    // document 使用文件名，与 scripts/eval_regression.py basename 判分一致
    const jsonOut = {
      query: result.query,
      strategy: result.strategy,
      meta: result.meta,
      plan: result.plan,
      candidates: result.candidates.map((c) => ({
        document: basename(c.path),
        path: c.path,
        title: c.title,
        section: c.section ?? "",
        content: c.content,
        score: c.score,
        source: c.source ?? "",
      })),
      evidence: result.evidence.map((e) => ({
        document: basename(e.path),
        path: e.path,
        section: e.section ?? "",
        content: e.content,
        source: e.source ?? "",
      })),
    };
    const durationMs = Date.now() - started;
    const finishedAt = new Date().toISOString();
    const hasResult = jsonOut.candidates.length > 0 || jsonOut.evidence.length > 0;
    const hitPaths = summarizeHitPaths([...jsonOut.candidates, ...jsonOut.evidence]);

    logger.logEvent("search_finished", {
      query: result.query,
      strategy: result.strategy,
      candidateCount: jsonOut.candidates.length,
      evidenceCount: jsonOut.evidence.length,
      hasResult,
      hitPaths,
      durationMs,
    });
    if (!hasResult) {
      logger.logEvent("search_no_result", {
        query: result.query,
        strategy: result.strategy,
        topK,
        durationMs,
      });
    }
    logger.writeManifestSnapshot({
      lastSearch: {
        caller: "cli",
        query: result.query,
        strategy: result.strategy,
        topK,
        outputMode,
        startedAt,
        finishedAt,
        durationMs,
        hasResult,
        candidateCount: jsonOut.candidates.length,
        evidenceCount: jsonOut.evidence.length,
        hitPaths,
      },
    });

    if (opts.json) {
      stdout(JSON.stringify(jsonOut));
    } else {
      const metaLine = result.meta
        ? ` | 入口层: ${result.meta.entryLayer}${result.meta.scopeApplied ? " | 已应用 scope" : ""}`
        : "";
      stdout(`策略: ${result.strategy} | 查询: ${query}${metaLine}\n`);
      for (let i = 0; i < jsonOut.candidates.length; i++) {
        const c = jsonOut.candidates[i]!;
        stdout(`--- #${i + 1} ${c.title} ---`);
        if (c.section) stdout(`章节: ${c.section}`);
        stdout(c.content.slice(0, 500) + (c.content.length > 500 ? "…" : ""));
        stdout("");
      }
      if (jsonOut.evidence.length > jsonOut.candidates.length) {
        stdout("… 更多证据见 --json");
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.logEvent("unexpected_error", {
      query,
      topK,
      strategy: normalizedInput.strategy,
      outputMode,
      error: message.slice(0, 500),
      durationMs: Date.now() - started,
    });
    logger.logError("检索失败", { error: message });
    process.exitCode = 1;
  } finally {
    storage.close();
  }
}

type ExplainCommandDeps = SearchCommandDeps;

export async function runExplainCommand(
  queryParts: string[],
  opts: ExplainCommandOptions,
  deps?: ExplainCommandDeps,
): Promise<void> {
  const query = queryParts.join(" ").trim();
  const stdout = deps?.stdout ?? ((message: string) => console.log(message));
  const stderr = deps?.stderr ?? ((message: string) => console.error(message));

  if (!query) {
    stderr("请提供检索语句");
    process.exitCode = 1;
    return;
  }

  const cwd = deps?.cwd ?? process.cwd();
  const logger = createLogger({
    rootDir: cwd,
    console: !opts.json,
    context: { caller: "cli" },
  });
  const storage = openStorage(cwd);
  await storage.initSchema();

  const topK = Math.max(1, parseInt(opts.topK, 10) || 10);
  const searchInput = buildCliSearchInput(query, topK, opts, stderr);
  if (!searchInput) {
    process.exitCode = 1;
    storage.close();
    return;
  }

  const normalizedInput = normalizeSearchInput(searchInput);
  const outputMode = opts.json ? "json" : "text";
  const started = Date.now();

  logger.logEvent("explain_started", {
    query: normalizedInput.query,
    topK,
    strategy: normalizedInput.strategy,
    mode: normalizedInput.mode,
    entryLayer: normalizedInput.entryLayer,
    outputMode,
  });

  try {
    const { plan, trace, result } = await explain(searchInput, storage, "cli");
    const jsonOut = {
      plan,
      trace,
      query: result.query,
      strategy: result.strategy,
      meta: result.meta,
      candidates: result.candidates.map((c) => ({
        document: basename(c.path),
        path: c.path,
        title: c.title,
        section: c.section ?? "",
        content: c.content,
        score: c.score,
        source: c.source ?? "",
      })),
      evidence: result.evidence.map((e) => ({
        document: basename(e.path),
        path: e.path,
        section: e.section ?? "",
        content: e.content,
        source: e.source ?? "",
      })),
    };

    const durationMs = Date.now() - started;
    logger.logEvent("explain_finished", {
      query: result.query,
      strategy: result.strategy,
      durationMs,
      traceSteps: trace.steps.length,
      candidateCount: jsonOut.candidates.length,
      evidenceCount: jsonOut.evidence.length,
    });

    if (opts.json) {
      stdout(JSON.stringify(jsonOut));
    } else {
      stdout(`explain | 查询: ${query}`);
      stdout(
        `计划: mode=${plan.intent.mode} | strategy=${plan.execution.strategy} | entryLayer=${plan.execution.entryLayer} | plannedBy=${plan.meta.plannedBy}`,
      );
      stdout(
        `trace: ${trace.steps.length} 步, 合计 ${Math.round(trace.totalDurationMs)}ms, fallback=${trace.fallbackUsed}`,
      );
      for (let i = 0; i < trace.steps.length; i++) {
        const s = trace.steps[i]!;
        const layer = s.layer != null ? ` [${s.layer}]` : "";
        stdout(
          `  ${i + 1}. ${s.step}${layer} | ${s.action} | ${Math.round(s.durationMs ?? 0)}ms | out=${s.outputCount ?? "—"}`,
        );
      }
      stdout("");
      stdout(`候选 (${jsonOut.candidates.length}):`);
      for (let i = 0; i < Math.min(3, jsonOut.candidates.length); i++) {
        const c = jsonOut.candidates[i]!;
        stdout(`--- #${i + 1} ${c.title} ---`);
        if (c.section) {
          stdout(`章节: ${c.section}`);
        }
        stdout(
          c.content.slice(0, 400) + (c.content.length > 400 ? "…" : ""),
        );
        stdout("");
      }
      if (jsonOut.candidates.length > 3) {
        stdout("… 更多候选见 --json");
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.logEvent("unexpected_error", {
      query,
      topK,
      strategy: normalizedInput.strategy,
      outputMode,
      error: message.slice(0, 500),
      durationMs: Date.now() - started,
    });
    logger.logError("explain 失败", { error: message });
    process.exitCode = 1;
  } finally {
    storage.close();
  }
}

function resolveSourceSpec(
  source: string,
  include: string[],
  exclude: string[],
  sourceType?: string,
  remoteOpts?: {
    knowledgeBase?: string;
    apiBaseUrl?: string;
    authToken?: string;
    spaceId?: string;
    startNodeToken?: string;
    folderToken?: string;
    appId?: string;
    appSecret?: string;
  },
): SourceSpec {
  if (sourceType === "honghu") {
    if (!remoteOpts?.knowledgeBase) {
      console.error("--source-type honghu 时 --knowledge-base 为必填");
      process.exit(1);
    }
    return {
      type: "honghu",
      knowledgeBase: remoteOpts.knowledgeBase,
      apiBaseUrl: remoteOpts.apiBaseUrl,
      authToken: remoteOpts.authToken,
    };
  }

  if (sourceType === "feishu") {
    if (!remoteOpts?.spaceId) {
      console.error("--source-type feishu 时 --space-id 为必填");
      process.exit(1);
    }
    return {
      type: "feishu",
      spaceId: remoteOpts.spaceId,
      startNodeToken: remoteOpts.startNodeToken,
      appId: remoteOpts.appId,
      appSecret: remoteOpts.appSecret,
    };
  }

  if (sourceType === "feishu_drive") {
    return {
      type: "feishu_drive",
      folderToken: remoteOpts?.folderToken,
      appId: remoteOpts?.appId,
      appSecret: remoteOpts?.appSecret,
    };
  }

  const abs = resolve(source);
  try {
    const st = statSync(abs);
    if (st.isFile()) {
      return { type: "local_file", path: abs };
    }
  } catch {
    console.error(`源路径不存在: ${abs}`);
    process.exit(1);
  }
  return {
    type: "local_dir",
    path: abs,
    include: include.length > 0 ? include : undefined,
    exclude: exclude.length > 0 ? exclude : undefined,
  };
}

/**
 * 加载 .env 文件到 process.env（不覆盖已有值）。
 */
function loadEnvFile(cwd: string): void {
  const envPath = join(cwd, ".env");
  if (!existsSync(envPath)) return;
  const content = readFileSync(envPath, "utf-8");
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx < 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let value = trimmed.slice(eqIdx + 1).trim();
    // 去除引号
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

const program = new Command();
program.name("kb").description("知识库构建与检索").version("0.1.0");

// 全局加载 .env，确保 search/explain 等命令也能读到 embedding 配置
loadEnvFile(process.cwd());

function isMainModule(): boolean {
  const entryPath = process.argv[1];
  if (!entryPath) {
    return false;
  }
  return import.meta.url === pathToFileURL(resolve(entryPath)).href;
}

program
  .command("build")
  .description("扫描源并全量构建索引")
  .option("--source <path>", "源目录或文件（sourceType=local 时必填）")
  .option("--source-type <type>", "数据源类型: local | honghu | feishu | feishu_drive", "local")
  .option("--include <glob>", "包含 glob，可重复（仅 local）", collect, [] as string[])
  .option("--exclude <glob>", "排除 glob，可重复（仅 local）", collect, [] as string[])
  .option("--knowledge-base <id>", "鸿鹄知识库 ID（sourceType=honghu 时必填）")
  .option("--api-base-url <url>", "鸿鹄 API base URL（可选）")
  .option("--auth-token <token>", "鸿鹄鉴权 token（可选）")
  .option("--space-id <id>", "飞书知识空间 ID（sourceType=feishu 时必填）")
  .option("--start-node-token <token>", "飞书起始节点 token（可选）")
  .option("--folder-token <token>", "飞书云文档文件夹 token（sourceType=feishu_drive 时可选，不填则扫描根目录）")
  .option("--app-id <id>", "飞书 App ID（可选）")
  .option("--app-secret <secret>", "飞书 App Secret（可选）")
  .option("--embedding", "启用向量嵌入生成", false)
  .option("--embedding-provider <type>", "embedding 提供方: local | remote（默认读 EMBEDDING_PROVIDER 环境变量，未设置则 local）")
  .option("--embedding-model <name>", "指定 embedding 模型名称（覆盖 .env 中的 EMBEDDING_MODEL）")
  .option("--embedding-dimension <n>", "指定向量维度（覆盖 .env 中的 EMBEDDING_DIMENSION）", parseInt)
  .action(async (opts: {
    source?: string;
    sourceType: string;
    include: string[];
    exclude: string[];
    knowledgeBase?: string;
    apiBaseUrl?: string;
    authToken?: string;
    spaceId?: string;
    startNodeToken?: string;
    folderToken?: string;
    appId?: string;
    appSecret?: string;
    embedding: boolean;
    embeddingProvider?: string;
    embeddingModel?: string;
    embeddingDimension?: number;
  }) => {
    const cwd = process.cwd();
    const logger = createLogger({ rootDir: cwd });
    const provider = (opts.embeddingProvider ?? process.env.EMBEDDING_PROVIDER ?? "local") as "local" | "remote";

    if (opts.sourceType === "local" && !opts.source) {
      console.error("--source-type local 时 --source 为必填");
      process.exitCode = 1;
      return;
    }

    const spec = resolveSourceSpec(
      opts.source ?? "",
      opts.include ?? [],
      opts.exclude ?? [],
      opts.sourceType,
      {
        knowledgeBase: opts.knowledgeBase,
        apiBaseUrl: opts.apiBaseUrl,
        authToken: opts.authToken,
        spaceId: opts.spaceId,
        startNodeToken: opts.startNodeToken,
        folderToken: opts.folderToken,
        appId: opts.appId,
        appSecret: opts.appSecret,
      },
    );

    logger.logEvent("build_started", {
      type: spec.type,
      embeddingEnabled: opts.embedding,
      embeddingProvider: provider,
    });

    const storage = openStorage(cwd);
    try {
      const result = await buildKnowledge(spec, storage, {
        logger,
        embedding: opts.embedding
          ? {
              enabled: true,
              provider,
              modelName: opts.embeddingModel,
              dimension: opts.embeddingDimension,
            }
          : undefined,
      });
      logger.logEvent("build_finished", {
        runId: result.runId,
        documentCount: result.documentCount,
        sectionCount: result.sectionCount,
        evidenceCount: result.evidenceCount,
        durationMs: result.durationMs,
        embeddingEnabled: opts.embedding,
      });
      console.log(
        `构建完成: ${result.documentCount} 文档, ${result.sectionCount} 章节, ${result.evidenceCount} 证据块, 耗时 ${result.durationMs}ms${opts.embedding ? ` (向量已生成, provider=${provider})` : ""}`,
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      logger.logEvent("build_failed", { error: msg });
      logger.logError("构建失败", { error: msg });
      process.exitCode = 1;
    }
  });

program
  .command("search")
  .description("检索知识库")
  .argument("<query...>", "检索语句")
  .option("--json", "输出 JSON（兼容 scripts/eval_regression.py command 模式）")
  .option("--top-k <n>", "候选与证据条数上限", "10")
  .option(
    "--strategy <name>",
    "检索策略: structure_first | evidence_first（默认按查询自动选择）",
  )
  .option(
    "--mode <name>",
    "执行模式: map | lookup | read | explore（与 MCP execution.mode 对齐）",
  )
  .option(
    "--entry-layer <name>",
    "首轮入口层: L0 | L1 | L3（与 MCP execution.entryLayer 对齐）",
  )
  .option(
    "--rewrite <query>",
    "将检索实际使用的查询替换为给定文本（映射 planHints.rewrittenQuery，原位置参数仍作为展示用 query）",
  )
  .action(
    (
      queryParts: string[],
      opts: SearchCommandOptions,
    ) => {
      runSearchCommand(queryParts, opts);
    },
  );

program
  .command("explain")
  .description("检索并输出 plan、trace 与结果（可解释性）")
  .argument("<query...>", "检索语句")
  .option("--json", "输出结构化 JSON")
  .option("--top-k <n>", "候选与证据条数上限", "10")
  .option(
    "--strategy <name>",
    "检索策略: structure_first | evidence_first（默认按查询自动选择）",
  )
  .option(
    "--mode <name>",
    "执行模式: map | lookup | read | explore",
  )
  .option("--entry-layer <name>", "首轮入口层: L0 | L1 | L3")
  .option(
    "--rewrite <query>",
    "将检索实际使用的查询替换为给定文本（映射 planHints.rewrittenQuery）",
  )
  .action((queryParts: string[], opts: ExplainCommandOptions) => {
    runExplainCommand(queryParts, opts);
  });

program
  .command("status")
  .description("查看知识库索引状态")
  .option("--json", "JSON 输出")
  .action(async (opts: { json?: boolean }) => {
    const cwd = process.cwd();
    const storage = openStorage(cwd);
    await storage.initSchema();
    const st = getKnowledgeStatus(storage);
    if (opts.json) {
      console.log(JSON.stringify(st));
    } else {
      console.log(
        `状态: ${st.lastBuildStatus} | 文档 ${st.documentCount} | 章节 ${st.sectionCount} | 证据块 ${st.evidenceCount}`,
      );
      if (st.lastBuildAt) console.log(`最近构建: ${st.lastBuildAt}`);
      if (st.lastErrorSummary) console.log(`说明: ${st.lastErrorSummary}`);
    }
  });

if (isMainModule()) {
  program.parseAsync(process.argv).catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
