import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { HORIZON_BIN_DIR } from "./config";
import { boundShapes, observedTargets, resolveDiscovery, writeWalRow } from "./bind";
import { executeDriver } from "./probe";

type Row = Record<string, unknown> & { id: string; seq: number; shape: string };
const SKIP_PORTS = new Set([22, 6379, 8000]);

export function parseProcNetTcp(txt: string): number[] {
  const ports = new Set<number>();
  for (const line of txt.split(/\r?\n/).slice(1)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 4 || cols[3] !== "0A") continue;
    const hexPort = cols[1]?.split(":")[1];
    if (!hexPort) continue;
    const port = Number.parseInt(hexPort, 16);
    if (!Number.isFinite(port) || port < 1 || port >= 32768) continue;
    if (SKIP_PORTS.has(port) || (port >= 8100 && port <= 8499)) continue;
    ports.add(port);
  }
  return [...ports].sort((a, b) => a - b);
}

export function discoverAmbientTargets(binDir = HORIZON_BIN_DIR): Array<{ target: string; kind: "http" | "cli"; slug: string }> {
  const out: Array<{ target: string; kind: "http" | "cli"; slug: string }> = [];
  try {
    const ports = parseProcNetTcp(readFileSync("/proc/net/tcp", "utf8"));
    for (const p of ports) out.push({ target: `http://127.0.0.1:${p}`, kind: "http", slug: `tcp-${p}` });
  } catch { /* non-linux test env */ }
  if (existsSync(binDir)) {
    for (const ent of readdirSync(binDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (ent.name.startsWith(".")) continue;
      const full = join(binDir, ent.name);
      try {
        const st = statSync(full);
        if (st.isFile() && (st.mode & 0o111) !== 0) {
          out.push({ target: full, kind: "cli", slug: `cli-${ent.name.replace(/[^a-zA-Z0-9_-]/g, "_")}` });
        }
      } catch { /* ignore */ }
    }
  }
  return out;
}

function unwrapRows(body: unknown): Row[] {
  if (Array.isArray(body)) return body as Row[];
  const c = (body as { content?: unknown } | null)?.content;
  return Array.isArray(c) ? (c as Row[]) : [];
}

function isDrifted(data: unknown): boolean {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return false;
  const o = data as Record<string, unknown>;
  if (o.drift === true || o.needs_attention === true || o.status === "degraded" || o.ok === false) return true;
  if (typeof o.pending_alerts === "number" && Number.isFinite(o.pending_alerts) && o.pending_alerts > 0) return true;
  return false;
}

export async function runWatch(pointer: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const doWrite = pointer.write !== false;
  const ambient = discoverAmbientTargets();
  const [gRes, hRes, sRes] = await Promise.all([
    resolveDiscovery({ type: "record_read", shape: "gap", stored: true }),
    resolveDiscovery({ type: "record_read", shape: "hop", where: { phase: "ended" } }),
    resolveDiscovery({ type: "record_read", shape: "selection" }),
  ]);
  const gaps = unwrapRows(gRes.body);
  const endedSels = new Set(unwrapRows(hRes.body).map((h) => String(h.selection_ref ?? "")));
  const sels = unwrapRows(sRes.body).filter((s) => s.role === "walk" && endedSels.has(s.id)).sort((a, b) => a.seq - b.seq);

  const latestGap = new Map<string, Row>();
  for (const g of gaps.filter((r) => typeof r.gap_id === "string").sort((a, b) => a.seq - b.seq)) {
    latestGap.set(String(g.gap_id), g);
  }
  const selForRoot = (rootId: string, afterSeq: number): Row | undefined =>
    sels.filter((s) => s.seq > afterSeq && String(s.root) === rootId).at(-1);

  let opened = 0;
  let closed = 0;
  const readBounds = [...boundShapes.values()].filter((b) => !b.mutates);

  for (const t of ambient) {
    const gid = `horizon:unmodeled:${t.slug}`;
    const prev = latestGap.get(gid);
    const bound = readBounds.find((b) => b.target === t.target);
    if (!bound) {
      if (doWrite && prev?.status !== "open") {
        const ok = await writeWalRow({
          shape: "gap", gap_id: gid, status: "open", walkable: true,
          category: "unmodeled_horizon", severity: "medium", target: t.target, kind: t.kind,
          summary: `Unmodeled ambient ${t.kind} target detected at ${t.target}. Inspect with target_inspect, probe a read driver_spec with target_probe, and bind a verified read shape with shape_bind (and record structural notes in concept-db if useful).`,
        }, "detector");
        if (ok) opened++;
      }
      continue;
    }
    if (prev?.status === "open") {
      const live = await executeDriver(bound.target, bound.driver_spec, Object.create(null), false);
      if (live.status === 200 && live.body.ok === true) {
        observedTargets.add(bound.target);
        const sel = selForRoot(prev.id, prev.seq);
        if (doWrite) {
          if (sel) {
            await writeWalRow({
              shape: "gapObservation", gap_id: gid, operational_verified: true,
              verified_selection_ref: sel.id, before: "failed", after: "passed",
              input_refs: [prev.id, sel.id],
            }, "detector");
          }
          const ok = await writeWalRow({
            shape: "gap", gap_id: gid, status: "closed", walkable: false,
            category: "unmodeled_horizon", target: t.target, closed_reason: "bound_shape_verified_live",
          }, "detector");
          if (ok) closed++;
        }
      }
    }
  }

  const polled: Array<Record<string, unknown>> = [];
  for (const b of readBounds) {
    const live = await executeDriver(b.target, b.driver_spec, Object.create(null), false);
    const ok = live.status === 200 && live.body.ok === true;
    const data = ok ? live.body.sample_output : undefined;
    if (ok) observedTargets.add(b.target);
    const drifted = ok && isDrifted(data);
    polled.push({ shape_name: b.shape_name, target: b.target, ok, drifted });
    const gid = `horizon:drift:${b.shape_name}`;
    const prev = latestGap.get(gid);
    if (drifted && prev?.status !== "open" && doWrite) {
      const w = await writeWalRow({
        shape: "gap", gap_id: gid, status: "open", walkable: true,
        category: "horizon_state_drift", severity: "medium", target: b.target, bound_shape: b.shape_name, observed: data,
        summary: `External target ${b.target} (${b.shape_name}) entered drifted state: ${JSON.stringify(data).slice(0, 400)}. Inspect/reconcile via bound shapes (reading before mutating) so target_watch observes recovery.`,
      }, "detector");
      if (w) opened++;
    } else if (ok && !drifted && prev?.status === "open" && doWrite) {
      const sel = selForRoot(prev.id, prev.seq);
      if (sel) {
        await writeWalRow({
          shape: "gapObservation", gap_id: gid, operational_verified: true,
          verified_selection_ref: sel.id, before: "failed", after: "passed",
          input_refs: [prev.id, sel.id],
        }, "detector");
      }
      const w = await writeWalRow({
        shape: "gap", gap_id: gid, status: "closed", walkable: false,
        category: "horizon_state_drift", target: b.target, bound_shape: b.shape_name, closed_reason: "external_state_reconciled",
      }, "detector");
      if (w) closed++;
    }
  }

  return {
    status: 200,
    body: { shape: "watchState", ok: true, ambient_count: ambient.length, bound_count: boundShapes.size, polled, opened, closed },
  };
}
