import { describe, expect, it } from "vitest";
import * as m from "./index.js";

describe("package entry", () => {
  it("exports public API", () => {
    expect(typeof m.buildKnowledge).toBe("function");
    expect(typeof m.compile).toBe("function");
    expect(typeof m.KnowledgeStorage).toBe("function");
    expect(typeof m.listSourceItems).toBe("function");
    expect(typeof m.parseDocument).toBe("function");
    expect(typeof m.parseMarkdown).toBe("function");
    expect(typeof m.parseText).toBe("function");
    expect(typeof m.parsePdf).toBe("function");
    expect(typeof m.matchGlob).toBe("function");
    expect(typeof m.ensureSections).toBe("function");
    expect(typeof m.splitSectionIntoChunks).toBe("function");
    expect(typeof m.search).toBe("function");
    expect(typeof m.planQuery).toBe("function");
    expect(typeof m.getKnowledgeStatus).toBe("function");
    expect(typeof m.createLogger).toBe("function");
  });
});
