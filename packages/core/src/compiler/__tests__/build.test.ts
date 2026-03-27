import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it, afterEach } from "vitest";
import { buildKnowledge } from "../build.js";
import { createLogger } from "../../logging/logger.js";
import { KnowledgeStorage } from "../../storage/storage.js";

describe("buildKnowledge", () => {
  let dir: string;
  let dbPath: string;

  afterEach(() => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  it("builds index from markdown files", async () => {
    dir = join(tmpdir(), `kb-build-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.md"), "# Title A\n\nHello world from build test.\n");
    dbPath = join(dir, "kb.sqlite");
    const storage = new KnowledgeStorage(dbPath);
    const logger = createLogger({ rootDir: dir, console: false });
    const result = await buildKnowledge(
      { type: "local_dir", path: dir },
      storage,
      { logger },
    );
    expect(result.documentCount).toBe(1);
    expect(result.sectionCount).toBeGreaterThan(0);
    expect(result.evidenceCount).toBeGreaterThan(0);
    const counts = storage.aggregateCounts();
    expect(counts.documents).toBe(1);
    expect(counts.evidence).toBe(result.evidenceCount);
    const buildRun = storage.getLatestBuildRun();
    const runtimeLogPath = join(dir, ".knowledge", "logs", "runtime.log");
    const buildLogPath = join(dir, ".knowledge", "logs", `build-${result.runId}.log`);
    const manifestPath = join(dir, ".knowledge", "manifest.json");

    expect(buildRun?.status).toBe("success");
    expect(buildRun?.documentCount).toBe(1);
    expect(buildRun?.skippedCount).toBe(0);
    expect(existsSync(runtimeLogPath)).toBe(true);
    expect(existsSync(buildLogPath)).toBe(true);
    expect(existsSync(manifestPath)).toBe(true);

    const runtimeLog = readFileSync(runtimeLogPath, "utf-8");
    const buildLog = readFileSync(buildLogPath, "utf-8");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf-8")) as {
      lastBuild?: Record<string, unknown>;
    };

    expect(runtimeLog).toContain('"event":"build_started"');
    expect(runtimeLog).toContain('"event":"build_finished"');
    expect(buildLog).toContain('"event":"document_parsed"');
    expect(buildLog).toContain(`"runId":"${result.runId}"`);
    expect(manifest.lastBuild).toMatchObject({
      runId: result.runId,
      status: "success",
      documentCount: 1,
      skippedCount: 0,
    });
    storage.close();
  });

  it("records failed parse without throwing", async () => {
    dir = join(tmpdir(), `kb-bad-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "bad.pdf"), "%PDF-1.4\nnot a real pdf binary");
    dbPath = join(dir, "kb.sqlite");
    const storage = new KnowledgeStorage(dbPath);
    const logger = createLogger({ rootDir: dir, console: false });
    const result = await buildKnowledge(
      { type: "local_dir", path: dir },
      storage,
      { logger },
    );
    expect(result.documentCount).toBe(1);
    const docs = storage.getAllDocuments();
    expect(docs.some((d) => d.parseStatus === "failed")).toBe(true);
    const buildLog = readFileSync(
      join(dir, ".knowledge", "logs", `build-${result.runId}.log`),
      "utf-8",
    );
    const manifest = JSON.parse(
      readFileSync(join(dir, ".knowledge", "manifest.json"), "utf-8"),
    ) as {
      lastBuild?: Record<string, unknown>;
    };

    expect(buildLog).toContain('"event":"document_parse_failed"');
    expect(buildLog).toContain('"path":"');
    expect(manifest.lastBuild).toMatchObject({
      runId: result.runId,
      status: "success",
      parseFailedCount: 1,
      degraded: true,
    });
    storage.close();
  });

  it("archives failed builds and updates manifest before rethrowing", async () => {
    dir = join(tmpdir(), `kb-build-fail-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    dbPath = join(dir, "kb.sqlite");
    const storage = new KnowledgeStorage(dbPath);
    const logger = createLogger({ rootDir: dir, console: false });
    const nonexistentFile = join(dir, "nonexistent.md");

    await expect(
      buildKnowledge(
        { type: "local_file", path: nonexistentFile },
        storage,
        { logger },
      ),
    ).rejects.toThrow();

    const buildRun = storage.getLatestBuildRun();
    const runtimeLog = readFileSync(
      join(dir, ".knowledge", "logs", "runtime.log"),
      "utf-8",
    );
    const manifest = JSON.parse(
      readFileSync(join(dir, ".knowledge", "manifest.json"), "utf-8"),
    ) as {
      lastBuild?: Record<string, unknown>;
    };

    expect(buildRun?.status).toBe("failed");
    expect(buildRun?.errorSummary).toBeTruthy();
    expect(runtimeLog).toContain('"event":"build_failed"');
    expect(runtimeLog).toContain('"stage":"scan"');
    expect(manifest.lastBuild).toMatchObject({
      runId: buildRun?.id,
      status: "failed",
      stage: "scan",
    });
    storage.close();
  });

  it("safe rebuild: old index survives failed build", async () => {
    dir = join(tmpdir(), `kb-safe-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.md"), "# Doc A\n\nContent from first build.\n");
    dbPath = join(dir, "kb.sqlite");
    const storage = new KnowledgeStorage(dbPath);
    const logger = createLogger({ rootDir: dir, console: false });
    await buildKnowledge({ type: "local_dir", path: dir }, storage, { logger });
    const countsAfterFirst = storage.aggregateCounts();
    expect(countsAfterFirst.documents).toBe(1);

    const nonexistentFile = join(dir, "nonexistent.md");
    await expect(
      buildKnowledge(
        { type: "local_file", path: nonexistentFile },
        storage,
        { logger },
      ),
    ).rejects.toThrow();

    const countsAfterFail = storage.aggregateCounts();
    expect(countsAfterFail.documents).toBe(1);
    expect(countsAfterFail.evidence).toBe(countsAfterFirst.evidence);
    storage.close();
  });

  it("safe rebuild: swap replaces old data", async () => {
    dir = join(tmpdir(), `kb-swap-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "first.md"), "# First\n\nFirst build content.\n");
    dbPath = join(dir, "kb.sqlite");
    const storage = new KnowledgeStorage(dbPath);
    const logger = createLogger({ rootDir: dir, console: false });
    const r1 = await buildKnowledge(
      { type: "local_dir", path: dir },
      storage,
      { logger },
    );
    expect(storage.aggregateCounts().documents).toBe(1);

    writeFileSync(join(dir, "second.md"), "# Second\n\nSecond build content.\n");
    const r2 = await buildKnowledge(
      { type: "local_dir", path: dir },
      storage,
      { logger },
    );
    expect(r1.runId).not.toBe(r2.runId);
    expect(storage.aggregateCounts().documents).toBe(2);
    const docs = storage.getAllDocuments();
    const paths = docs.map((d) => basename(d.path)).sort();
    expect(paths).toEqual(["first.md", "second.md"]);
    storage.close();
  });

  it("safe rebuild: no leftover temp files", async () => {
    dir = join(tmpdir(), `kb-temp-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    dbPath = join(dir, "kb.sqlite");
    const storage = new KnowledgeStorage(dbPath);
    const logger = createLogger({ rootDir: dir, console: false });
    const badPath = join(dir, "missing.md");
    await expect(
      buildKnowledge(
        { type: "local_file", path: badPath },
        storage,
        { logger },
      ),
    ).rejects.toThrow();
    expect(existsSync(dbPath + ".building")).toBe(false);
    storage.close();
  });
});
