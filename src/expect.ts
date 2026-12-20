import { boundShapes, effectiveEndpointKey, observedTargets, writeWalRow } from "./bind";
import { executeDriver, type DriverSpec } from "./probe";
import { checkCliTarget, checkHttpOrTcpTarget } from "./ssrf";

export const EXPECT_OPS = new Set(["eq", "neq", "gt", "gte", "lt", "lte", "contains", "type", "changed"]);

export function getAtPath(data: unknown, path: string): unknown {
  const clean = path.trim();
  if (!clean || clean === "$" || clean === ".") return data;
  let cur: unknown = data;
  for (const seg of clean.split(".")) {
    if (cur === null || cur === undefined) return undefined;
    if (seg === "length" && (Array.isArray(cur) || typeof cur === "string")) {
      cur = cur.length;
      continue;
    }
    if (Array.isArray(cur)) {
      const idx = Number(seg);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return undefined;
      cur = cur[idx];
      continue;
    }
    if (typeof cur === "object") {
      cur = (cur as Record<string, unknown>)[seg];
      continue;
    }
    return undefined;
  }
  return cur;
}

export function evalExpectOp(op: string, actual: unknown, expected: unknown, baselineVal?: unknown): boolean {
  if (op === "changed") return actual !== undefined && JSON.stringify(actual) !== JSON.stringify(baselineVal);
  if (op === "eq") return actual !== undefined && JSON.stringify(actual) === JSON.stringify(expected);
  if (op === "neq") return actual !== undefined && JSON.stringify(actual) !== JSON.stringify(expected);
  if (op === "type") {
    const t = actual === null ? "null" : Array.isArray(actual) ? "array" : typeof actual;
    return t === expected;
  }
  if (op === "contains") {
    if (typeof actual === "string" && typeof expected === "string") return actual.includes(expected);
    if (Array.isArray(actual)) return actual.some((x) => JSON.stringify(x) === JSON.stringify(expected));
    return false;
  }
  if (typeof actual !== "number" || !Number.isFinite(actual) || typeof expected !== "number" || !Number.isFinite(expected)) {
    return false;
  }
  if (op === "gt") return actual > expected;
  if (op === "gte") return actual >= expected;
  if (op === "lt") return actual < expected;
  if (op === "lte") return actual <= expected;
  return false;
}

function previewScalar(v: unknown): unknown {
  if (v === undefined || v === null) return null;
  if (typeof v === "string") return v.slice(0, 160);
  if (typeof v === "number" || typeof v === "boolean") return v;
  return JSON.stringify(v).slice(0, 160);
}

export function expectTarget(
  pointer: Record<string, unknown>,
  cachedDataByBound: ReadonlyMap<string, unknown>,
  cachedDigestsByBound: ReadonlyMap<string, string>,
): { status: number; body: Record<string, unknown> } {
  const path = typeof pointer.path === "string" ? pointer.path.trim() : "";
  const op = typeof pointer.op === "string" ? pointer.op.trim() : "";
  if (!path || !EXPECT_OPS.has(op)) {
    return { status: 400, body: { error: "target_expect requires non-empty path and valid op" } };
  }
  if (op !== "changed" && pointer.expected === undefined) {
    return { status: 400, body: { error: `target_expect op '${op}' requires expected value` } };
  }
  const boundName = typeof pointer.bound_shape === "string" ? pointer.bound_shape.trim() : "";
  let resolvedTarget = "";
  let resolvedSpec: DriverSpec | undefined;

  if (boundName) {
    const b = boundShapes.get(boundName);
    if (!b) return { status: 422, body: { error: `unknown bound_shape: ${boundName}` } };
    if (b.mutates) return { status: 422, body: { error: `bound_shape '${boundName}' is mutating; target_expect is read-only` } };
    resolvedTarget = b.target;
    resolvedSpec = b.driver_spec;
  } else {
    resolvedTarget = typeof pointer.target === "string" ? pointer.target.trim() : "";
    const rawSpec = pointer.driver_spec;
    if (!resolvedTarget || typeof rawSpec !== "object" || rawSpec === null || Array.isArray(rawSpec)) {
      return { status: 422, body: { error: "target_expect requires either bound_shape or target + driver_spec" } };
    }
    const spec = rawSpec as DriverSpec;
    if (spec.mutates === true) {
      return { status: 422, body: { error: "target_expect refuses mutating driver_spec" } };
    }
    const ssrfErr = spec.kind === "cli" ? checkCliTarget(resolvedTarget) : checkHttpOrTcpTarget(resolvedTarget);
    if (ssrfErr) return { status: 422, body: { error: ssrfErr } };
    resolvedSpec = spec;
  }

  const args = typeof pointer.args === "object" && pointer.args !== null && !Array.isArray(pointer.args)
    ? (pointer.args as Record<string, unknown>)
    : {};
  const hasArgs = Object.keys(args).length > 0;
  const afterMs = typeof pointer.after_ms === "number" && Number.isInteger(pointer.after_ms) && pointer.after_ms >= 0
    ? pointer.after_ms
    : 0;

  const alreadyObserved = !hasArgs && (
    (boundName !== "" && (cachedDataByBound.has(boundName) || observedTargets.has(resolvedTarget)))
    || (boundName === "" && observedTargets.has(resolvedTarget))
  );
  if (alreadyObserved && afterMs <= 0) {
    return {
      status: 422,
      body: {
        error: "already-observed target requires after_ms > 0 for out-of-sample verification",
        class: "already_observed_requires_after_ms",
      },
    };
  }

  const cachedData = !hasArgs && boundName !== "" ? cachedDataByBound.get(boundName) : undefined;
  let baselineVal: unknown;
  if (cachedData !== undefined) {
    baselineVal = getAtPath(cachedData, path);
    if (op !== "changed" && evalExpectOp(op, baselineVal, pointer.expected, baselineVal)) {
      return {
        status: 422,
        body: {
          error: "expectation already holds on cached baseline snapshot; pre-commit a state transition or probe an unobserved target/args",
          class: "tautological_static_expectation",
        },
      };
    }
  }

  const baselineDigest = boundName ? cachedDigestsByBound.get(boundName) : undefined;
  const dueAt = Date.now() + afterMs;
  return {
    status: 200,
    body: {
      shape: "probeExpectation",
      ok: true,
      ...(boundName ? { bound_shape: boundName } : {}),
      target: resolvedTarget,
      driver_spec: resolvedSpec,
      ...(hasArgs ? { args } : {}),
      path,
      op,
      ...(pointer.expected !== undefined ? { expected: pointer.expected } : {}),
      after_ms: afterMs,
      at: dueAt,
      due_at_ms: dueAt,
      ...(cachedData !== undefined ? { baseline_value: baselineVal ?? null } : {}),
      ...(baselineDigest ? { baseline_digest: baselineDigest } : {}),
    },
  };
}

type Row = Record<string, unknown> & { id: string; seq: number; shape: string };

export async function evaluateDueExpectations(opts: {
  expectations: Row[];
  verdicts: Row[];
  rawSelsById: ReadonlyMap<string, Row>;
  noveltyAskIds: ReadonlySet<string>;
  gradedRefs: Set<string>;
  now?: number;
}): Promise<number> {
  const { expectations, verdicts, rawSelsById, noveltyAskIds, gradedRefs } = opts;
  const now = opts.now ?? Date.now();
  const expById = new Map(expectations.map((e) => [e.id, e]));
  const settledIds = new Set<string>();
  const statsByPred = new Map<string, { wins: number; total: number }>();
  const statsByEpPath = new Map<string, { wins: number; total: number }>();

  const bump = (m: Map<string, { wins: number; total: number }>, key: string, win: boolean) => {
    const st = m.get(key) ?? { wins: 0, total: 0 };
    st.total += 1;
    if (win) st.wins += 1;
    m.set(key, st);
  };

  for (const v of verdicts) {
    const ref = typeof v.expectation_ref === "string" ? v.expectation_ref : "";
    if (!ref && v.shape === "outcome") continue;
    if (ref) settledIds.add(ref);
    for (const id of [v.input_refs ?? []].flat().map(String)) if (id && expById.has(id)) settledIds.add(id);
    if (typeof v.matched !== "boolean") continue;
    const exp = ref ? expById.get(ref) : undefined;
    if (!exp) continue;
    const path = String(exp.path ?? "");
    const op = String(exp.op ?? "");
    bump(statsByPred, `${op}:${path}`, v.matched);
    const b = typeof exp.bound_shape === "string" ? boundShapes.get(exp.bound_shape) : undefined;
    const target = b?.target ?? (typeof exp.target === "string" ? exp.target : "");
    const spec = (b?.driver_spec ?? exp.driver_spec) as DriverSpec | undefined;
    if (target && spec) bump(statsByEpPath, `${effectiveEndpointKey(target, spec)}:${path}:${op}`, v.matched);
  }

  const due = expectations
    .filter((e) => e.role === "walk" && typeof e.selection_ref === "string" && !settledIds.has(e.id) && Number(e.at ?? e.due_at_ms ?? 0) <= now)
    .sort((a, b) => a.seq - b.seq)
    .slice(0, 8);

  let evaluated = 0;
  for (const exp of due) {
    const b = typeof exp.bound_shape === "string" ? boundShapes.get(exp.bound_shape) : undefined;
    const target = b?.target ?? (typeof exp.target === "string" ? exp.target : "");
    const spec = (b?.driver_spec ?? exp.driver_spec) as DriverSpec | undefined;
    if (!target || !spec || spec.mutates === true) continue;

    const args = typeof exp.args === "object" && exp.args !== null && !Array.isArray(exp.args)
      ? (exp.args as Record<string, unknown>)
      : Object.create(null);
    const probe = await executeDriver(target, spec, args, false);
    const ok = probe.status === 200 && probe.body.ok === true;
    if (ok) observedTargets.add(target);

    const path = String(exp.path ?? "");
    const op = String(exp.op ?? "");
    const actual = ok ? getAtPath(probe.body.sample_output, path) : undefined;
    const matched = ok && evalExpectOp(op, actual, exp.expected, exp.baseline_value);

    const predKey = `${op}:${path}`;
    const epPathKey = `${effectiveEndpointKey(target, spec)}:${path}:${op}`;
    const st1 = statsByPred.get(predKey) ?? { wins: 0, total: 0 };
    const st2 = statsByEpPath.get(epPathKey) ?? { wins: 0, total: 0 };
    const p1 = st1.total >= 4 ? st1.wins / st1.total : 0;
    const p2 = st2.total >= 4 ? st2.wins / st2.total : 0;

    if (p1 >= 0.95 || p2 >= 0.95) {
      const wrote = await writeWalRow({
        shape: "outcome",
        r: 0,
        abstain: true,
        why: "degenerate_baseline_p0",
        expectation_ref: exp.id,
        matched,
        baseline_p0: Number(Math.max(p1, p2).toFixed(4)),
        input_refs: [exp.id],
      }, "detector");
      if (wrote) evaluated++;
    } else {
      const selRow = rawSelsById.get(String(exp.selection_ref));
      const rootId = typeof exp.root === "string" && exp.root ? exp.root : (typeof selRow?.root === "string" ? selRow.root : "");
      const isDetAsk = rootId !== "" && noveltyAskIds.has(rootId);
      const inputRefs = isDetAsk && matched ? [exp.id, rootId] : [exp.id];
      const wrote = await writeWalRow({
        shape: "outcome",
        r: matched ? 1 : 0,
        expectation_ref: exp.id,
        matched,
        actual_preview: previewScalar(actual),
        baseline_p0: Number(((st1.wins + 1) / (st1.total + 2)).toFixed(4)),
        ...(isDetAsk && matched ? { root: rootId } : {}),
        input_refs: inputRefs,
      }, "detector");
      if (wrote) {
        evaluated++;
        if (isDetAsk && matched) gradedRefs.add(rootId);
      }
    }

    bump(statsByPred, predKey, matched);
    bump(statsByEpPath, epPathKey, matched);
  }

  return evaluated;
}
