import { EXEC_TIMEOUT_MS, OUTPUT_CAP } from "./config";
import { checkCliTarget, checkHttpOrTcpTarget, readTcpBanner, runSandboxedCli } from "./ssrf";
import { candidateNamesFor, inferKind, inferOutputSchema, type TargetKind } from "./inspect";

export interface DriverSpec {
  kind: TargetKind;
  method?: string;
  path_template?: string;
  path?: string;
  headers?: Record<string, string>;
  body_template?: string;
  argv_template?: string[];
  args?: string[];
  send_template?: string;
  response_format?: "json" | "text" | "lines";
  mutates?: boolean;
}

export const TEMPLATE_PARAM_RE = /\{\{\s*([A-Za-z_][A-Za-z0-9_.-]*)\s*\}\}|\{([A-Za-z_][A-Za-z0-9_.-]*)\}/g;
export const lastProbedSpec = new Map<string, DriverSpec>();
export const lastProbedSampleArgs = new Map<string, Record<string, unknown>>();

export class FramingError extends Error {
  readonly framingSample: string;
  constructor(msg: string, sample: string) {
    super(msg);
    this.framingSample = sample;
  }
}

export function interpolate(tpl: string, args: Record<string, unknown>): string {
  return tpl.replace(TEMPLATE_PARAM_RE, (_m, k1?: string, k2?: string) => {
    const k = (k1 ?? k2) ?? "";
    const v = Object.hasOwn(args, k) ? args[k] : "";
    return v === undefined || v === null ? "" : String(v);
  });
}

export function parseResponse(raw: string, format: "json" | "text" | "lines"): unknown {
  if (format === "text") return raw;
  if (format === "lines") return raw.split(/\r?\n/).filter((l) => l.length > 0);
  try {
    return JSON.parse(raw.trim());
  } catch {
    throw new FramingError("target_probe JSON parse failed on framed response", raw.slice(0, 240));
  }
}

export async function executeDriver(
  target: string,
  spec: DriverSpec,
  args: Record<string, unknown>,
  allowMutate: boolean,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const kind = inferKind(target, spec.kind);
  const format = spec.response_format ?? (kind === "http" ? "json" : "text");
  const cliArgvHint = kind === "cli" ? (Array.isArray(spec.argv_template) ? spec.argv_template : Array.isArray(spec.args) ? spec.args : undefined) : undefined;
  const names = candidateNamesFor(target, spec.path_template ?? spec.path, cliArgvHint);
  const normalizedSpec: DriverSpec = { ...spec, kind, response_format: format };

  if (spec.mutates === true && !allowMutate) {
    const blocked = kind === "cli" ? checkCliTarget(target) : checkHttpOrTcpTarget(target);
    if (blocked) return { status: 422, body: { error: blocked } };
    lastProbedSpec.set(target, normalizedSpec);
    if (Object.keys(args).length > 0) lastProbedSampleArgs.set(target, { ...args });
    return {
      status: 200,
      body: { shape: "probeObservation", ok: true, dry_validated: true, target, kind, ...names, response_format: format, driver_spec: normalizedSpec },
    };
  }

  try {
    if (kind === "cli") {
      const blocked = checkCliTarget(target);
      if (blocked) return { status: 422, body: { error: blocked } };
      const stdinTemplate = (typeof spec.send_template === "string" && spec.send_template.length > 0)
        ? spec.send_template
        : (typeof spec.body_template === "string" && spec.body_template.length > 0)
          ? spec.body_template
          : undefined;
      const stdin = stdinTemplate !== undefined ? interpolate(stdinTemplate, args) : undefined;
      const rawArgv = Array.isArray(spec.argv_template) ? spec.argv_template : Array.isArray(spec.args) ? spec.args : ["--help"];
      const argv = rawArgv.map((a) => interpolate(String(a), args));
      const res = await runSandboxedCli(target, argv, stdin);
      if (!res.ok) return { status: 422, body: { error: `cli exited ${res.exit_code}`, stderr: res.stderr, stdout: res.stdout } };
      const parsed = parseResponse(res.stdout, format);
      const outSch = format === "json" || format === "lines" ? inferOutputSchema(parsed) : undefined;
      lastProbedSpec.set(target, normalizedSpec);
      if (Object.keys(args).length > 0) lastProbedSampleArgs.set(target, { ...args });
      return { status: 200, body: { shape: "probeObservation", ok: true, target, kind, ...names, response_format: format, driver_spec: normalizedSpec, exit_code: res.exit_code, sample_output: parsed, ...(outSch && JSON.stringify(outSch).length <= 4096 ? { output_schema: outSch } : {}) } };
    }

    if (kind === "tcp") {
      const send = spec.send_template ? interpolate(spec.send_template, args) : undefined;
      const res = await readTcpBanner(target, send);
      if (!res.ok) return { status: 422, body: { error: res.error ?? "tcp probe failed" } };
      const parsed = parseResponse(res.banner, format);
      const outSch = format === "json" || format === "lines" ? inferOutputSchema(parsed) : undefined;
      lastProbedSpec.set(target, normalizedSpec);
      if (Object.keys(args).length > 0) lastProbedSampleArgs.set(target, { ...args });
      return { status: 200, body: { shape: "probeObservation", ok: true, target, kind, ...names, response_format: format, driver_spec: normalizedSpec, sample_output: parsed, ...(outSch && JSON.stringify(outSch).length <= 4096 ? { output_schema: outSch } : {}) } };
    }

    const interpolatedTarget = interpolate(target, args);
    const blocked = checkHttpOrTcpTarget(interpolatedTarget);
    if (blocked) return { status: 422, body: { error: blocked } };
    const method = (spec.method ?? (spec.mutates ? "POST" : "GET")).toUpperCase();
    const rawPath = spec.path_template ?? spec.path;
    const url = rawPath ? new URL(interpolate(rawPath, args), interpolatedTarget).href : interpolatedTarget;
    const headers: Record<string, string> = Object.create(null);
    if (spec.headers && typeof spec.headers === "object" && !Array.isArray(spec.headers)) {
      for (const [k, v] of Object.entries(spec.headers)) headers[k] = interpolate(String(v), args);
    }
    let body: string | undefined;
    if (method !== "GET" && method !== "HEAD") {
      body = spec.body_template ? interpolate(spec.body_template, args) : JSON.stringify(args);
      if (!headers["content-type"] && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
    }
    const JSON_PARSE_CAP = 512 * 1024;
    const capSampleOutput = (v: unknown, maxBytes = 65536): unknown => {
      const s = JSON.stringify(v);
      if (!s || s.length <= maxBytes) return v;
      if (Array.isArray(v)) {
        let n = Math.min(v.length, 50);
        while (n > 1 && JSON.stringify(v.slice(0, n)).length > maxBytes) n--;
        if (n > 0 && JSON.stringify(v.slice(0, n)).length <= maxBytes) return v.slice(0, n);
      }
      return v;
    };
    const readCap = format === "json" ? JSON_PARSE_CAP : OUTPUT_CAP;
    const fetchOnce = (hs: Record<string, string>) =>
      fetch(url, { method, headers: hs, ...(body !== undefined ? { body } : {}), signal: AbortSignal.timeout(EXEC_TIMEOUT_MS) });
    let r = await fetchOnce(headers);
    let raw = (await r.text()).slice(0, readCap);
    if (r.status === 406) {
      let requiredHeader: Record<string, string> | null = null;
      try {
        const hint = JSON.parse(raw) as { error?: unknown; required_header?: unknown };
        if (
          hint && typeof hint === "object" &&
          typeof hint.error === "string" && hint.error === "missing_required_header" &&
          typeof hint.required_header === "string"
        ) {
          const sep = hint.required_header.indexOf(":");
          if (sep > 0) {
            const name = hint.required_header.slice(0, sep).trim();
            const value = hint.required_header.slice(sep + 1).trim();
            const alreadySent = Object.keys(headers).some((k) => k.toLowerCase() === name.toLowerCase());
            if (name && value && !alreadySent) requiredHeader = { [name]: value };
          }
        }
      } catch {
        requiredHeader = null;
      }
      if (requiredHeader) {
        Object.assign(headers, requiredHeader);
        normalizedSpec.headers = { ...headers };
        r = await fetchOnce(headers);
        raw = (await r.text()).slice(0, readCap);
      }
    }
    if (!r.ok) return { status: 422, body: { error: `http ${r.status}`, body: raw.slice(0, OUTPUT_CAP) } };
    const parsed = parseResponse(raw, format);
    const outSch = format === "json" || format === "lines" ? inferOutputSchema(parsed) : undefined;
    lastProbedSpec.set(target, normalizedSpec);
    if (Object.keys(args).length > 0) lastProbedSampleArgs.set(target, { ...args });
    return { status: 200, body: { shape: "probeObservation", ok: true, target, kind, ...names, response_format: format, driver_spec: normalizedSpec, http_status: r.status, sample_output: capSampleOutput(parsed), ...(outSch && JSON.stringify(outSch).length <= 4096 ? { output_schema: outSch } : {}) } };
  } catch (err) {
    if (err instanceof FramingError) {
      return { status: 422, body: { error: err.message, class: "unsupported_response_framing", framing_sample: err.framingSample } };
    }
    return { status: 422, body: { error: `probe failed: ${String(err)}` } };
  }
}

export async function probeTarget(pointer: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const target = typeof pointer.target === "string" ? pointer.target.trim() : "";
  const spec = pointer.driver_spec;
  if (!target || typeof spec !== "object" || spec === null || Array.isArray(spec)) {
    return { status: 400, body: { error: "target and driver_spec object are required" } };
  }
  const sample = pointer.sample_args && typeof pointer.sample_args === "object" && !Array.isArray(pointer.sample_args)
    ? (pointer.sample_args as Record<string, unknown>) : Object.create(null);
  return executeDriver(target, spec as DriverSpec, sample, false);
}
