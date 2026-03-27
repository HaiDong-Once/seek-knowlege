import { afterEach, describe, expect, it } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KnowledgeStorage } from "@knowledge/core";
import type { EvidenceChunk, KnowledgeDocument, Section } from "@knowledge/core";
import {
  buildCliSearchInput,
  runExplainCommand,
  runSearchCommand,
} from "./index.js";

function insertDocument(
  storage: KnowledgeStorage,
  id: string,
  path: string,
  content: string,
): void {
  const document: KnowledgeDocument = {
    id,
    path,
    title: path.split("/").pop() ?? path,
    contentType: "markdown",
    hash: `hash-${id}`,
    fileSize: content.length,
    updatedAt: null,
    createdAt: "2025-01-01T00:00:00Z",
    lastBuiltAt: null,
    buildRunId: null,
    parseStatus: "success",
    parseErrorSummary: null,
  };
  const section: Section = {
    id: `s-${id}`,
    documentId: id,
    parentSectionId: null,
    ordinal: 0,
    title: "Overview",
    level: 1,
    startLine: 1,
    endLine: 4,
    startOffset: null,
    endOffset: null,
    abstract: "Overview",
    sectionType: "heading",
    createdAt: "2025-01-01T00:00:00Z",
  };
  const evidence: EvidenceChunk = {
    id: `e-${id}`,
    documentId: id,
    sectionId: section.id,
    ordinal: 0,
    content,
    tokenEstimate: 12,
    startLine: 2,
    endLine: 4,
    startOffset: null,
    endOffset: null,
    contentHash: `chunk-${id}`,
    createdAt: "2025-01-01T00:00:00Z",
  };

  storage.writeDocuments([document]);
  storage.writeSections([section]);
  storage.writeEvidenceChunks([evidence]);
}

async function seedKnowledgeBase(rootDir: string): Promise<void> {
  const knowledgeRoot = join(rootDir, ".knowledge");
  mkdirSync(knowledgeRoot, { recursive: true });
  const storage = new KnowledgeStorage(join(knowledgeRoot, "db.sqlite"));
  await storage.initSchema();
  insertDocument(
    storage,
    "d1",
    "docs/design/readme.md",
    "This document describes the design layout and architecture.",
  );
  storage.syncFtsIndex();
  storage.close();
}

describe("buildCliSearchInput", () => {
  it("maps --rewrite to planHints.rewrittenQuery and keeps positional query", () => {
    const stderr: string[] = [];
    const input = buildCliSearchInput(
      "original phrase",
      5,
      { rewrite: "  design layout  " },
      (m) => stderr.push(m),
    );
    expect(stderr).toEqual([]);
    expect(input).not.toBeNull();
    expect(input!.query).toBe("original phrase");
    expect(input!.planHints?.rewrittenQuery).toBe("design layout");
  });

  it("omits planHints when rewrite is absent or whitespace-only", () => {
    expect(
      buildCliSearchInput("q", 1, {}, () => {})!.planHints,
    ).toBeUndefined();
    expect(
      buildCliSearchInput("q", 1, { rewrite: "   " }, () => {})!.planHints,
    ).toBeUndefined();
  });
});

describe("runSearchCommand", () => {
  let dir = "";

  afterEach(() => {
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
    dir = "";
    process.exitCode = undefined;
  });

  it("writes CLI search events and manifest snapshot for successful JSON search", async () => {
    dir = mkdtempSync(join(tmpdir(), "kb-cli-search-"));
    await seedKnowledgeBase(dir);

    const stdout: string[] = [];
    const stderr: string[] = [];

    await runSearchCommand(["design"], { json: true, topK: "2" }, {
      cwd: dir,
      stdout: (message) => stdout.push(message),
      stderr: (message) => stderr.push(message),
    });

    const runtimeLogPath = join(dir, ".knowledge", "logs", "runtime.log");
    const manifestPath = join(dir, ".knowledge", "manifest.json");

    expect(stderr).toEqual([]);
    expect(stdout).toHaveLength(1);
    expect(existsSync(runtimeLogPath)).toBe(true);
    expect(existsSync(manifestPath)).toBe(true);

    const output = JSON.parse(stdout[0] ?? "{}") as {
      candidates: Array<{ path: string }>;
      evidence: Array<{ path: string }>;
    };
    const runtimeLog = readFileSync(runtimeLogPath, "utf-8");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf-8")) as {
      lastSearch?: Record<string, unknown>;
    };

    expect(output.candidates.length).toBeGreaterThan(0);
    expect(runtimeLog).toContain('"event":"search_started"');
    expect(runtimeLog).toContain('"event":"search_finished"');
    expect(runtimeLog).toContain('"caller":"cli"');
    expect(runtimeLog).toContain('"outputMode":"json"');
    expect(runtimeLog).toContain('"hasResult":true');
    expect(manifest.lastSearch).toMatchObject({
      caller: "cli",
      query: "design",
      topK: 2,
      outputMode: "json",
      hasResult: true,
      candidateCount: output.candidates.length,
      evidenceCount: output.evidence.length,
    });
    expect(Array.isArray(manifest.lastSearch?.hitPaths)).toBe(true);
    expect(output).toHaveProperty("meta");
    expect(output).toHaveProperty("plan");
  });

  it("honors --rewrite for FTS while keeping manifest query as positional", async () => {
    dir = mkdtempSync(join(tmpdir(), "kb-cli-rewrite-"));
    await seedKnowledgeBase(dir);

    const stdout: string[] = [];
    await runSearchCommand(
      ["nope", "nothing"],
      { json: true, topK: "2", rewrite: "design architecture" },
      {
        cwd: dir,
        stdout: (message) => stdout.push(message),
      },
    );

    const output = JSON.parse(stdout[0] ?? "{}") as {
      candidates: unknown[];
      query: string;
      plan: { query: string };
    };

    expect(output.candidates.length).toBeGreaterThan(0);
    expect(output.plan.query).toBe("nope nothing");
    expect(output.query).toContain("design");
  });

  it("records search_no_result and updates manifest for empty CLI search", async () => {
    dir = mkdtempSync(join(tmpdir(), "kb-cli-empty-"));
    await seedKnowledgeBase(dir);

    const stdout: string[] = [];

    await runSearchCommand(["missing", "keyword"], { json: true, topK: "1" }, {
      cwd: dir,
      stdout: (message) => stdout.push(message),
    });

    const runtimeLog = readFileSync(
      join(dir, ".knowledge", "logs", "runtime.log"),
      "utf-8",
    );
    const manifest = JSON.parse(
      readFileSync(join(dir, ".knowledge", "manifest.json"), "utf-8"),
    ) as {
      lastSearch?: Record<string, unknown>;
    };
    const output = JSON.parse(stdout[0] ?? "{}") as {
      candidates: unknown[];
      evidence: unknown[];
    };

    expect(output.candidates).toHaveLength(0);
    expect(output.evidence).toHaveLength(0);
    expect(runtimeLog).toContain('"event":"search_no_result"');
    expect(manifest.lastSearch).toMatchObject({
      caller: "cli",
      query: "missing keyword",
      topK: 1,
      hasResult: false,
      candidateCount: 0,
      evidenceCount: 0,
    });
  });

  it("explain --json returns plan, trace, and cli plannedBy", async () => {
    dir = mkdtempSync(join(tmpdir(), "kb-cli-explain-"));
    await seedKnowledgeBase(dir);

    const stdout: string[] = [];
    await runExplainCommand(["design", "layout"], { json: true, topK: "3" }, {
      cwd: dir,
      stdout: (message) => stdout.push(message),
    });

    expect(stdout).toHaveLength(1);
    const parsed = JSON.parse(stdout[0] ?? "{}") as {
      plan: { meta: { plannedBy: string } };
      trace: { steps: unknown[] };
      candidates: unknown[];
    };
    expect(parsed.plan.meta.plannedBy).toBe("cli");
    expect(Array.isArray(parsed.trace.steps)).toBe(true);
    expect(parsed.trace.steps.length).toBeGreaterThan(0);
    expect(parsed.candidates.length).toBeGreaterThan(0);
  });
});
