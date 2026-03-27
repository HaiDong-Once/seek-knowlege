import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync, existsSync } from "node:fs";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { openStorage } from "./shared/storage.js";
import { createLogger } from "@knowledge/core";

/**
 * 从项目根目录加载 .env 文件到 process.env（不覆盖已有值）。
 * 零依赖实现，仅处理 KEY=VALUE 和 # 注释。
 */
function loadEnvFile(dir: string): void {
  const envPath = join(dir, ".env");
  if (!existsSync(envPath)) return;
  const content = readFileSync(envPath, "utf-8");
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx < 1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let value = trimmed.slice(eqIdx + 1).trim();
    // Strip surrounding quotes
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    // Don't override existing env vars
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}
import {
  KNOWLEDGE_STATUS_TOOL,
  runKnowledgeStatus,
} from "./tools/knowledge-status.js";
import {
  KNOWLEDGE_SEARCH_TOOL,
  KnowledgeSearchParamsSchema,
  runKnowledgeSearch,
} from "./tools/knowledge-search.js";
import {
  KNOWLEDGE_BUILD_TOOL,
  KnowledgeBuildParamsSchema,
  runKnowledgeBuild,
} from "./tools/knowledge-build.js";
import {
  KNOWLEDGE_EXPLAIN_TOOL,
  KnowledgeExplainParamsSchema,
  runKnowledgeExplain,
} from "./tools/knowledge-explain.js";

function resolveWorkspaceRoot(): string {
  if (process.env.KNOWLEDGE_WORKSPACE_ROOT) {
    return resolve(process.env.KNOWLEDGE_WORKSPACE_ROOT);
  }

  if (process.env.INIT_CWD) {
    return resolve(process.env.INIT_CWD);
  }

  // Cursor 启动 MCP 时的 process.cwd() 可能不是项目根目录，因此优先按当前文件位置回推。
  return resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
}

const cwd = resolveWorkspaceRoot();
loadEnvFile(cwd);
const storage = openStorage(cwd);
await storage.initSchema();

const server = new Server(
  {
    name: "knowledge-retrieval",
    version: "0.1.0",
  },
  {
    capabilities: {
      tools: {},
    },
  },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: KNOWLEDGE_STATUS_TOOL.name,
      description: KNOWLEDGE_STATUS_TOOL.description,
      inputSchema: KNOWLEDGE_STATUS_TOOL.inputSchema,
    },
    {
      name: KNOWLEDGE_SEARCH_TOOL.name,
      description: KNOWLEDGE_SEARCH_TOOL.description,
      inputSchema: KNOWLEDGE_SEARCH_TOOL.inputSchema,
    },
    {
      name: KNOWLEDGE_BUILD_TOOL.name,
      description: KNOWLEDGE_BUILD_TOOL.description,
      inputSchema: KNOWLEDGE_BUILD_TOOL.inputSchema,
    },
    {
      name: KNOWLEDGE_EXPLAIN_TOOL.name,
      description: KNOWLEDGE_EXPLAIN_TOOL.description,
      inputSchema: KNOWLEDGE_EXPLAIN_TOOL.inputSchema,
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  const raw = (args ?? {}) as Record<string, unknown>;

  try {
    if (name === "knowledge_status") {
      const result = runKnowledgeStatus(storage);
      return {
        content: [{ type: "text" as const, text: JSON.stringify(result) }],
      };
    }

    if (name === "knowledge_search") {
      const logger = createLogger({
        rootDir: cwd,
        console: false,
        context: {
          caller: "mcp",
          tool: "knowledge_search",
        },
      });
      let parsed = false;
      try {
        const searchParams = KnowledgeSearchParamsSchema.parse(raw);
        parsed = true;
        const result = await runKnowledgeSearch(storage, searchParams, { logger });
        return {
          content: [{ type: "text" as const, text: JSON.stringify(result) }],
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!parsed) {
          logger.logEvent("unexpected_error", {
            query: typeof raw.query === "string" ? raw.query.trim() : "",
            error: message.slice(0, 500),
          });
        }
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({ error: message }),
            },
          ],
          isError: true,
        };
      }
    }

    if (name === "knowledge_build") {
      const parsed = KnowledgeBuildParamsSchema.parse(raw);
      const result = await runKnowledgeBuild(storage, cwd, parsed);
      return {
        content: [{ type: "text" as const, text: JSON.stringify(result) }],
      };
    }

    if (name === "knowledge_explain") {
      const logger = createLogger({
        rootDir: cwd,
        console: false,
        context: {
          caller: "mcp",
          tool: "knowledge_explain",
        },
      });
      let parsed = false;
      try {
        const explainParams = KnowledgeExplainParamsSchema.parse(raw);
        parsed = true;
        const result = await runKnowledgeExplain(storage, explainParams, { logger });
        return {
          content: [{ type: "text" as const, text: JSON.stringify(result) }],
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!parsed) {
          logger.logEvent("unexpected_error", {
            query: typeof raw.query === "string" ? raw.query.trim() : "",
            error: message.slice(0, 500),
          });
        }
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({ error: message }),
            },
          ],
          isError: true,
        };
      }
    }

    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({ error: `Unknown tool: ${name}` }),
        },
      ],
      isError: true,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({ error: message }),
        },
      ],
      isError: true,
    };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
