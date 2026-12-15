import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export interface GraduatedContext {
  resolve: (pointer: Record<string, unknown>) => Promise<{ ok: boolean; status: number; body: unknown }>;
  executeBound: (shape: string, pointer: Record<string, unknown>) => Promise<{ status: number; body: Record<string, unknown> }>;
}

export interface GraduatedResolver {
  shape_name: string;
  answer_shape: string;
  description: string;
  input_schema: Record<string, unknown>;
  consumes?: Array<{ shape: string; binds: Record<string, string> }>;
  mutates?: boolean;
  run: (args: Record<string, unknown>, ctx: GraduatedContext) => Promise<Record<string, unknown>>;
}

const RESERVED_GRADUATED = new Set([
  "target_inspect", "target_probe", "shape_bind", "target_watch",
  "record_read", "record_write", "world_changed", "gap", "outcome", "answer", "request", "due",
  "selection", "hop", "failure", "activity_template", "shape_schema", "requires", "rhythm", "credits",
]);

const SHAPE_NAME_RE = /^[A-Za-z][A-Za-z0-9_:-]{2,63}$/;

export const graduatedResolvers = new Map<string, GraduatedResolver>();

function isValidGraduatedResolver(v: unknown): v is GraduatedResolver {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.shape_name === "string" &&
    SHAPE_NAME_RE.test(r.shape_name) &&
    !RESERVED_GRADUATED.has(r.shape_name) &&
    typeof r.answer_shape === "string" &&
    SHAPE_NAME_RE.test(r.answer_shape) &&
    typeof r.description === "string" &&
    typeof r.input_schema === "object" &&
    r.input_schema !== null &&
    !Array.isArray(r.input_schema) &&
    typeof r.run === "function"
  );
}

export async function loadGraduatedResolvers(dir = import.meta.dir): Promise<GraduatedResolver[]> {
  const loaded: GraduatedResolver[] = [];
  if (!existsSync(dir)) return loaded;
  const entries = readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => e.name)
    .filter((name) =>
      (name.endsWith(".ts") || name.endsWith(".js")) &&
      name !== "index.ts" &&
      name !== "index.js" &&
      !name.endsWith(".d.ts") &&
      !name.includes(".test.") &&
      !name.includes(".spec."),
    )
    .sort((a, b) => a.localeCompare(b));

  for (const name of entries) {
    try {
      const mod = (await import(pathToFileURL(join(dir, name)).href)) as { default?: unknown; resolver?: unknown };
      const cand = mod.default ?? mod.resolver;
      if (isValidGraduatedResolver(cand)) {
        graduatedResolvers.set(cand.shape_name, cand);
        loaded.push(cand);
      }
    } catch (err) {
      console.warn(`[horizon-vessel] failed to load graduated resolver ${name}:`, err);
    }
  }
  return loaded;
}
