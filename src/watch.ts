import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { HORIZON_BIN_DIR, HORIZON_PROC_NET_TCP, VESSEL_ID } from "./config";
import { boundShapes, effectiveEndpointKey, observedTargets, resolveDiscovery, writeWalRow, type BoundShape } from "./bind";
import { executeDriver, TEMPLATE_PARAM_RE } from "./probe";
import { verifyServedCapabilities } from "./capabilities";
import { graduatedResolvers } from "./graduated/index";

type Row = Record<string, unknown> & { id: string; seq: number; shape: string };
const SKIP_PORTS = new Set([22, 6379, 8000]);
const VOLATILE_KEYS = new Set(["timestamp", "generated_at", "fetched_at", "server_time", "request_id", "cf_ray"]);
const ENVELOPE_META_KEYS = new Set([
  "headers", "content_type", "http_status", "status_code", "default_method",
  "discovered_read_path", "discovered_read_arg", "response_format",
  "candidate_shape_name", "candidate_answer_shape", "kind", "ok", "mutates", "target", "url",
]);
const HEX64_RE = /^[0-9a-f]{32,64}$/i;
const ISO_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;

export const lastObservedDigests = new Map<string, string>();
export const lastEmittedDigests = new Map<string, string>();
export const lastObservedData = new Map<string, unknown>();

export function computeWorldDelta(prevData: unknown, currData: unknown): { added: Array<string | number>; changed_keys: string[] } {
  const prev = stripVolatile(prevData);
  const curr = stripVolatile(currData);
  const added: Array<string | number> = [];
  const changed_keys: string[] = [];
  const pushAdded = (v: unknown) => {
    if (added.length >= 10) return;
    if ((typeof v === "string" && v.length > 0 && v.length <= 120) || (typeof v === "number" && Number.isFinite(v))) {
      if (!added.includes(v)) added.push(v);
    }
  };
  if (Array.isArray(curr)) {
    const prevSet = new Set(Array.isArray(prev) ? prev.map((x) => String(x)) : []);
    for (const item of curr) {
      if (!prevSet.has(String(item))) pushAdded(item);
    }
    return { added, changed_keys };
  }
  if (curr && typeof curr === "object" && !Array.isArray(curr)) {
    const cObj = curr as Record<string, unknown>;
    const pObj = prev && typeof prev === "object" && !Array.isArray(prev) ? (prev as Record<string, unknown>) : {};
    for (const k of Object.keys(cObj).sort()) {
      const cv = cObj[k];
      const pv = pObj[k];
      if (JSON.stringify(cv) === JSON.stringify(pv)) continue;
      changed_keys.push(k);
      if (Array.isArray(cv)) {
        const pSet = new Set(Array.isArray(pv) ? pv.map((x) => String(x)) : []);
        for (const el of cv) if (!pSet.has(String(el))) pushAdded(el);
      } else {
        pushAdded(cv);
      }
    }
  }
  return { added, changed_keys };
}

function extractEmpiricalLeaves(val: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 5 || out.length >= 80 || val === null || val === undefined) return out;
  if (typeof val === "string") {
    const s = val.trim();
    if ((s.startsWith("{") && s.endsWith("}")) || (s.startsWith("[") && s.endsWith("]"))) {
      try {
        extractEmpiricalLeaves(JSON.parse(s), out, depth + 1);
        return out;
      } catch { /* fall through to plain string leaf */ }
    }
    if (s.length >= 4 && !HEX64_RE.test(s) && !ISO_TS_RE.test(s)) out.push(s);
    return out;
  }
  if (typeof val === "number" && Number.isFinite(val)) {
    const s = String(val);
    if (s.length >= 2) out.push(s);
    return out;
  }
  if (Array.isArray(val)) {
    for (const el of val.slice(0, 20)) extractEmpiricalLeaves(el, out, depth + 1);
    return out;
  }
  if (typeof val === "object") {
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      const kl = k.toLowerCase();
      if (VOLATILE_KEYS.has(kl) || ENVELOPE_META_KEYS.has(kl) || k === "id" || k === "seq" || k === "t" || k === "writer" || k === "role" || k === "shape" || k === "selection_ref" || k === "call_id" || k === "input_refs" || k === "pool_refs" || k === "root") continue;
      extractEmpiricalLeaves(v, out, depth + 1);
    }
  }
  return out;
}

function stripVolatile(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripVolatile);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      if (VOLATILE_KEYS.has(k.toLowerCase())) continue;
      out[k] = stripVolatile((v as Record<string, unknown>)[k]);
    }
    return out;
  }
  return v;
}

export function canonicalDigest(data: unknown): string {
  if (Array.isArray(data) && data.length >= 10 && data.every((x) => typeof x === "number" || typeof x === "string")) {
    const setNorm = JSON.stringify([...data].map(String).sort());
    return createHash("sha256").update(setNorm).digest("hex");
  }
  const norm = typeof data === "string" ? data.trim() : JSON.stringify(stripVolatile(data));
  return createHash("sha256").update(norm ?? "").digest("hex");
}

function previewValue(data: unknown): unknown {
  if (typeof data === "string") return data.slice(0, 600);
  if (Array.isArray(data)) {
    let n = Math.min(data.length, 5);
    while (n > 1 && JSON.stringify(data.slice(0, n)).length > 1200) n--;
    if (n >= 0 && JSON.stringify(data.slice(0, n)).length <= 1200) return data.slice(0, n);
  }
  const s = JSON.stringify(data);
  if (s && s.length <= 1200) return data;
  return (s ?? "").slice(0, 1200);
}

function previewText(data: unknown): string {
  const pv = previewValue(data);
  const s = typeof pv === "string" ? pv.trim() : JSON.stringify(pv);
  return (s ?? "").slice(0, 320);
}

function hasRequiredTemplateParams(b: { target?: string; driver_spec: { path_template?: string; path?: string; body_template?: string; send_template?: string; argv_template?: string[]; args?: string[] }; input_schema?: Record<string, unknown> }): boolean {
  const req = (b.input_schema as { required?: unknown } | undefined)?.required;
  if (Array.isArray(req) && req.length > 0) return true;
  const tpls = [
    b.target,
    b.driver_spec.path_template,
    b.driver_spec.path,
    b.driver_spec.body_template,
    b.driver_spec.send_template,
    ...(Array.isArray(b.driver_spec.argv_template) ? b.driver_spec.argv_template : []),
    ...(Array.isArray(b.driver_spec.args) ? b.driver_spec.args : []),
  ];
  return tpls.some((t) => typeof t === "string" && new RegExp(TEMPLATE_PARAM_RE.source).test(t));
}

export function parseProcNetTcp(txt: string): number[] {
  const ports = new Set<number>();
  for (const line of txt.split(/\r?\n/).slice(1)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 4 || cols[3] !== "0A") continue;
    const hexPort = cols[1]?.split(":")[1];
    if (!hexPort) continue;
    const port = Number.parseInt(hexPort, 16);
    if (!Number.isFinite(port) || port < 1 || port >= 32768) continue;
    if (SKIP_PORTS.has(port) || (port >= 8080 && port <= 8599)) continue;
    ports.add(port);
  }
  return [...ports].sort((a, b) => a - b);
}

export function discoverAmbientTargets(binDir = HORIZON_BIN_DIR, procNetTcpPath = HORIZON_PROC_NET_TCP): Array<{ target: string; kind: "http" | "cli"; slug: string }> {
  const out: Array<{ target: string; kind: "http" | "cli"; slug: string }> = [];
  try {
    const ports = parseProcNetTcp(readFileSync(procNetTcpPath, "utf8"));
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

export async function detectTcpOrHttp(port: number): Promise<{ target: string; kind: "http" | "tcp"; slug: string }> {
  const slug = `tcp-${port}`;
  const isRawBanner = await new Promise<boolean>((resolve) => {
    let chunks = "";
    let done = false;
    const finish = (v: boolean) => { if (!done) { done = true; resolve(v); } };
    const timer = setTimeout(() => finish(chunks.length > 0 && !chunks.startsWith("HTTP/")), 250);
    Bun.connect({
      hostname: "127.0.0.1",
      port,
      socket: {
        data(s, d) {
          chunks += Buffer.from(d).toString("utf8");
          if (chunks.length >= 4 || chunks.includes("\n")) {
            clearTimeout(timer);
            try { s.end(); } catch { /* ignore */ }
            finish(!chunks.startsWith("HTTP/"));
          }
        },
        close() { clearTimeout(timer); finish(chunks.length > 0 && !chunks.startsWith("HTTP/")); },
        error() { clearTimeout(timer); finish(false); },
      },
    }).catch(() => { clearTimeout(timer); finish(false); });
  });
  return isRawBanner
    ? { target: `tcp://127.0.0.1:${port}`, kind: "tcp", slug }
    : { target: `http://127.0.0.1:${port}`, kind: "http", slug };
}

export async function runWatch(pointer: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const doWrite = pointer.write !== false;
  if (doWrite) await verifyServedCapabilities().catch(() => {});
  const ambient = await Promise.all(
    discoverAmbientTargets().map(async (t) => {
      if (t.kind === "http" && t.slug.startsWith("tcp-")) {
        const port = Number(t.slug.slice(4));
        if (Number.isFinite(port) && port > 0) return detectTcpOrHttp(port);
      }
      return t;
    }),
  );
  const headRes = await resolveDiscovery({ type: "record_read", head: true });
  const hb = headRes.body as { at_seq?: unknown; content?: { at_seq?: unknown } } | null;
  const head = Number(hb?.content?.at_seq ?? hb?.at_seq ?? 0);
  const after_seq = Math.max(0, Number.isFinite(head) ? head - 2000 : 0);

  const [gRes, hRes, hStartRes, sRes, fRes, obsRes, wcRes, ansRes, outRes, expRes, uiRes, descRes, walkRes, descMetaRes] = await Promise.all([
    resolveDiscovery({ type: "record_read", shape: "gap", stored: true }),
    resolveDiscovery({ type: "record_read", shape: "hop", where: { phase: "ended" }, after_seq }),
    resolveDiscovery({ type: "record_read", shape: "hop", where: { phase: "started" }, after_seq }),
    resolveDiscovery({ type: "record_read", shape: "selection", after_seq }),
    resolveDiscovery({ type: "record_read", shape: "failure", after_seq }),
    resolveDiscovery({ type: "record_read", shape: "horizonObservation", latest_by: "bound_shape" }),
    resolveDiscovery({ type: "record_read", shape: "world_changed", where: { role: "detector", writer: VESSEL_ID } }),
    resolveDiscovery({ type: "record_read", shape: "answer", where: { role: "described" }, after_seq }),
    resolveDiscovery({ type: "record_read", shape: "outcome" }),
    resolveDiscovery({ type: "record_read", shape: "exposure", after_seq }),
    resolveDiscovery({ type: "record_read", shape: "uiViewState", after_seq }),
    resolveDiscovery({ type: "record_read", where: { role: "described" }, after_seq }),
    resolveDiscovery({ type: "record_read", where: { role: "walk" }, after_seq }),
    resolveDiscovery({ type: "shapeDescriptions" }),
  ]);
  for (const o of unwrapRows(obsRes.body)) {
    const sh = typeof o.bound_shape === "string" ? o.bound_shape : "";
    const dg = typeof o.digest === "string" ? o.digest : "";
    if (sh && dg && !lastObservedDigests.has(sh)) lastObservedDigests.set(sh, dg);
  }
  const gaps = unwrapRows(gRes.body);
  const endedSels = new Set(unwrapRows(hRes.body).map((h) => String(h.selection_ref ?? "")));
  const failedSels = new Set(unwrapRows(fRes.body).filter((f) => f.role === "walk" && f.kind === undefined).map((f) => String(f.selection_ref ?? "")));
  const sels = unwrapRows(sRes.body)
    .filter((s) => s.role === "walk" && endedSels.has(s.id) && !failedSels.has(s.id) && (String(s.a ?? "").startsWith("call/") || String(s.a ?? "").startsWith("run/")))
    .sort((a, b) => a.seq - b.seq);

  const latestGap = new Map<string, Row>();
  for (const g of gaps.filter((r) => typeof r.gap_id === "string").sort((a, b) => a.seq - b.seq)) {
    latestGap.set(String(g.gap_id), g);
  }
  const selForRoot = (rootId: string, afterSeq: number): Row | undefined => {
    const matching = sels.filter((s) => s.seq > afterSeq && (String(s.root) === rootId || [s.pool_refs, s.input_refs].flat().map(String).includes(rootId)));
    const pref = matching.filter((s) => String(s.a) === "call/shape_bind" || String(s.a).startsWith("run/")).at(-1);
    return pref ?? matching.at(-1);
  };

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
          category: "unmodeled_horizon", severity: "medium", target: t.target, kind: t.kind, goal_vector: { boundShape: 1 },
          summary: `Unmodeled ambient ${t.kind} target observed listening at ${t.target}; no verified read boundShape currently covers ${t.target}.`,
        }, "detector");
        if (ok) opened++;
      }
      continue;
    }
    if (prev?.status === "open") {
      const live = await executeDriver(bound.target, bound.driver_spec, Object.create(null), false);
      if (live.status === 200 && live.body.ok === true) {
        observedTargets.add(bound.target);
        const selId = bound.bind_selection_ref ?? selForRoot(prev.id, prev.seq)?.id;
        if (doWrite) {
          if (selId) {
            await writeWalRow({
              shape: "gapObservation", gap_id: gid, operational_verified: true,
              verified_selection_ref: selId, before: "failed", after: "passed",
              input_refs: [prev.id, selId],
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

  const noveltyAsks = unwrapRows(wcRes.body);
  const answers = unwrapRows(ansRes.body).sort((a, b) => a.seq - b.seq);
  const exposures = unwrapRows(expRes.body);
  const uiViews = unwrapRows(uiRes.body);
  const describedRows = unwrapRows(descRes.body);
  const gradedRefs = new Set(
    unwrapRows(outRes.body)
      .filter((o) => o.role === "person" || o.role === "detector")
      .flatMap((o) => [o.input_refs ?? []].flat().map(String)),
  );
  const stalledAskIds = new Set(
    unwrapRows(fRes.body)
      .filter((f) => f.role === "walk" && f.ends === "stall" && typeof f.root === "string")
      .map((f) => String(f.root)),
  );
  const hasAnswerFor = (ask: Row): boolean =>
    answers.some((a) => a.seq > ask.seq && (String(a.root) === ask.id || [a.input_refs ?? []].flat().map(String).includes(ask.id)) && typeof a.text === "string" && a.text.trim().length > 0);
  const inFlightBoundShapes = new Set(
    noveltyAsks
      .filter((w) =>
        !gradedRefs.has(w.id)
        && !stalledAskIds.has(w.id)
        && typeof w.bound_shape === "string" && w.bound_shape !== ""
        && (head - w.seq) < 200
        && !hasAnswerFor(w),
      )
      .map((w) => String(w.bound_shape)),
  );
  const newlyEmittedByBound = new Set<string>();

  const polled: Array<Record<string, unknown>> = [];
  let novelty = 0;
  const noveltyAskIds = new Set(noveltyAsks.map((w) => w.id));
  const rawSelsById = new Map(unwrapRows(sRes.body).map((s) => [s.id, s]));
  for (const b of readBounds) {
    if (hasRequiredTemplateParams(b) || b.bound_root_id !== undefined) continue;
    const checkSel = b.origin_selection_ref ?? b.bind_selection_ref;
    if (checkSel) {
      let selRow = rawSelsById.get(checkSel);
      if (!selRow) {
        const sr = await resolveDiscovery({ type: "record_read", ids: [checkSel] });
        selRow = unwrapRows(sr.body)[0];
      }
      b.bound_root_id = typeof selRow?.root === "string" ? selRow.root : "";
    } else {
      b.bound_root_id = "";
    }
  }
  const isBoundUnderNovelty = (b: BoundShape): boolean =>
    Boolean((b.bound_root_id && noveltyAskIds.has(b.bound_root_id)) || (b.origin_input_refs ?? []).some((id) => noveltyAskIds.has(id)));
  const paramEndpointPatterns: RegExp[] = [];
  for (const p of readBounds) {
    if (!hasRequiredTemplateParams(p)) continue;
    const ek = effectiveEndpointKey(p.target, p.driver_spec);
    if (!ek.includes("{}")) continue;
    const reStr = "^" + ek.split("{}").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^/?#:]+") + "$";
    paramEndpointPatterns.push(new RegExp(reStr));
  }
  const isConcreteInstanceOfParamBound = (b: BoundShape): boolean =>
    paramEndpointPatterns.some((re) => re.test(effectiveEndpointKey(b.target, b.driver_spec)));
  const pollableBounds = readBounds.filter(
    (b) => !hasRequiredTemplateParams(b) && !isBoundUnderNovelty(b) && !isConcreteInstanceOfParamBound(b),
  );
  for (const b of pollableBounds) {
    const live = await executeDriver(b.target, b.driver_spec, Object.create(null), false);
    const ok = live.status === 200 && live.body.ok === true;
    const data = ok ? live.body.sample_output : undefined;
    if (ok) observedTargets.add(b.target);
    const drifted = ok && isDrifted(data);
    let digest: string | undefined;
    let changed = false;
    if (ok && !drifted && data !== undefined) {
      digest = canonicalDigest(data);
      const prevDigest = lastObservedDigests.get(b.shape_name);
      if (prevDigest === undefined) {
        lastObservedDigests.set(b.shape_name, digest);
        lastEmittedDigests.set(b.shape_name, digest);
        lastObservedData.set(b.shape_name, data);
        if (doWrite) {
          await writeWalRow({ shape: "horizonObservation", bound_shape: b.shape_name, target: b.target, digest, baseline: true }, "detector");
        }
      } else {
        const prevData = lastObservedData.get(b.shape_name);
        const digestChanged = prevDigest !== digest;
        if (digestChanged) {
          changed = true;
          lastObservedDigests.set(b.shape_name, digest);
          lastObservedData.set(b.shape_name, data);
          if (doWrite) {
            await writeWalRow({ shape: "horizonObservation", bound_shape: b.shape_name, target: b.target, digest, prev_digest: prevDigest }, "detector");
          }
        }
        const prevEmitted = lastEmittedDigests.get(b.shape_name) ?? prevDigest;
        if (doWrite && prevEmitted !== digest && !inFlightBoundShapes.has(b.shape_name)) {
          const delta = computeWorldDelta(prevData, data);
          const lineageRefs = [...new Set([b.id, ...(b.input_refs ?? [])].filter((x): x is string => typeof x === "string" && x.length > 0))];
          const w = await writeWalRow({
            shape: "world_changed",
            what: `External target ${b.target} (${b.shape_name}) published updated content: ${previewText(data)}`,
            bound_shape: b.shape_name, target: b.target, digest, prev_digest: prevEmitted, observed: previewValue(data),
            ...(delta.added.length > 0 || delta.changed_keys.length > 0 ? { delta } : {}),
            input_refs: lineageRefs,
          }, "detector");
          if (w) {
            novelty++;
            lastEmittedDigests.set(b.shape_name, digest);
            inFlightBoundShapes.add(b.shape_name);
            newlyEmittedByBound.add(b.shape_name);
          }
        }
      }
    }
    polled.push({ shape_name: b.shape_name, target: b.target, ok, drifted, ...(digest ? { digest, changed } : {}) });
    const gid = `horizon:drift:${b.shape_name}`;
    const prev = latestGap.get(gid);
    if (drifted && prev?.status !== "open" && doWrite) {
      const w = await writeWalRow({
        shape: "gap", gap_id: gid, status: "open", walkable: true,
        category: "horizon_state_drift", severity: "medium", target: b.target, bound_shape: b.shape_name, observed: data, goal_vector: { gapObservation: 1 },
        summary: `External target ${b.target} (${b.shape_name}) reported drifted state: ${JSON.stringify(data).slice(0, 400)}.`,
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

  let verifiedNovelty = 0;
  if (doWrite) {
    const descBody = (descMetaRes.body as { content?: Record<string, unknown> } | null)?.content ?? (descMetaRes.body as Record<string, unknown> | null) ?? {};
    const shapeInputsMap = (typeof descBody.shape_inputs === "object" && descBody.shape_inputs !== null ? descBody.shape_inputs : {}) as Record<string, Record<string, unknown>>;
    const shapeAnswersMap = (typeof descBody.shape_answers === "object" && descBody.shape_answers !== null ? descBody.shape_answers : {}) as Record<string, string>;
    const hasMeta = Object.keys(shapeInputsMap).length > 0 || Object.keys(shapeAnswersMap).length > 0;
    const isIntrospectionCall = (actionStr: string): boolean => {
      const sh = actionStr.replace(/^(?:call|run)\//, "").split("@")[0] ?? "";
      if (!sh || boundShapes.has(sh) || graduatedResolvers.has(sh)) return false;
      if (actionStr.startsWith("run/")) return false;
      if (!hasMeta) return false;
      return shapeInputsMap[sh]?.["x-introspection"] === true || !(sh in shapeAnswersMap);
    };
    const endedHops = unwrapRows(hRes.body);
    const startedHops = unwrapRows(hStartRes.body);
    const walkRows = unwrapRows(walkRes.body);
    const allSelsRaw = unwrapRows(sRes.body).filter((s) => s.role === "walk" && !failedSels.has(s.id));
    const latestSeqByBound = new Map<string, number>();
    for (const w of noveltyAsks) {
      const bs = typeof w.bound_shape === "string" ? w.bound_shape : "";
      if (bs) latestSeqByBound.set(bs, Math.max(latestSeqByBound.get(bs) ?? -1, w.seq));
    }
    for (const ask of noveltyAsks) {
      if (gradedRefs.has(ask.id)) continue;
      const bs = typeof ask.bound_shape === "string" ? ask.bound_shape : "";
      const superseded = bs !== "" && ((latestSeqByBound.get(bs) ?? -1) > ask.seq || newlyEmittedByBound.has(bs));
      if (stalledAskIds.has(ask.id)) {
        await writeWalRow({
          shape: "outcome", r: 0, root: ask.id, why: "episode_stalled", input_refs: [ask.id],
        }, "detector");
        continue;
      }
      const ans = answers.filter((a) => a.seq > ask.seq && (String(a.root) === ask.id || [a.input_refs ?? []].flat().map(String).includes(ask.id)) && typeof a.text === "string" && a.text.trim().length > 0).at(-1);
      if (ans && !gradedRefs.has(ans.id)) {
        const epExternalSels = sels.filter((s) => !isIntrospectionCall(String(s.a ?? "")) && s.seq > ask.seq && s.seq <= ans.seq && (String(s.root) === ask.id || [s.pool_refs, s.input_refs].flat().map(String).includes(ask.id)));
        const hadWalkCall = epExternalSels.length > 0
          || uiViews.some((u) => u.seq > ask.seq && (String(u.root) === ask.id || [u.input_refs ?? []].flat().map(String).includes(ask.id)));
        if (!hadWalkCall && ask.seq > after_seq) {
          await writeWalRow({
            shape: "outcome", r: 0, root: ask.id, why: "uncited_or_unprobed_external_state", event_ref: ans.id, evidence_refs: [ans.id], input_refs: [ask.id, ans.id],
          }, "detector");
          continue;
        }
        const askOutputs = new Set<string>([
          ans.id,
          ...answers.filter((a) => String(a.root) === ask.id).map((a) => a.id),
          ...describedRows.filter((d) => String(d.root) === ask.id || [d.input_refs ?? []].flat().map(String).includes(ask.id)).map((d) => d.id),
          ...uiViews.filter((u) => String(u.root) === ask.id || [u.input_refs ?? []].flat().map(String).includes(ask.id)).map((u) => u.id),
        ]);
        const downstreamConsumed = allSelsRaw.some((s) =>
          s.seq > ans.seq && String(s.root ?? "") !== ask.id && [s.input_refs, s.pool_refs].flat().map(String).some((ref) => askOutputs.has(ref)),
        ) || exposures.some((e) => {
          if (e.role !== "person" || e.seq <= ask.seq) return false;
          const refs = [e.input_refs ?? []].flat().map(String);
          const shownIds = Array.isArray(e.shown) ? (e.shown as Array<{ id?: unknown }>).map((x) => String(x?.id ?? "")) : [];
          return refs.some((ref) => askOutputs.has(ref)) || shownIds.some((id) => askOutputs.has(id));
        });
        if (downstreamConsumed) {
          const ok = await writeWalRow({
            shape: "outcome", r: 1, root: ask.id, event_ref: ans.id, evidence_refs: [ans.id], input_refs: [ask.id, ans.id],
          }, "detector");
          if (ok) verifiedNovelty++;
          continue;
        }
        // 24/7 Unattended 3-Gate Grounded Verification (no browser exposure required):
        const extSelIds = new Set(epExternalSels.map((s) => s.id));
        const extEndedHops = endedHops.filter((h) => extSelIds.has(String(h.selection_ref ?? "")) && h.output !== undefined && h.output !== null);
        const extWalkOuts = walkRows.filter((w) => extSelIds.has(String(w.selection_ref ?? "")) && w.shape !== "hop" && w.shape !== "selection" && w.shape !== "failure");
        const extPayloads: unknown[] = [...extEndedHops.map((h) => h.output), ...extWalkOuts];
        const extRowIds = new Set<string>([...extEndedHops.map((h) => h.id), ...extWalkOuts.map((w) => w.id)]);
        if (extPayloads.length > 0) {
          const ansRefs = new Set([ans.input_refs ?? []].flat().map(String));
          const citedExternal = epExternalSels.some((s) => String(s.a ?? "").startsWith("run/")) || [...extRowIds].some((id) => ansRefs.has(id));
          if (!citedExternal) {
            await writeWalRow({
              shape: "outcome", r: 0, root: ask.id, why: "uncited_or_unprobed_external_state", event_ref: ans.id, evidence_refs: [ans.id], input_refs: [ask.id, ans.id],
            }, "detector");
            continue;
          }
          const deltaAdded = Array.isArray((ask.delta as { added?: unknown } | undefined)?.added)
            ? (ask.delta as { added: Array<string | number> }).added.slice(0, 5).map(String)
            : [];
          const requiredCoverage = deltaAdded.length > 0 ? Math.min(deltaAdded.length, 2) : 1;
          if (deltaAdded.length > 0) {
            const startedArgsStr = JSON.stringify(startedHops.filter((h) => extSelIds.has(String(h.selection_ref ?? ""))).map((h) => h.args ?? {}));
            const outStr = JSON.stringify(extPayloads);
            const coveredCount = deltaAdded.filter((tok) => startedArgsStr.includes(tok) || outStr.includes(tok)).length;
            if (coveredCount < requiredCoverage) {
              await writeWalRow({
                shape: "outcome", r: 0, root: ask.id, why: "missed_world_delta", event_ref: ans.id, evidence_refs: [ans.id], input_refs: [ask.id, ans.id],
              }, "detector");
              continue;
            }
          }
          const askTextBlob = JSON.stringify({ what: ask.what, observed: ask.observed, delta: ask.delta }).toLowerCase();
          const seenLow = new Set<string>();
          const novelLeaves: string[] = [];
          for (const leaf of extPayloads.flatMap((p) => extractEmpiricalLeaves(p))) {
            const low = leaf.toLowerCase();
            if (askTextBlob.includes(low) || seenLow.has(low)) continue;
            seenLow.add(low);
            novelLeaves.push(leaf);
          }
          const ansLower = String(ans.text).toLowerCase();
          const matchedNovelCount = novelLeaves.filter((leaf) => {
            const low = leaf.toLowerCase();
            return ansLower.includes(low) || (low.length >= 16 && ansLower.includes(low.slice(0, 12)));
          }).length;
          if (novelLeaves.length === 0 || matchedNovelCount < Math.min(requiredCoverage, novelLeaves.length)) {
            await writeWalRow({
              shape: "outcome", r: 0, root: ask.id, why: "no_novel_external_evidence", event_ref: ans.id, evidence_refs: [ans.id], input_refs: [ask.id, ans.id],
            }, "detector");
            continue;
          }
          const ok = await writeWalRow({
            shape: "outcome", r: 1, root: ask.id, why: "verified_external_evidence", event_ref: ans.id, evidence_refs: [ans.id], input_refs: [ask.id, ans.id],
          }, "detector");
          if (ok) verifiedNovelty++;
          continue;
        }
        if (superseded) {
          await writeWalRow({
            shape: "outcome", r: 0, root: ask.id, why: "superseded_novelty_ask", event_ref: ans.id, evidence_refs: [ans.id], input_refs: [ask.id, ans.id],
          }, "detector");
          continue;
        }
        continue;
      }
      if (superseded) {
        await writeWalRow({
          shape: "outcome", r: 0, root: ask.id, why: "superseded_novelty_ask", input_refs: [ask.id],
        }, "detector");
      }
    }
  }

  return {
    status: 200,
    body: { shape: "watchState", ok: true, ambient_count: ambient.length, bound_count: boundShapes.size, polled, opened, closed, novelty, verified_novelty: verifiedNovelty },
  };
}
