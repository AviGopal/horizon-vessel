import { realpathSync } from "node:fs";
import { EXEC_TIMEOUT_MS, OUTPUT_CAP } from "./config";

const BLOCKED_PORTS = new Set([22, 6379, 8000]);
const BLOCKED_PREFIXES = ["/vessels", "/workspace", "/etc/substrate"];
const SETPRIV_ARGS = ["--reuid=65534", "--regid=65534", "--clear-groups", "--inh-caps=-all", "--bounding-set=-all", "--no-new-privs"];

export function checkHttpOrTcpTarget(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw); } catch { return `invalid target URL: ${raw}`; }
  if (!["http:", "https:", "tcp:"].includes(u.protocol)) return `unsupported protocol: ${u.protocol}`;
  const host = u.hostname.toLowerCase();
  if (host === "169.254.169.254" || host.startsWith("169.254.")) return "cloud metadata address blocked";
  const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
  if (!Number.isFinite(port) || port < 1 || port > 65535) return `invalid port: ${u.port}`;
  if (BLOCKED_PORTS.has(port) || (port >= 8080 && port <= 8599)) {
    return `refusing internal substrate control port ${port}`;
  }
  return null;
}

export function checkCliTarget(binPath: string): string | null {
  if (!binPath || !binPath.startsWith("/")) return "CLI target must be an absolute path";
  let resolved = binPath;
  try { resolved = realpathSync(binPath); } catch { /* checked at exec */ }
  for (const pfx of BLOCKED_PREFIXES) {
    if (binPath.startsWith(pfx) || resolved.startsWith(pfx)) return `refusing protected path: ${binPath}`;
  }
  return null;
}

export function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = Object.create(null);
  env.PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
  env.HOME = "/tmp";
  env.TMPDIR = "/tmp";
  env.LANG = "C.UTF-8";
  return env;
}

export async function runSandboxedCli(
  binPath: string,
  args: string[],
  stdin?: string,
  timeoutMs: number = EXEC_TIMEOUT_MS,
): Promise<{ ok: boolean; exit_code: number; stdout: string; stderr: string }> {
  const blocked = checkCliTarget(binPath);
  if (blocked) return { ok: false, exit_code: 126, stdout: "", stderr: blocked };
  const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
  let useSetPriv = isRoot;
  if (useSetPriv) {
    try {
      const probe = Bun.spawn(
        ["setpriv", ...SETPRIV_ARGS, "--", "/bin/true"],
        { stdin: "ignore", stdout: "pipe", stderr: "pipe", env: cleanEnv() },
      );
      const [probeCode] = await Promise.all([
        probe.exited,
        new Response(probe.stdout).text(),
        new Response(probe.stderr).text(),
      ] as const);
      useSetPriv = probeCode === 0;
    } catch {
      useSetPriv = false;
    }
  }
  const cmd = useSetPriv ? ["setpriv", ...SETPRIV_ARGS, "--", binPath, ...args] : [binPath, ...args];
  const proc = Bun.spawn(cmd, { stdin: stdin === undefined ? "ignore" : "pipe", stdout: "pipe", stderr: "pipe", env: cleanEnv() });
  if (stdin !== undefined && proc.stdin) {
    proc.stdin.write(stdin);
    await proc.stdin.end();
  }
  let outBuf = "";
  let errBuf = "";
  let timedOut = false;
  const outReader = proc.stdout.getReader();
  const errReader = proc.stderr.getReader();
  const drain = async (reader: ReadableStreamDefaultReader<Uint8Array>, onChunk: (s: string) => void): Promise<void> => {
    const dec = new TextDecoder();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) onChunk(dec.decode(value, { stream: true }));
      }
      const tail = dec.decode();
      if (tail) onChunk(tail);
    } catch { /* cancelled on timeout */ }
  };
  const drainOut = drain(outReader, (s) => { if (outBuf.length < OUTPUT_CAP) outBuf = (outBuf + s).slice(0, OUTPUT_CAP); });
  const drainErr = drain(errReader, (s) => { if (errBuf.length < OUTPUT_CAP) errBuf = (errBuf + s).slice(0, OUTPUT_CAP); });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<{ timedOut: true }>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      try { proc.kill(9); } catch { /* ignore */ }
      try { void outReader.cancel(); } catch { /* ignore */ }
      try { void errReader.cancel(); } catch { /* ignore */ }
      resolve({ timedOut: true });
    }, timeoutMs);
  });
  try {
    const res = await Promise.race([
      Promise.all([drainOut, drainErr, proc.exited]).then(([, , exitCode]) => ({ timedOut: false as const, exitCode })),
      timeoutPromise,
    ]);
    if (res.timedOut || timedOut) {
      return {
        ok: false,
        exit_code: 124,
        stdout: outBuf.slice(0, OUTPUT_CAP),
        stderr: ((errBuf ? `${errBuf}\n` : "") + `CLI timed out after ${timeoutMs}ms`).slice(0, OUTPUT_CAP),
      };
    }
    return {
      ok: res.exitCode === 0,
      exit_code: res.exitCode,
      stdout: outBuf.slice(0, OUTPUT_CAP),
      stderr: errBuf.slice(0, OUTPUT_CAP),
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function readTcpBanner(target: string, send?: string): Promise<{ ok: boolean; banner: string; error?: string }> {
  const blocked = checkHttpOrTcpTarget(target);
  if (blocked) return { ok: false, banner: "", error: blocked };
  const u = new URL(target);
  const port = Number(u.port || 80);
  return new Promise((resolve) => {
    let chunks = "";
    let done = false;
    const finish = (ok: boolean, error?: string) => {
      if (done) return;
      done = true;
      resolve({ ok, banner: chunks.slice(0, OUTPUT_CAP), ...(error ? { error } : {}) });
    };
    const t = setTimeout(() => finish(chunks.length > 0, chunks.length > 0 ? undefined : "tcp timeout"), 2000);
    Bun.connect({
      hostname: u.hostname,
      port,
      socket: {
        open(s) { if (send) s.write(send); },
        data(s, d) {
          chunks += Buffer.from(d).toString("utf8");
          if (chunks.length >= OUTPUT_CAP || chunks.includes("\n")) { clearTimeout(t); s.end(); finish(true); }
        },
        close() { clearTimeout(t); finish(chunks.length > 0); },
        error(_s, err) { clearTimeout(t); finish(false, String(err)); },
      },
    }).catch((err) => { clearTimeout(t); finish(false, String(err)); });
  });
}
