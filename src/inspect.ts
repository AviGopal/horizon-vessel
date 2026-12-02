import { EXEC_TIMEOUT_MS, OUTPUT_CAP } from "./config";
import { checkCliTarget, checkHttpOrTcpTarget, readTcpBanner, runSandboxedCli } from "./ssrf";

export type TargetKind = "http" | "cli" | "tcp";

export function inferKind(target: string, explicit?: string): TargetKind {
  if (explicit === "http" || explicit === "cli" || explicit === "tcp") return explicit;
  if (target.startsWith("http://") || target.startsWith("https://")) return "http";
  if (target.startsWith("tcp://")) return "tcp";
  return "cli";
}

export async function inspectTarget(pointer: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const target = typeof pointer.target === "string" ? pointer.target.trim() : "";
  if (!target) return { status: 400, body: { error: "target is required" } };
  const kind = inferKind(target, typeof pointer.kind === "string" ? pointer.kind : undefined);

  if (kind === "cli") {
    const blocked = checkCliTarget(target);
    if (blocked) return { status: 403, body: { error: blocked } };
    const args = Array.isArray(pointer.args) ? pointer.args.map(String) : ["--help"];
    const res = await runSandboxedCli(target, args);
    return {
      status: 200,
      body: { shape: "targetDescriptor", target, kind, ok: res.ok, exit_code: res.exit_code, stdout: res.stdout, stderr: res.stderr },
    };
  }

  if (kind === "tcp") {
    const send = typeof pointer.send === "string" ? pointer.send : undefined;
    const res = await readTcpBanner(target, send);
    if (!res.ok && res.error?.startsWith("refusing")) return { status: 403, body: { error: res.error } };
    return { status: 200, body: { shape: "targetDescriptor", target, kind, ok: res.ok, banner: res.banner, ...(res.error ? { error: res.error } : {}) } };
  }

  const blocked = checkHttpOrTcpTarget(target);
  if (blocked) return { status: 403, body: { error: blocked } };
  const path = typeof pointer.path === "string" ? pointer.path : "";
  const url = path ? new URL(path, target).href : target;
  try {
    const r = await fetch(url, { method: "GET", signal: AbortSignal.timeout(EXEC_TIMEOUT_MS) });
    const text = (await r.text()).slice(0, OUTPUT_CAP);
    const headers: Record<string, string> = Object.create(null);
    for (const [k, v] of r.headers.entries()) headers[k] = v;
    return {
      status: 200,
      body: {
        shape: "targetDescriptor",
        target,
        kind: "http",
        url,
        http_status: r.status,
        content_type: r.headers.get("content-type") ?? "",
        headers,
        body: text,
      },
    };
  } catch (err) {
    return { status: 502, body: { error: `http inspect failed: ${String(err)}` } };
  }
}
