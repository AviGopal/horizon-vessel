import { VESSEL_ID } from "./config";
import { resolveDiscovery, writeWalRow } from "./bind";
import { executeDriver, type DriverSpec } from "./probe";

type Row = Record<string, unknown> & { id: string; seq: number; shape: string };

const unwrapRows = (body: unknown): Row[] => {
  if (Array.isArray(body)) return body as Row[];
  const b = body as { content?: unknown; rows?: unknown } | null;
  if (Array.isArray(b?.content)) return b.content as Row[];
  if (Array.isArray(b?.rows)) return b.rows as Row[];
  return [];
};

export async function verifyServedCapabilities(
  execFn: typeof executeDriver = executeDriver,
  resolveFn: typeof resolveDiscovery = resolveDiscovery,
  writeFn: typeof writeWalRow = writeWalRow,
): Promise<{ checked: number; emitted: string[] }> {
  const headRes = await resolveFn({ type: "record_read", head: true });
  const hb = headRes.body as { at_seq?: unknown; content?: { at_seq?: unknown } } | null;
  const head = Number(hb?.content?.at_seq ?? hb?.at_seq ?? 0);
  const after_seq = Math.max(0, Number.isFinite(head) ? head - 4000 : 0);

  const [fRes, hRes, cRes] = await Promise.all([
    resolveFn({ type: "record_read", shape: "failure", after_seq }),
    resolveFn({ type: "record_read", shape: "hop", where: { phase: "started", pointer_type: "target_probe" }, after_seq }),
    resolveFn({ type: "record_read", shape: "capabilityObservation", after_seq }),
  ]);

  const failures = unwrapRows(fRes.body).filter(
    (f) => f.role === "walk" && f.kind === undefined && typeof f.unserved === "string" && f.unserved !== "" && typeof f.call_id === "string",
  );
  if (failures.length === 0) return { checked: 0, emitted: [] };

  const servedMax = new Map<string, number>();
  for (const r of unwrapRows(cRes.body)) {
    if (r.role === "detector" && typeof r.served === "string" && r.served !== "") {
      servedMax.set(r.served, Math.max(servedMax.get(r.served) ?? 0, Number(r.seq ?? 0)));
    }
  }
  const latestByCap = new Map<string, Row>();
  for (const f of failures.sort((a, b) => a.seq - b.seq)) latestByCap.set(String(f.unserved), f);

  const hopsByCall = new Map<string, Row>();
  for (const h of unwrapRows(hRes.body)) {
    if (typeof h.call_id === "string") hopsByCall.set(h.call_id, h);
  }

  let checked = 0;
  const emitted: string[] = [];
  for (const [cap, f] of latestByCap) {
    if (Number(f.seq ?? 0) <= (servedMax.get(cap) ?? 0)) continue;
    const h = hopsByCall.get(String(f.call_id));
    const args = (h?.args && typeof h.args === "object" && !Array.isArray(h.args) ? h.args : undefined) as Record<string, unknown> | undefined;
    const target = typeof args?.target === "string" ? args.target : "";
    const spec = args?.driver_spec && typeof args.driver_spec === "object" && !Array.isArray(args.driver_spec) ? (args.driver_spec as DriverSpec) : undefined;
    if (!target || !spec || spec.mutates === true) continue;
    checked++;
    const live = await execFn(target, spec, Object.create(null), false).catch(() => ({ status: 500, body: { error: "probe_threw" } }));
    if (live.status === 200 && live.body.ok === true && live.body.unserved === undefined) {
      const ok = await writeFn(
        { shape: "capabilityObservation", vessel_id: VESSEL_ID, served: cap, verified_target: target, input_refs: [f.id] },
        "detector",
      );
      if (ok) emitted.push(cap);
    }
  }
  return { checked, emitted };
}
