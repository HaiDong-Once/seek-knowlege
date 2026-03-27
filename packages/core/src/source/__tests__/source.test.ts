import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { listSourceItems, matchGlob, scanSourceItems } from "../source.js";

const TMP_DIR = join(import.meta.dirname, "__tmp_source_test__");

beforeAll(() => {
  mkdirSync(TMP_DIR, { recursive: true });
  mkdirSync(join(TMP_DIR, "sub"), { recursive: true });
  mkdirSync(join(TMP_DIR, ".hidden"), { recursive: true });

  writeFileSync(join(TMP_DIR, "readme.md"), "# Hello\n\nWorld");
  writeFileSync(join(TMP_DIR, "notes.txt"), "Some notes\n\nMore notes");
  writeFileSync(join(TMP_DIR, "data.json"), '{"key": "value"}');
  writeFileSync(join(TMP_DIR, ".secret.md"), "# Hidden");
  writeFileSync(join(TMP_DIR, ".hidden", "nested.md"), "# Hidden nested");
  writeFileSync(join(TMP_DIR, "sub", "deep.md"), "# Deep\n\nNested file");
  writeFileSync(join(TMP_DIR, "sub", "ignore.txt"), "should be excluded");
});

afterAll(() => {
  rmSync(TMP_DIR, { recursive: true, force: true });
});

describe("listSourceItems", () => {
  it("scans a directory recursively and returns supported files", () => {
    const items = listSourceItems({ type: "local_dir", path: TMP_DIR });

    expect(items.length).toBe(4);
    const extensions = items.map((i) => i.contentType).sort();
    expect(extensions).toEqual(["markdown", "markdown", "text", "text"]);
  });

  it("skips unsupported file types", () => {
    const items = listSourceItems({ type: "local_dir", path: TMP_DIR });
    const paths = items.map((i) => i.path);
    expect(paths.every((p) => !p.endsWith(".json"))).toBe(true);
  });

  it("applies include filter", () => {
    const items = listSourceItems({
      type: "local_dir",
      path: TMP_DIR,
      include: ["*.md"],
    });
    expect(items.length).toBe(1);
    expect(items[0].contentType).toBe("markdown");
  });

  it("applies exclude filter", () => {
    const items = listSourceItems({
      type: "local_dir",
      path: TMP_DIR,
      exclude: ["sub/*"],
    });
    expect(items.length).toBe(2);
  });

  it("handles local_file spec", () => {
    const items = listSourceItems({
      type: "local_file",
      path: join(TMP_DIR, "readme.md"),
    });
    expect(items.length).toBe(1);
    expect(items[0].contentType).toBe("markdown");
    expect(items[0].hash).toBeTruthy();
    expect(items[0].fileSize).toBeGreaterThan(0);
  });

  it("returns empty for unsupported single file", () => {
    const items = listSourceItems({
      type: "local_file",
      path: join(TMP_DIR, "data.json"),
    });
    expect(items.length).toBe(0);
  });

  it("computes consistent hash", () => {
    const items1 = listSourceItems({
      type: "local_file",
      path: join(TMP_DIR, "readme.md"),
    });
    const items2 = listSourceItems({
      type: "local_file",
      path: join(TMP_DIR, "readme.md"),
    });
    expect(items1[0].hash).toBe(items2[0].hash);
  });
});

describe("scanSourceItems", () => {
  it("returns processable items and skipped metadata together", () => {
    const result = scanSourceItems({ type: "local_dir", path: TMP_DIR });

    expect(result.items).toHaveLength(4);
    expect(result.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: join(TMP_DIR, "data.json"),
          reason: "unsupported_extension",
        }),
        expect.objectContaining({
          path: join(TMP_DIR, ".secret.md"),
          reason: "hidden_path",
        }),
        expect.objectContaining({
          path: join(TMP_DIR, ".hidden"),
          reason: "hidden_path",
        }),
      ]),
    );
  });

  it("records include and exclude filter reasons", () => {
    const included = scanSourceItems({
      type: "local_dir",
      path: TMP_DIR,
      include: ["sub/*.md"],
    });
    expect(included.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: join(TMP_DIR, "readme.md"),
          reason: "include_filtered",
        }),
        expect.objectContaining({
          path: join(TMP_DIR, "notes.txt"),
          reason: "include_filtered",
        }),
      ]),
    );

    const excluded = scanSourceItems({
      type: "local_dir",
      path: TMP_DIR,
      exclude: ["sub/*"],
    });
    expect(excluded.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: join(TMP_DIR, "sub", "deep.md"),
          reason: "exclude_filtered",
        }),
        expect.objectContaining({
          path: join(TMP_DIR, "sub", "ignore.txt"),
          reason: "exclude_filtered",
        }),
      ]),
    );
  });

  it("records unsupported and non-regular local_file skips", () => {
    const unsupported = scanSourceItems({
      type: "local_file",
      path: join(TMP_DIR, "data.json"),
    });
    expect(unsupported.items).toEqual([]);
    expect(unsupported.skipped).toEqual([
      {
        path: join(TMP_DIR, "data.json"),
        reason: "unsupported_extension",
      },
    ]);

    const nonRegular = scanSourceItems({
      type: "local_file",
      path: join(TMP_DIR, "sub"),
    });
    expect(nonRegular.items).toEqual([]);
    expect(nonRegular.skipped).toEqual([
      {
        path: join(TMP_DIR, "sub"),
        reason: "not_a_regular_file",
      },
    ]);
  });
});

describe("matchGlob", () => {
  it("matches simple extension pattern", () => {
    expect(matchGlob("readme.md", "*.md")).toBe(true);
    expect(matchGlob("readme.txt", "*.md")).toBe(false);
  });

  it("matches nested path with **", () => {
    expect(matchGlob("sub/deep.md", "**/*.md")).toBe(true);
    expect(matchGlob("deep.md", "**/*.md")).toBe(true);
  });

  it("matches directory prefix", () => {
    expect(matchGlob("sub/file.txt", "sub/*")).toBe(true);
    expect(matchGlob("other/file.txt", "sub/*")).toBe(false);
  });
});
