import { describe, expect, it } from "vitest";
import type { ParsedDocument, SourceItem } from "../../types/index.js";
import {
  compile,
  ensureSections,
  splitSectionIntoChunks,
  deriveTagsFromPath,
} from "../compiler.js";

const baseItem: SourceItem = {
  path: "/tmp/doc.md",
  contentType: "markdown",
  fileSize: 100,
  hash: "abc",
  updatedAt: "2025-01-01T00:00:00.000Z",
};

describe("ensureSections", () => {
  it("returns original sections when non-empty", () => {
    const parsed: ParsedDocument = {
      path: "/a.md",
      title: "T",
      contentType: "markdown",
      sections: [
        {
          title: "H",
          level: 1,
          startLine: 1,
          endLine: 2,
          content: "body",
        },
      ],
      rawContent: "# H\nbody",
    };
    expect(ensureSections(parsed)).toHaveLength(1);
  });

  it("synthesizes one section when empty sections but has raw content", () => {
    const parsed: ParsedDocument = {
      path: "/empty.md",
      title: "Only",
      contentType: "text",
      sections: [],
      rawContent: "hello world\n",
    };
    const s = ensureSections(parsed);
    expect(s).toHaveLength(1);
    expect(s[0]!.content).toContain("hello");
    expect(s[0]!.startLine).toBe(1);
  });
});

describe("deriveTagsFromPath", () => {
  it("returns directory segments and filename stem", () => {
    expect(deriveTagsFromPath("docs/design/readme.md")).toEqual(["docs", "design", "readme"]);
    expect(deriveTagsFromPath("a/b/c.txt")).toEqual(["a", "b", "c"]);
  });
  it("normalizes backslashes and deduplicates", () => {
    const tags = deriveTagsFromPath("docs\\design\\readme.md");
    expect(tags).toContain("docs");
    expect(tags).toContain("design");
    expect(tags).toContain("readme");
  });
});

describe("splitSectionIntoChunks", () => {
  it("splits long paragraph into chunks <= 500", () => {
    const para = "词".repeat(600);
    const chunks = splitSectionIntoChunks(para);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.length <= 500)).toBe(true);
  });

  it("merges short paragraphs", () => {
    const text = Array.from({ length: 5 }, () => "短.").join("\n\n");
    const chunks = splitSectionIntoChunks(text);
    expect(chunks.length).toBeLessThanOrEqual(3);
  });
});

describe("compile", () => {
  it("produces documentTags from path for each document", () => {
    const set = compile([{ parsed: { path: "/docs/design/foo.md", title: "F", contentType: "markdown", sections: [], rawContent: "" }, item: { ...baseItem, path: "/docs/design/foo.md" } }], "run-1");
    expect(set.documentTags).toHaveLength(1);
    expect(set.documentTags[0]!.tags).toContain("docs");
    expect(set.documentTags[0]!.tags).toContain("design");
    expect(set.documentTags[0]!.tags).toContain("foo");
  });

  it("produces document, sections, evidence with L1 abstract", () => {
    const parsed: ParsedDocument = {
      path: "/x.md",
      title: "Doc",
      contentType: "markdown",
      sections: [
        {
          title: "Intro",
          level: 1,
          startLine: 1,
          endLine: 5,
          content: "First sentence here. Second part.\n\nMore paragraph text for chunking.",
        },
      ],
      rawContent: "# Intro\n...",
    };
    const set = compile([{ parsed, item: baseItem }], "run-1");
    expect(set.documents).toHaveLength(1);
    expect(set.documents[0]!.parseStatus).toBe("success");
    expect(set.documents[0]!.buildRunId).toBe("run-1");
    expect(set.sections).toHaveLength(1);
    expect(set.sections[0]!.abstract).toBeTruthy();
    expect(set.sections[0]!.sectionType).toBe("heading");
    expect(set.evidenceChunks.length).toBeGreaterThan(0);
    expect(set.evidenceChunks[0]!.documentId).toBe(set.documents[0]!.id);
    expect(set.evidenceChunks[0]!.sectionId).toBe(set.sections[0]!.id);
  });

  it("uses page section type for pdf", () => {
    const parsed: ParsedDocument = {
      path: "/x.pdf",
      title: "P",
      contentType: "pdf",
      sections: [
        {
          title: "Page 1",
          level: 0,
          startLine: 0,
          endLine: 0,
          content: "x".repeat(250),
        },
      ],
      rawContent: "x".repeat(250),
    };
    const set = compile([{ parsed, item: { ...baseItem, contentType: "pdf" } }], "r");
    expect(set.sections[0]!.sectionType).toBe("page");
    expect(set.evidenceChunks[0]!.startLine).toBeNull();
  });
});
