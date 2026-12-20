import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { bindShape, boundShapes, buildRegistrationPayload, executeBoundShape, observedTargets } from "../src/bind";
import { expectTarget } from "../src/expect";
import { lastEmittedDigests, lastObservedData, lastObservedDigests, runWatch } from "../src/watch";

describe("horizon-vessel concrete bound subsumption and domain-blind target_expect", () => {
  let apiSrv: ReturnType<typeof Bun.serve>;
  let discSrv: ReturnType<typeof Bun.serve>;
  let origFetch: typeof globalThis.fetch;
  let wal: Array<Record<string, unknown>> = [];
  let seq = 1;
  let state: Record<string, unknown> = { count: 1, status: "ready", items: ["alpha"] };

  beforeAll(() => {
    apiSrv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (req) => {
        const u = new URL(req.url);
        if (u.pathname === "/state") return Response.json(state);
        const m = u.pathname.match(/^\/item\/(\d+)$/);
        if (m) return Response.json({ id: Number(m[1]), parity: Number(m[1]) % 2 === 0 ? "even" : "odd" });
        return new Response("not found", { status: 404 });
      },
    });
    discSrv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (req) => {
        const u = new URL(req.url);
        if (u.pathname === "/register") return Response.json({ ok: true });
        if (u.pathname === "/resolve") {
          const { pointer } = (await req.json()) as { pointer: Record<string, unknown> };
          if (pointer.type === "record_read") {
            if (pointer.head === true) return Response.json({ content: { at_seq: seq } });
            const sh = pointer.shape;
            const where = (pointer.where ?? {}) as Record<string, unknown>;
            const out = wal.filter((r) =>
              (sh === undefined || r.shape === sh)
              && Object.entries(where).every(([k, v]) => String(r[k]) === String(v)),
            );
            return Response.json({ content: out });
          }
          if (pointer.type === "record_write") {
            const row = { id: `row-${seq}`, seq: seq++, role: pointer.role, writer: pointer.writer, ...(pointer.row as object) };
            wal.push(row);
            return Response.json({ content: row });
          }
          return Response.json({ content: [] });
        }
        return new Response("not found", { status: 404 });
      },
    });
    origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/resolve") || url.endsWith("/register")) {
        return origFetch(`http://127.0.0.1:${discSrv.port}${new URL(url).pathname}`, init);
      }
      return origFetch(input, init);
    }) as typeof globalThis.fetch;
    process.env.DISCOVERY_ENDPOINT = `http://127.0.0.1:${discSrv.port}`;
    process.env.METABOB_API_KEY = "test-key";
    process.env.VESSEL_ID = "horizon-vessel";
    process.env.VESSEL_ENDPOINT = "http://127.0.0.1:18961";
  });

  afterAll(() => {
    globalThis.fetch = origFetch;
    discSrv?.stop(true);
    apiSrv?.stop(true);
  });

  test("[MUST-FAIL] buildRegistrationPayload omits concrete boundShape subsumed by parameterized boundShape while executeBoundShape still resolves 200", async () => {
    boundShapes.clear();
    const bParam = await bindShape({
      shape_name: "hz_test_item_param",
      answer_shape: "hz_test_item_paramOut",
      target: `http://127.0.0.1:${apiSrv.port}/item/{id}`,
      driver_spec: { kind: "http", method: "GET", response_format: "json", mutates: false },
      sample_args: { id: 42 },
    });
    expect(bParam.status).toBe(200);

    const bConcrete = await bindShape({
      shape_name: "hz_test_item_42",
      answer_shape: "hz_test_item_42Out",
      target: `http://127.0.0.1:${apiSrv.port}/item/42`,
      driver_spec: { kind: "http", method: "GET", response_format: "json", mutates: false },
    });
    expect(bConcrete.status).toBe(200);

    const reg = buildRegistrationPayload() as { shapes: string[]; shape_inputs: Record<string, unknown> };
    expect(reg.shapes).toContain("hz_test_item_param");
    expect(reg.shapes).toContain("target_expect");
    expect(reg.shapes).not.toContain("hz_test_item_42");
    expect(reg.shape_inputs.hz_test_item_42).toBeUndefined();

    const direct = await executeBoundShape("hz_test_item_42", { type: "hz_test_item_42" });
    expect(direct.status).toBe(200);
    expect((direct.body.data as { id?: number })?.id).toBe(42);
  });

  test("[MUST-FAIL] target_expect refuses mutating specs, already-observed after_ms=0, and static tautologies", async () => {
    boundShapes.clear();
    observedTargets.clear();
    lastObservedData.clear();
    lastObservedDigests.clear();

    const stateUrl = `http://127.0.0.1:${apiSrv.port}/state`;
    await bindShape({
      shape_name: "hz_test_state",
      answer_shape: "hz_test_stateOut",
      target: stateUrl,
      driver_spec: { kind: "http", method: "GET", response_format: "json", mutates: false },
    });
    lastObservedData.set("hz_test_state", { count: 1, status: "ready", items: ["alpha"] });

    // Refuses mutating driver_spec
    const mut = expectTarget({
      target: stateUrl,
      driver_spec: { kind: "http", method: "POST", mutates: true },
      path: "status",
      op: "eq",
      expected: "ready",
    }, lastObservedData, lastObservedDigests);
    expect(mut.status).toBe(422);

    // Refuses already-observed endpoint with after_ms: 0
    const zeroDelay = expectTarget({
      bound_shape: "hz_test_state",
      path: "count",
      op: "gt",
      expected: 1,
      after_ms: 0,
    }, lastObservedData, lastObservedDigests);
    expect(zeroDelay.status).toBe(422);
    expect(zeroDelay.body.class).toBe("already_observed_requires_after_ms");

    // Refuses static tautology already true on cached baseline
    const taut = expectTarget({
      bound_shape: "hz_test_state",
      path: "status",
      op: "eq",
      expected: "ready",
      after_ms: 1000,
    }, lastObservedData, lastObservedDigests);
    expect(taut.status).toBe(422);
    expect(taut.body.class).toBe("tautological_static_expectation");

    // Accepts genuine future transition prediction on already-observed bound_shape
    const okTransition = expectTarget({
      bound_shape: "hz_test_state",
      path: "count",
      op: "eq",
      expected: 2,
      after_ms: 10,
    }, lastObservedData, lastObservedDigests);
    expect(okTransition.status).toBe(200);
    expect(okTransition.body.shape).toBe("probeExpectation");
  });

  test("[MUST-FAIL] runWatch verifies out-of-sample probeExpectations with r=1 / r=0 and abstains when empirical p0 >= 0.95 over >= 4 trials", async () => {
    boundShapes.clear();
    observedTargets.clear();
    lastObservedData.clear();
    lastObservedDigests.clear();
    lastEmittedDigests.clear();
    wal = [];
    seq = 1;

    const itemUrl = `http://127.0.0.1:${apiSrv.port}/item/7`;
    const personAskId = "person-ask-1";
    wal.push(
      { id: personAskId, seq: seq++, shape: "world_changed", role: "person", writer: "u1", what: "check item 7" },
      { id: "sel-1", seq: seq++, shape: "selection", role: "walk", writer: "walk-vessel", root: personAskId, a: "call/target_expect" },
      { id: "sel-2", seq: seq++, shape: "selection", role: "walk", writer: "walk-vessel", root: personAskId, a: "call/target_expect" },
    );

    // 1. Out-of-sample unprobed target: true prediction -> r=1, input_refs=[exp.id] (never includes personAskId!)
    const expTrue = expectTarget({
      target: itemUrl,
      driver_spec: { kind: "http", method: "GET", response_format: "json", mutates: false },
      path: "parity",
      op: "eq",
      expected: "odd",
    }, lastObservedData, lastObservedDigests);
    expect(expTrue.status).toBe(200);
    wal.push({ id: "pe-true", seq: seq++, role: "walk", writer: "walk-vessel", selection_ref: "sel-1", root: personAskId, ...expTrue.body, due_at_ms: Date.now() - 10 });

    // 2. Out-of-sample unprobed target: false prediction -> r=0
    const expFalse = expectTarget({
      target: `http://127.0.0.1:${apiSrv.port}/item/8`,
      driver_spec: { kind: "http", method: "GET", response_format: "json", mutates: false },
      path: "parity",
      op: "eq",
      expected: "odd",
    }, lastObservedData, lastObservedDigests);
    expect(expFalse.status).toBe(200);
    wal.push({ id: "pe-false", seq: seq++, role: "walk", writer: "walk-vessel", selection_ref: "sel-2", root: personAskId, ...expFalse.body, due_at_ms: Date.now() - 10 });

    const w1 = await runWatch({ write: true });
    expect(w1.body.verified_expectations).toBe(2);

    const vTrue = wal.find((r) => r.shape === "probeVerdict" && r.expectation_ref === "pe-true");
    const vFalse = wal.find((r) => r.shape === "probeVerdict" && r.expectation_ref === "pe-false");
    expect(vTrue?.r).toBe(1);
    expect(vTrue?.input_refs).toEqual(["pe-true"]);
    expect(vFalse?.r).toBe(0);
    expect(vFalse?.input_refs).toEqual(["pe-false"]);

    // 3. Degenerate baseline p0 >= 0.95 after 4 identical always-true trials -> 5th emits abstain: true with NO r field
    for (let k = 1; k <= 5; k++) {
      const id = `pe-triv-${k}`;
      wal.push({
        id, seq: seq++, shape: "probeExpectation", role: "walk", writer: "walk-vessel", selection_ref: "sel-1", root: personAskId,
        target: `http://127.0.0.1:${apiSrv.port}/item/${10 + k}`,
        driver_spec: { kind: "http", method: "GET", response_format: "json", mutates: false },
        path: "id", op: "type", expected: "number", due_at_ms: Date.now() - 10,
      });
    }
    await runWatch({ write: true });
    const v4 = wal.find((r) => r.shape === "probeVerdict" && r.expectation_ref === "pe-triv-4");
    const v5 = wal.find((r) => r.shape === "probeVerdict" && r.expectation_ref === "pe-triv-5");
    expect(v4?.r).toBe(1);
    expect(v5?.abstain).toBe(true);
    expect(v5?.why).toBe("degenerate_baseline_p0");
    expect("r" in (v5 ?? {})).toBe(false);
  });
});
