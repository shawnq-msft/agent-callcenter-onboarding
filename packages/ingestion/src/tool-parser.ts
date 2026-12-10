import { readFile } from "node:fs/promises";
import path from "node:path";
import yaml from "js-yaml";
import {
  ToolSpecSchema,
  type MockToolRule,
  type ToolSpec
} from "@cc-onboarding/shared";

interface MockEntry {
  defaultResponse?: unknown;
  rules?: Array<{ match?: Record<string, unknown>; response: unknown; latencyMs?: number }>;
}

function inferSensitivity(name: string, method?: string, tags?: string[]): ToolSpec["sensitivity"] {
  const lower = name.toLowerCase();
  const tagText = (tags ?? []).join(" ").toLowerCase();
  if (
    lower.includes("refund") ||
    lower.includes("escalat") ||
    lower.includes("ticket") ||
    lower.includes("cancel") ||
    lower.includes("opt_out") ||
    lower.includes("complaint") ||
    tagText.includes("sensitive")
  ) {
    return "sensitive";
  }
  if (
    method === "POST" ||
    method === "PUT" ||
    method === "PATCH" ||
    method === "DELETE" ||
    lower.includes("book") ||
    lower.includes("create") ||
    lower.includes("update") ||
    lower.includes("submit") ||
    lower.includes("send")
  ) {
    return "write";
  }
  return "read";
}

function parseOpenApiDocument(doc: Record<string, unknown>): ToolSpec[] {
  const paths = (doc.paths ?? {}) as Record<string, Record<string, Record<string, unknown>>>;
  const servers = (doc.servers ?? []) as Array<{ url?: string }>;
  const baseUrl = servers[0]?.url?.replace(/\/$/, "");
  const specs: ToolSpec[] = [];

  for (const [pathKey, pathItem] of Object.entries(paths)) {
    for (const httpMethod of ["get", "post", "put", "patch", "delete"]) {
      const op = pathItem[httpMethod];
      if (!op) continue;

      const rawName = String(
        op.operationId ?? `${httpMethod}_${pathKey.replace(/[^a-zA-Z0-9]+/g, "_")}`
      ).replace(/[^a-zA-Z0-9_-]/g, "_");
      const description = String(op.summary ?? op.description ?? `${httpMethod.toUpperCase()} ${pathKey}`);
      const tags = Array.isArray(op.tags) ? op.tags.map(String) : [];

      const properties: Record<string, unknown> = {};
      const required: string[] = [];

      // Query / path parameters
      if (Array.isArray(op.parameters)) {
        for (const p of op.parameters as Array<Record<string, unknown>>) {
          const pName = String(p.name ?? "");
          if (!pName) continue;
          const schema = (p.schema ?? { type: "string" }) as Record<string, unknown>;
          properties[pName] = {
            ...schema,
            description: p.description ?? schema.description
          };
          if (p.required === true) required.push(pName);
        }
      }

      // JSON requestBody schema
      const requestBody = op.requestBody as Record<string, unknown> | undefined;
      const content = requestBody?.content as Record<string, Record<string, unknown>> | undefined;
      const jsonSchema = content?.["application/json"]?.schema as Record<string, unknown> | undefined;
      if (jsonSchema && typeof jsonSchema === "object") {
        const bodyProps = (jsonSchema.properties ?? {}) as Record<string, unknown>;
        Object.assign(properties, bodyProps);
        if (Array.isArray(jsonSchema.required)) {
          for (const req of jsonSchema.required) {
            if (!required.includes(String(req))) required.push(String(req));
          }
        }
      }

      const methodUpper = httpMethod.toUpperCase() as "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
      specs.push(
        ToolSpecSchema.parse({
          name: rawName,
          description,
          parameters: {
            type: "object",
            properties,
            ...(required.length > 0 ? { required } : {})
          },
          executionMode: "mock",
          httpConfig:
            baseUrl && /^https?:\/\//i.test(baseUrl)
              ? { method: methodUpper, url: `${baseUrl}${pathKey}` }
              : undefined,
          sensitivity: inferSensitivity(rawName, methodUpper, tags),
          tags
        })
      );
    }
  }

  return specs;
}

function parseJsonOrMcpToolArray(rawItems: unknown[]): ToolSpec[] {
  const specs: ToolSpec[] = [];
  for (const item of rawItems) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const fn = (obj.function ?? obj) as Record<string, unknown>;
    const name = String(fn.name ?? "").replace(/[^a-zA-Z0-9_-]/g, "_");
    if (!name) continue;
    const description = String(fn.description ?? name);
    const parameters = (fn.parameters ??
      fn.inputSchema ?? {
        type: "object",
        properties: {}
      }) as Record<string, unknown>;
    const tags = Array.isArray(obj.tags) ? obj.tags.map(String) : [];

    specs.push(
      ToolSpecSchema.parse({
        name,
        description,
        parameters,
        executionMode: obj.executionMode === "http" ? "http" : "mock",
        sensitivity:
          obj.sensitivity === "read" || obj.sensitivity === "write" || obj.sensitivity === "sensitive"
            ? obj.sensitivity
            : inferSensitivity(name, undefined, tags),
        tags,
        mockRules: Array.isArray(obj.mockRules) ? (obj.mockRules as MockToolRule[]) : [],
        defaultMockResponse: obj.defaultMockResponse
      })
    );
  }
  return specs;
}

export function parseToolsContent(
  content: string,
  fileName: string,
  mocksMap?: Record<string, MockEntry>
): ToolSpec[] {
  const ext = path.extname(fileName).toLowerCase();
  const parsed =
    ext === ".yaml" || ext === ".yml"
      ? (yaml.load(content) as unknown)
      : (JSON.parse(content) as unknown);

  let specs: ToolSpec[] = [];
  if (Array.isArray(parsed)) {
    specs = parseJsonOrMcpToolArray(parsed);
  } else if (parsed && typeof parsed === "object") {
    const doc = parsed as Record<string, unknown>;
    if ("openapi" in doc || "swagger" in doc || "paths" in doc) {
      specs = parseOpenApiDocument(doc);
    } else if (Array.isArray(doc.tools)) {
      specs = parseJsonOrMcpToolArray(doc.tools);
    } else {
      specs = parseJsonOrMcpToolArray([doc]);
    }
  }

  if (mocksMap) {
    specs = specs.map((tool) => {
      const mock = mocksMap[tool.name];
      if (!mock) return tool;
      return ToolSpecSchema.parse({
        ...tool,
        mockRules: (mock.rules ?? []).map((r) => ({
          match: r.match ?? {},
          response: r.response,
          latencyMs: r.latencyMs
        })),
        defaultMockResponse: mock.defaultResponse ?? tool.defaultMockResponse
      });
    });
  }

  return specs;
}

export async function parseToolsFile(
  filePath: string,
  mocksFilePath?: string
): Promise<ToolSpec[]> {
  const raw = await readFile(filePath, "utf8");
  let mocksMap: Record<string, MockEntry> | undefined;
  if (mocksFilePath) {
    const mocksRaw = await readFile(mocksFilePath, "utf8");
    mocksMap = JSON.parse(mocksRaw) as Record<string, MockEntry>;
  }
  return parseToolsContent(raw, path.basename(filePath), mocksMap);
}
