import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parseMarkdown } from "../markdown-parser.js";
import { parseText } from "../text-parser.js";
import { parseDocument } from "../parser.js";
import type { SourceItem } from "../../types/index.js";

const TMP_DIR = join(import.meta.dirname, "__tmp_parser_test__");

function makeItem(
  filename: string,
  contentType: "markdown" | "text" | "pdf",
): SourceItem {
  return {
    path: join(TMP_DIR, filename),
    contentType,
    fileSize: 100,
    hash: "abc123",
    updatedAt: new Date().toISOString(),
  };
}

beforeAll(() => {
  mkdirSync(TMP_DIR, { recursive: true });

  writeFileSync(
    join(TMP_DIR, "doc.md"),
    [
      "# Main Title",
      "",
      "Introduction paragraph.",
      "",
      "## Section One",
      "",
      "Content of section one.",
      "More content here.",
      "",
      "### Subsection 1.1",
      "",
      "Subsection content.",
      "",
      "## Section Two",
      "",
      "Content of section two.",
    ].join("\n"),
  );

  writeFileSync(
    join(TMP_DIR, "code.md"),
    [
      "# Code Example",
      "",
      "Some text before code.",
      "",
      "```markdown",
      "## This is not a heading",
      "```",
      "",
      "## Real Section",
      "",
      "After code block.",
    ].join("\n"),
  );

  writeFileSync(
    join(TMP_DIR, "notes.txt"),
    [
      "First paragraph line 1.",
      "First paragraph line 2.",
      "",
      "Second paragraph line 1.",
      "",
      "Third paragraph line 1.",
      "Third paragraph line 2.",
      "Third paragraph line 3.",
    ].join("\n"),
  );

  writeFileSync(join(TMP_DIR, "empty.md"), "");
  writeFileSync(join(TMP_DIR, "no-heading.md"), "Just some text without headings.\nAnother line.");
});

afterAll(() => {
  rmSync(TMP_DIR, { recursive: true, force: true });
});

describe("parseMarkdown", () => {
  it("splits by headings with correct levels", () => {
    const doc = parseMarkdown(makeItem("doc.md", "markdown"));

    expect(doc.title).toBe("Main Title");
    expect(doc.contentType).toBe("markdown");
    expect(doc.sections.length).toBe(4);

    expect(doc.sections[0].title).toBe("Main Title");
    expect(doc.sections[0].level).toBe(1);

    expect(doc.sections[1].title).toBe("Section One");
    expect(doc.sections[1].level).toBe(2);

    expect(doc.sections[2].title).toBe("Subsection 1.1");
    expect(doc.sections[2].level).toBe(3);

    expect(doc.sections[3].title).toBe("Section Two");
    expect(doc.sections[3].level).toBe(2);
  });

  it("tracks line numbers correctly", () => {
    const doc = parseMarkdown(makeItem("doc.md", "markdown"));

    expect(doc.sections[0].startLine).toBe(1);
    expect(doc.sections[1].startLine).toBe(5);
  });

  it("preserves section content", () => {
    const doc = parseMarkdown(makeItem("doc.md", "markdown"));

    expect(doc.sections[1].content).toContain("Content of section one");
    expect(doc.sections[1].content).toContain("More content here");
  });

  it("ignores headings inside code blocks", () => {
    const doc = parseMarkdown(makeItem("code.md", "markdown"));

    expect(doc.sections.length).toBe(2);
    expect(doc.sections[0].title).toBe("Code Example");
    expect(doc.sections[1].title).toBe("Real Section");
  });

  it("handles empty file", () => {
    const doc = parseMarkdown(makeItem("empty.md", "markdown"));
    expect(doc.sections.length).toBe(0);
    expect(doc.rawContent).toBe("");
  });

  it("handles file without headings", () => {
    const doc = parseMarkdown(makeItem("no-heading.md", "markdown"));
    expect(doc.sections.length).toBe(1);
    expect(doc.sections[0].title).toBe("(preamble)");
    expect(doc.sections[0].level).toBe(0);
  });

  it("extracts title from first H1", () => {
    const doc = parseMarkdown(makeItem("doc.md", "markdown"));
    expect(doc.title).toBe("Main Title");
  });

  it("falls back to filename when no heading", () => {
    const doc = parseMarkdown(makeItem("no-heading.md", "markdown"));
    expect(doc.title).toBe("Just some text without headings.");
  });
});

describe("parseText", () => {
  it("splits by blank lines into paragraphs", () => {
    const doc = parseText(makeItem("notes.txt", "text"));

    expect(doc.contentType).toBe("text");
    expect(doc.sections.length).toBe(3);

    expect(doc.sections[0].title).toBe("Paragraph 1");
    expect(doc.sections[0].content).toContain("First paragraph line 1");
    expect(doc.sections[0].content).toContain("First paragraph line 2");

    expect(doc.sections[1].title).toBe("Paragraph 2");
    expect(doc.sections[1].content).toContain("Second paragraph line 1");

    expect(doc.sections[2].title).toBe("Paragraph 3");
  });

  it("tracks line numbers", () => {
    const doc = parseText(makeItem("notes.txt", "text"));

    expect(doc.sections[0].startLine).toBe(1);
    expect(doc.sections[0].endLine).toBe(2);
    expect(doc.sections[1].startLine).toBe(4);
  });
});

describe("parseDocument", () => {
  it("dispatches to markdown parser", async () => {
    const doc = await parseDocument(makeItem("doc.md", "markdown"));
    expect(doc.contentType).toBe("markdown");
    expect(doc.sections.length).toBe(4);
  });

  it("dispatches to text parser", async () => {
    const doc = await parseDocument(makeItem("notes.txt", "text"));
    expect(doc.contentType).toBe("text");
    expect(doc.sections.length).toBe(3);
  });
});
