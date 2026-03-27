import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

export type LogLevel = "info" | "warn" | "error";
export type KnowledgeLogEvent =
  | "build_started"
  | "document_skipped"
  | "document_parsed"
  | "document_parse_failed"
  | "build_finished"
  | "build_failed"
  | "build_swap_completed"
  | "embedding_started"
  | "embedding_chunk_failed"
  | "embedding_finished"
  | "embedding_failed"
  | "search_started"
  | "search_finished"
  | "search_no_result"
  | "unexpected_error";

export type LoggerContext = Record<string, unknown>;

export interface KnowledgeManifest {
  updatedAt?: string;
  lastBuild?: Record<string, unknown>;
  lastSearch?: Record<string, unknown>;
}

export interface LoggerOptions {
  /** 工作根目录，默认 process.cwd()；日志写入 `<root>/.knowledge/logs/` */
  rootDir?: string;
  /** 是否向控制台输出（事件类默认可仅写文件） */
  console?: boolean;
  /** 绑定到所有日志记录的上下文 */
  context?: LoggerContext;
}

const defaultConsole = true;
const runtimeLogFileName = "runtime.log";
const manifestFileName = "manifest.json";

function ensureLogDir(logDir: string): void {
  mkdirSync(logDir, { recursive: true });
}

function ensureParentDir(filePath: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
}

function writeLine(targets: readonly string[], line: string): void {
  for (const target of targets) {
    ensureParentDir(target);
    appendFileSync(target, line + "\n", { encoding: "utf-8" });
  }
}

function formatConsole(
  level: LogLevel,
  message: string,
  extra?: Record<string, unknown>,
): string {
  const ts = new Date().toISOString();
  const suffix =
    extra && Object.keys(extra).length > 0
      ? ` ${JSON.stringify(extra)}`
      : "";
  return `[${ts}] [${level.toUpperCase()}] ${message}${suffix}`;
}

export interface KnowledgeLogger {
  readonly knowledgeRoot: string;
  readonly logDir: string;
  readonly manifestPath: string;
  readonly context: LoggerContext;
  child(
    context?: LoggerContext,
    options?: { console?: boolean; additionalLogFiles?: string[] },
  ): KnowledgeLogger;
  withBuildLog(runId: string, context?: LoggerContext): KnowledgeLogger;
  readManifest(): KnowledgeManifest;
  writeManifestSnapshot(snapshot: Partial<KnowledgeManifest>): KnowledgeManifest;
  logInfo(message: string, extra?: Record<string, unknown>): void;
  logWarn(message: string, extra?: Record<string, unknown>): void;
  logError(message: string, extra?: Record<string, unknown>): void;
  /** 结构化事件：写入 JSON 行；重要事件同时打控制台 */
  logEvent(
    event: KnowledgeLogEvent,
    payload: Record<string, unknown>,
    opts?: { console?: boolean },
  ): void;
}

interface LoggerState {
  knowledgeRoot: string;
  logDir: string;
  manifestPath: string;
  useConsole: boolean;
  context: LoggerContext;
  additionalLogFiles: string[];
}

function buildTargetPaths(logDir: string, additionalLogFiles: string[] = []): string[] {
  const targets = [join(logDir, runtimeLogFileName)];
  for (const fileName of additionalLogFiles) {
    targets.push(join(logDir, fileName));
  }
  return Array.from(new Set(targets));
}

function mergeContext(
  base: LoggerContext,
  extra?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const merged = { ...base, ...extra };
  return Object.keys(merged).length > 0 ? merged : undefined;
}

function readManifestFile(manifestPath: string): KnowledgeManifest {
  if (!existsSync(manifestPath)) {
    return {};
  }
  const raw = readFileSync(manifestPath, "utf-8").trim();
  if (!raw) {
    return {};
  }

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    return parsed as KnowledgeManifest;
  } catch {
    return {};
  }
}

function mergeManifestSnapshot(
  current: KnowledgeManifest,
  snapshot: Partial<KnowledgeManifest>,
): KnowledgeManifest {
  const merged: KnowledgeManifest = {
    ...current,
    ...snapshot,
  };

  if (snapshot.lastBuild) {
    merged.lastBuild = {
      ...(current.lastBuild ?? {}),
      ...snapshot.lastBuild,
    };
  }

  if (snapshot.lastSearch) {
    merged.lastSearch = {
      ...(current.lastSearch ?? {}),
      ...snapshot.lastSearch,
    };
  }

  return merged;
}

function createLoggerFromState(state: LoggerState): KnowledgeLogger {
  const emit = (
    level: LogLevel,
    message: string,
    extra?: Record<string, unknown>,
  ) => {
    const payload = mergeContext(state.context, extra);
    const record = {
      ts: new Date().toISOString(),
      level,
      message,
      ...(payload ?? {}),
    };
    writeLine(
      buildTargetPaths(state.logDir, state.additionalLogFiles),
      JSON.stringify(record),
    );
    if (state.useConsole) {
      const c =
        level === "error"
          ? console.error
          : level === "warn"
            ? console.warn
            : console.log;
      c(formatConsole(level, message, payload));
    }
  };

  return {
    knowledgeRoot: state.knowledgeRoot,
    logDir: state.logDir,
    manifestPath: state.manifestPath,
    context: { ...state.context },
    child(context, options) {
      const additionalLogFiles = Array.from(
        new Set([
          ...state.additionalLogFiles,
          ...(options?.additionalLogFiles ?? []),
        ]),
      );
      return createLoggerFromState({
        ...state,
        useConsole: options?.console ?? state.useConsole,
        context: { ...state.context, ...(context ?? {}) },
        additionalLogFiles,
      });
    },
    withBuildLog(runId, context) {
      return createLoggerFromState({
        ...state,
        context: { ...state.context, runId, ...(context ?? {}) },
        additionalLogFiles: Array.from(
          new Set([...state.additionalLogFiles, `build-${runId}.log`]),
        ),
      });
    },
    readManifest() {
      return readManifestFile(state.manifestPath);
    },
    writeManifestSnapshot(snapshot) {
      const current = readManifestFile(state.manifestPath);
      const next = mergeManifestSnapshot(current, snapshot);
      next.updatedAt = new Date().toISOString();
      ensureParentDir(state.manifestPath);
      writeFileSync(state.manifestPath, JSON.stringify(next, null, 2) + "\n", {
        encoding: "utf-8",
      });
      return next;
    },
    logInfo: (message, extra) => emit("info", message, extra),
    logWarn: (message, extra) => emit("warn", message, extra),
    logError: (message, extra) => emit("error", message, extra),
    logEvent(event, payload, opts) {
      const mergedPayload = mergeContext(state.context, payload);
      const record = {
        ts: new Date().toISOString(),
        event,
        ...(mergedPayload ?? {}),
      };
      writeLine(
        buildTargetPaths(state.logDir, state.additionalLogFiles),
        JSON.stringify(record),
      );
      const toConsole = opts?.console ?? !event.startsWith("document_");
      if (state.useConsole && toConsole) {
        console.log(formatConsole("info", `[${event}]`, mergedPayload));
      }
    },
  };
}

export function createLogger(options?: LoggerOptions): KnowledgeLogger {
  const rootDir = options?.rootDir ?? process.cwd();
  const knowledgeRoot = join(rootDir, ".knowledge");
  const logDir = join(knowledgeRoot, "logs");
  ensureLogDir(logDir);

  return createLoggerFromState({
    knowledgeRoot,
    logDir,
    manifestPath: join(knowledgeRoot, manifestFileName),
    useConsole: options?.console ?? defaultConsole,
    context: options?.context ?? {},
    additionalLogFiles: [],
  });
}
