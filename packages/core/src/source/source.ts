import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import type {
  ContentType,
  SkippedSourceItem,
  SourceItem,
  SourceScanResult,
  SourceSpec,
} from "../types/index.js";

const EXTENSION_MAP: Record<string, ContentType> = {
  ".md": "markdown",
  ".markdown": "markdown",
  ".txt": "text",
  ".text": "text",
  ".pdf": "pdf",
};

const SUPPORTED_EXTENSIONS = new Set(Object.keys(EXTENSION_MAP));

export function listSourceItems(spec: SourceSpec): SourceItem[] {
  return scanSourceItems(spec).items;
}

export function scanSourceItems(spec: SourceSpec): SourceScanResult {
  if (spec.type === "local_file") {
    return scanSingleFile(spec.path);
  }
  if (spec.type === "local_dir") {
    return scanDirectory(spec.path, spec.include, spec.exclude);
  }
  // 远程数据源不走本地扫描，由各自的 adapter 处理
  throw new Error(
    `scanSourceItems does not handle remote source type "${spec.type}". Use the corresponding remote adapter instead.`,
  );
}

function scanSingleFile(filePath: string): SourceScanResult {
  const absPath = resolve(filePath);
  const stat = statSync(absPath);
  if (!stat.isFile()) {
    return {
      items: [],
      skipped: [{ path: absPath, reason: "not_a_regular_file" }],
    };
  }

  const ext = extname(absPath).toLowerCase();
  const contentType = EXTENSION_MAP[ext];
  if (!contentType) {
    return {
      items: [],
      skipped: [{ path: absPath, reason: "unsupported_extension" }],
    };
  }

  return {
    items: [buildSourceItem(absPath, contentType)],
    skipped: [],
  };
}

function scanDirectory(
  dirPath: string,
  include?: string[],
  exclude?: string[],
): SourceScanResult {
  const absDir = resolve(dirPath);
  const items: SourceItem[] = [];
  const skipped: SkippedSourceItem[] = [];
  walkDirectory(absDir, absDir, include, exclude, items, skipped);
  return { items, skipped };
}

function walkDirectory(
  rootDir: string,
  currentDir: string,
  include: string[] | undefined,
  exclude: string[] | undefined,
  result: SourceItem[],
  skipped: SkippedSourceItem[],
): void {
  let entries: string[];
  try {
    entries = readdirSync(currentDir);
  } catch {
    return;
  }

  for (const entry of entries) {
    const fullPath = join(currentDir, entry);
    if (entry.startsWith(".")) {
      skipped.push({ path: fullPath, reason: "hidden_path" });
      continue;
    }

    let stat;
    try {
      stat = statSync(fullPath);
    } catch {
      continue;
    }

    if (stat.isDirectory()) {
      walkDirectory(rootDir, fullPath, include, exclude, result, skipped);
      continue;
    }

    if (!stat.isFile()) {
      skipped.push({ path: fullPath, reason: "not_a_regular_file" });
      continue;
    }

    const ext = extname(entry).toLowerCase();
    if (!SUPPORTED_EXTENSIONS.has(ext)) {
      skipped.push({ path: fullPath, reason: "unsupported_extension" });
      continue;
    }

    const relativePath = fullPath.slice(rootDir.length + 1);

    if (include && include.length > 0) {
      if (!include.some((pattern) => matchGlob(relativePath, pattern))) {
        skipped.push({ path: fullPath, reason: "include_filtered" });
        continue;
      }
    }

    if (exclude && exclude.length > 0) {
      if (exclude.some((pattern) => matchGlob(relativePath, pattern))) {
        skipped.push({ path: fullPath, reason: "exclude_filtered" });
        continue;
      }
    }

    const contentType = EXTENSION_MAP[ext]!;
    result.push(buildSourceItem(fullPath, contentType));
  }
}

function buildSourceItem(absPath: string, contentType: ContentType): SourceItem {
  const stat = statSync(absPath);
  const content = readFileSync(absPath);
  const hash = createHash("sha256").update(content).digest("hex");

  return {
    path: absPath,
    contentType,
    fileSize: stat.size,
    hash,
    updatedAt: stat.mtime.toISOString(),
  };
}

/**
 * Minimal glob matching: supports `*` (any chars except `/`) and `**` (any path segment).
 * Sufficient for simple include/exclude patterns like `*.md`, `**\/*.pdf`, `docs/**`.
 */
export function matchGlob(filePath: string, pattern: string): boolean {
  const regexStr = pattern
    .replace(/\./g, "\\.")
    .replace(/\*\*\//g, "(.+/)?")
    .replace(/\*\*/g, ".*")
    .replace(/(?<!\.)(\*)/g, "[^/]*");

  const regex = new RegExp(`^${regexStr}$`);
  return regex.test(filePath);
}
