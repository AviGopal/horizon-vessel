import { OUTPUT_CAP } from "./config";
import { checkCliTarget, checkHttpOrTcpTarget, readTcpBanner, runSandboxedCli } from "./ssrf";

export type TargetKind = "http" | "cli" | "tcp";

export function inferOutputSchema(sample: unknown, depth = 0): Record<string, unknown> {
  if (sample === null) return { type: "null" };
  if (typeof sample === "boolean") return { type: "boolean" };
  if (typeof sample === "number") return Number.isInteger(sample) ? { type: "integer" } : { type: "number" };
  if (typeof sample === "string") {
    if (/^https?:\/\//i.test(sample)) return { type: "string", format: "uri" };
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(sample)) return { type: "string", format: "date-time" };
    return { type: "string" };
  }
  if (Array.isArray(sample)) {
    if (sample.length === 0 || depth >= 4) return { type: "array" };
    const head = sample.slice(0, 5);
    if (head.every((el) => typeof el === "object" && el !== null && !Array.isArray(el))) {
      const objs = head as Array<Record<string, unknown>>;
      const keySet = new Set<string>();
      for (const o of objs) for (const k of Object.keys(o)) if (keySet.size < 24) keySet.add(k);
      const keys = [...keySet].sort();
      const required = keys.filter((k) => objs.every((o) => Object.hasOwn(o, k) && o[k] !== undefined));
      const properties: Record<string, unknown> = {};
      for (const k of keys) {
        const firstVal = objs.find((o) => Object.hasOwn(o, k) && o[k] !== undefined)?.[k];
        properties[k] = inferOutputSchema(firstVal, depth + 1);
      }
      return {
        type: "array",
        items: { type: "object", ...(required.length > 0 ? { required } : {}), properties },
      };
    }
    const itemSchemas = head.map((el) => inferOutputSchema(el, depth + 1));
    const types = new Set(itemSchemas.map((s) => String(s.type ?? "")));
    if (types.size === 1) return { type: "array", items: itemSchemas[0] };
    return { type: "array" };
  }
  if (typeof sample === "object") {
    if (depth >= 4) return { type: "object" };
    const o = sample as Record<string, unknown>;
    const keys = Object.keys(o).sort().slice(0, 24);
    const properties: Record<string, unknown> = {};
    for (const k of keys) properties[k] = inferOutputSchema(o[k], depth + 1);
    return { type: "object", ...(keys.length > 0 ? { required: keys } : {}), properties };
  }
  return {};
}

export function inferKind(target: string, explicit?: string): TargetKind {
  if (explicit === "http" || explicit === "cli" || explicit === "tcp") return explicit;
  if (target.startsWith("http://") || target.startsWith("https://")) return "http";
  if (target.startsWith("tcp://")) return "tcp";
  return "cli";
}

function cleanPathSlug(raw: string): string {
  return raw
    .replace(/[?#].*$/, "")
    .replace(/\{\{[^}]*\}\}|\{[^{}]*\}/g, "")
    .replace(/\.(json|xml|rss|atom|txt|html|csv)$/i, "")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 20);
}

export function candidateNamesFor(
  target: string,
  pathHint?: string,
  argsHint?: string[],
): { candidate_shape_name: string; candidate_answer_shape: string } {
  const loopHttp = target.match(/^(?:https?|tcp):\/\/127\.0\.0\.1:(\d+)(\/[^?#]*)?/);
  if (loopHttp) {
    const port = loopHttp[1]!;
    const inlinePath = loopHttp[2] ?? "";
    const eff = pathHint ? (pathHint.startsWith("/") ? pathHint : `${inlinePath}/${pathHint}`) : inlinePath;
    const ps = cleanPathSlug(eff);
    const s = (ps ? `tcp_${port}_${ps}` : `tcp_${port}`).slice(0, 42);
    return { candidate_shape_name: `hz_${s}`, candidate_answer_shape: `hz_${s}Out` };
  }
  const httpMatch = target.match(/^https?:\/\/([^/?#]+)(\/[^?#]*)?/);
  if (httpMatch) {
    const hostRaw = httpMatch[1]!;
    const inlinePath = httpMatch[2] ?? "";
    const hostSlug = hostRaw
      .replace(/\.(com|org|net|io|dev|app|gov|edu)(:\d+)?$/i, "$2")
      .replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 20);
    const eff = pathHint ? (pathHint.startsWith("/") ? pathHint : `${inlinePath}/${pathHint}`) : inlinePath;
    const pathSlug = cleanPathSlug(eff);
    const s = [hostSlug, pathSlug].filter(Boolean).join("_").replace(/^_+|_+$/g, "").slice(0, 42) || "target";
    return { candidate_shape_name: `hz_${s}`, candidate_answer_shape: `hz_${s}Out` };
  }
  const base = target
    .replace(/^\/.*\//, "cli_")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const argTokens = (argsHint ?? [])
    .map((a) => String(a).trim())
    .filter((a) => a.length > 0 && a !== "--help" && !/^[{<].*[}>]$/.test(a))
    .map((a) => a.replace(/^--?/, "").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, ""))
    .filter((a) => a.length > 0);
  const combined = [base, ...argTokens].filter(Boolean).join("_").replace(/^_+|_+$/g, "");
  const s = combined.slice(0, 42) || "target";
  return { candidate_shape_name: `hz_${s}`, candidate_answer_shape: `hz_${s}Out` };
}

const INSPECT_INITIAL_TIMEOUT_MS = 4500;
const INSPECT_RETRY_TIMEOUT_MS = 9000;

export async function inspectTarget(pointer: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const target = typeof pointer.target === "string" ? pointer.target.trim() : "";
  if (!target) return { status: 400, body: { error: "target is required" } };
  const kind = inferKind(target, typeof pointer.kind === "string" ? pointer.kind : undefined);
  const names = candidateNamesFor(target, typeof pointer.path === "string" ? pointer.path : undefined);

  if (kind === "cli") {
    const blocked = checkCliTarget(target);
    if (blocked) return { status: 422, body: { error: blocked } };
    const args = Array.isArray(pointer.args) ? pointer.args.map(String) : ["--help"];
    const res = await runSandboxedCli(target, args);
    const hasStatusJson = res.stdout.includes("--status-json");
    let cliOutSchema: Record<string, unknown> | undefined;
    try {
      const parsedCli = JSON.parse(res.stdout.trim());
      const sch = inferOutputSchema(parsedCli);
      if (JSON.stringify(sch).length <= 4096) cliOutSchema = sch;
    } catch { /* non-JSON stdout */ }
    return {
      status: 200,
      body: {
        shape: "targetDescriptor", target, kind, ...names,
        discovered_read_arg: hasStatusJson ? "--status-json" : "--help",
        response_format: hasStatusJson || cliOutSchema !== undefined ? "json" : "text",
        ...(cliOutSchema ? { output_schema: cliOutSchema } : {}),
        ok: res.ok, exit_code: res.exit_code, stdout: res.stdout, stderr: res.stderr,
      },
    };
  }

  if (kind === "tcp") {
    const send = typeof pointer.send === "string" ? pointer.send : undefined;
    const res = await readTcpBanner(target, send);
    if (!res.ok && res.error?.startsWith("refusing")) return { status: 422, body: { error: res.error } };
    return {
      status: 200,
      body: {
        shape: "targetDescriptor", target, kind, ...names, response_format: "text",
        ok: res.ok, banner: res.banner, ...(res.error ? { error: res.error } : {}),
      },
    };
  }

  const blocked = checkHttpOrTcpTarget(target);
  if (blocked) return { status: 422, body: { error: blocked } };
  const path = typeof pointer.path === "string" ? pointer.path : "";
  const url = path ? new URL(path, target).href : target;
  try {
    let r: Awaited<ReturnType<typeof fetch>>;
    try {
      r = await fetch(url, { method: "GET", signal: AbortSignal.timeout(INSPECT_INITIAL_TIMEOUT_MS) });
    } catch (fetchErr) {
      if (fetchErr instanceof Error && (fetchErr.name === "TimeoutError" || fetchErr.name === "AbortError")) {
        r = await fetch(url, { method: "GET", signal: AbortSignal.timeout(INSPECT_RETRY_TIMEOUT_MS) });
      } else {
        throw fetchErr;
      }
    }
    const text = (await r.text()).slice(0, OUTPUT_CAP);
    const headers: Record<string, string> = Object.create(null);
    for (const [k, v] of r.headers.entries()) headers[k] = v;
    const ct = r.headers.get("content-type") ?? "";
    let discoveredReadPath = "/";
    let httpOutSchema: Record<string, unknown> | undefined;
    try {
      const parsed = JSON.parse(text.trim()) as unknown;
      const sch = inferOutputSchema(parsed);
      if (JSON.stringify(sch).length <= 4096) httpOutSchema = sch;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && typeof (parsed as Record<string, unknown>).read_path === "string" && String((parsed as Record<string, unknown>).read_path).startsWith("/")) {
        discoveredReadPath = String((parsed as Record<string, unknown>).read_path);
      }
    } catch { /* non-JSON root body */ }
    const looksJson = ct.includes("json") || text.trim().startsWith("{") || text.trim().startsWith("[");
    return {
      status: 200,
      body: {
        shape: "targetDescriptor", target, kind: "http", ...names, url,
        default_method: "GET",
        discovered_read_path: discoveredReadPath,
        response_format: looksJson ? "json" : "text",
        ...(httpOutSchema ? { output_schema: httpOutSchema } : {}),
        http_status: r.status, content_type: ct, headers, body: text,
      },
    };
  } catch (err) {
    return { status: 422, body: { error: `http inspect failed: ${String(err)}` } };
  }
}
