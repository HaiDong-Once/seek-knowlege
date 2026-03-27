import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "./logger.js";

describe("createLogger", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "kb-log-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("writes events to runtime.log", () => {
    const logger = createLogger({ rootDir: dir, console: false });
    logger.logEvent("build_started", { path: "/x" });

    const runtimeLog = join(dir, ".knowledge", "logs", "runtime.log");
    expect(existsSync(runtimeLog)).toBe(true);

    const content = readFileSync(runtimeLog, "utf-8");
    expect(content).toContain("build_started");
    expect(content).toContain("/x");
  });

  it("writes child logger events to runtime.log and build log with merged context", () => {
    const logger = createLogger({
      rootDir: dir,
      console: false,
      context: { caller: "cli" },
    });

    const buildLogger = logger.withBuildLog("run-123", { phase: "parse" });
    buildLogger.logEvent("document_parse_failed", {
      path: "/docs/a.md",
      error: "bad document",
    });

    const runtimeLog = readFileSync(
      join(dir, ".knowledge", "logs", "runtime.log"),
      "utf-8",
    );
    const buildLog = readFileSync(
      join(dir, ".knowledge", "logs", "build-run-123.log"),
      "utf-8",
    );

    expect(runtimeLog).toContain('"event":"document_parse_failed"');
    expect(runtimeLog).toContain('"caller":"cli"');
    expect(runtimeLog).toContain('"runId":"run-123"');
    expect(runtimeLog).toContain('"phase":"parse"');
    expect(buildLog).toContain('"path":"/docs/a.md"');
    expect(buildLog).toContain('"error":"bad document"');
  });

  it("reads and writes manifest snapshots", () => {
    const logger = createLogger({ rootDir: dir, console: false });
    const manifestPath = join(dir, ".knowledge", "manifest.json");

    expect(logger.readManifest()).toEqual({});

    mkdirSync(join(dir, ".knowledge"), { recursive: true });
    logger.writeManifestSnapshot({
      lastBuild: { runId: "run-1", status: "success" },
    });
    logger.writeManifestSnapshot({
      lastSearch: { query: "logger", hasResult: true },
      lastBuild: { durationMs: 12 },
    });

    expect(existsSync(manifestPath)).toBe(true);

    const manifest = JSON.parse(readFileSync(manifestPath, "utf-8")) as {
      updatedAt?: string;
      lastBuild?: Record<string, unknown>;
      lastSearch?: Record<string, unknown>;
    };

    expect(manifest.updatedAt).toBeTypeOf("string");
    expect(manifest.lastBuild).toEqual({
      runId: "run-1",
      status: "success",
      durationMs: 12,
    });
    expect(manifest.lastSearch).toEqual({
      query: "logger",
      hasResult: true,
    });
  });
});
