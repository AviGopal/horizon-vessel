import { describe, expect, test } from "bun:test";
import { checkCliTarget, checkHttpOrTcpTarget } from "../src/ssrf";
import { FramingError, parseResponse } from "../src/probe";
import { boundShapes, executeBoundShape, observedTargets } from "../src/bind";
import { parseProcNetTcp, detectTcpOrHttp } from "../src/watch";
import { inspectTarget } from "../src/inspect";
import { extractPointer } from "../src/index";

describe("horizon-vessel core", () => {
  test("SSRF guard blocks substrate control ports and protected CLI paths", () => {
    expect(checkHttpOrTcpTarget("http://127.0.0.1:8100")).not.toBeNull();
    expect(checkHttpOrTcpTarget("http://127.0.0.1:8000")).not.toBeNull();
    expect(checkHttpOrTcpTarget("http://169.254.169.254/latest")).not.toBeNull();
    expect(checkHttpOrTcpTarget("http://127.0.0.1:9410/status")).toBeNull();
    expect(checkCliTarget("/vessels/records-vessel/src/index.ts")).not.toBeNull();
    expect(checkCliTarget("/usr/local/share/horizon/bin/ops-sqlite")).toBeNull();
  });

  test("parseResponse throws FramingError on multi-line NDJSON when format is json", () => {
    expect(parseResponse("{\"ok\":true}", "json")).toEqual({ ok: true });
    expect(() => parseResponse("{\"a\":1}\n{\"a\":2}\n", "json")).toThrow(FramingError);
  });

  test("read-before-mutate refuses mutating bound shape until target is observed", async () => {
    boundShapes.set("test_mutate", {
      shape_name: "test_mutate",
      answer_shape: "testMutated",
      target: "http://127.0.0.1:9998",
      driver_spec: { kind: "http", method: "POST", path_template: "/act", mutates: true },
      input_schema: { type: "object", properties: {} },
      mutates: true,
      description: "test",
    });
    observedTargets.delete("http://127.0.0.1:9998");
    const res = await executeBoundShape("test_mutate", { type: "test_mutate" });
    expect(res.status).toBe(422);
    expect(res.body.class).toBe("read_before_mutate");
    boundShapes.delete("test_mutate");
  });

  test("parseProcNetTcp extracts listening non-substrate ports only", () => {
    const sample = [
      "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
      "   0: 0100007F:1FA4 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 100",
      "   1: 0100007F:24C2 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 101",
      "   2: 0100007F:24C3 00000000:0000 01 00000000:00000000 00:00000000 00000000     0        0 102",
    ].join("\n");
    expect(parseProcNetTcp(sample)).toEqual([9410]);
  });

  test("extractPointer unwraps discovery impulse and direct pointer envelopes", () => {
    expect(extractPointer({ impulse: { pointer: { type: "target_watch" } } })?.shape).toBe("target_watch");
    expect(extractPointer({ pointer: { type: "target_inspect", target: "http://127.0.0.1:9410" } })?.shape).toBe("target_inspect");
  });
});

test("buildRegistrationPayload enforces canonical driver_spec schema without free prose", async () => {
  const { buildRegistrationPayload } = await import("../src/bind");
  const reg = buildRegistrationPayload() as { shape_inputs: Record<string, any> };
  expect(reg.shape_inputs.target_probe.additionalProperties).toBe(false);
  expect(reg.shape_inputs.target_probe.properties.driver_spec.additionalProperties).toBe(false);
  expect(reg.shape_inputs.target_probe.properties.sample_args).toEqual({ type: "object" });
  expect(reg.shape_inputs.shape_bind.properties.input_schema).toEqual({ type: "object" });
  expect(reg.shape_inputs.shape_bind.properties.sample_args).toEqual({ type: "object" });
  expect(reg.shape_inputs.shape_bind.properties.description).toBeUndefined();
});

test("[MUST-FAIL] non-HTTP TCP banner target returns 422 on HTTP inspect, classifies as tcp, and inspects cleanly via tcp", async () => {
  const tcpSrv = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(s) { s.write("RFB 003.008\n"); },
      data(s) { s.end(); },
    },
  });
  const httpSrv = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() { return new Response("ok"); },
  });
  try {
    const classifiedTcp = await detectTcpOrHttp(tcpSrv.port);
    expect(classifiedTcp).toEqual({ target: `tcp://127.0.0.1:${tcpSrv.port}`, kind: "tcp", slug: `tcp-${tcpSrv.port}` });
    const classifiedHttp = await detectTcpOrHttp(httpSrv.port!);
    expect(classifiedHttp).toEqual({ target: `http://127.0.0.1:${httpSrv.port}`, kind: "http", slug: `tcp-${httpSrv.port}` });

    const badHttp = await inspectTarget({ target: `http://127.0.0.1:${tcpSrv.port}`, kind: "http" });
    expect(badHttp.status).toBe(422);

    const okTcp = await inspectTarget({ target: `tcp://127.0.0.1:${tcpSrv.port}`, kind: "tcp" });
    expect(okTcp.status).toBe(200);
    expect(okTcp.body.ok).toBe(true);
    expect(okTcp.body.banner).toBe("RFB 003.008\n");
  } finally {
    tcpSrv.stop(true);
    httpSrv.stop(true);
  }
});

test("[MUST-FAIL] runWatch emits purely factual gap summaries with zero tool-recipe prose", async () => {
  const { runWatch } = await import("../src/watch");
  const { readFileSync } = await import("node:fs");
  const watchSummaries = readFileSync(new URL("../src/watch.ts", import.meta.url), "utf8")
    .split(/\r?\n/)
    .filter((l) => l.includes("summary:"))
    .join("\n");
  for (const forbidden of ["target_inspect", "target_probe", "shape_bind", "concept-db", "read before mutating"]) {
    expect(watchSummaries).not.toContain(forbidden);
  }
  const driftedSrv = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      return Response.json({ status: "degraded", ok: false, pending_event_id: "ev-1" });
    },
  });
  const realFetch = globalThis.fetch;
  const wrote: Array<Record<string, unknown>> = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    if (u.includes("/resolve")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { pointer?: Record<string, unknown> };
      const p = body.pointer ?? {};
      if (p.type === "record_write") {
        wrote.push((p.row ?? {}) as Record<string, unknown>);
        return Response.json({ content: { id: `w-${wrote.length}`, seq: wrote.length } });
      }
      if (p.head === true) return Response.json({ content: { at_seq: 10 } });
      return Response.json({ content: [] });
    }
    return realFetch(url as any, init);
  }) as typeof fetch;
  boundShapes.set("test_drift_read", {
    shape_name: "test_drift_read",
    answer_shape: "testDriftRead",
    target: `http://127.0.0.1:${driftedSrv.port}`,
    driver_spec: { kind: "http", method: "GET", path_template: "/", mutates: false },
    input_schema: { type: "object", properties: {} },
    mutates: false,
    description: "read",
  });
  try {
    await runWatch({ type: "target_watch", write: true });
    const driftGap = wrote.find((r) => r.shape === "gap" && r.gap_id === "horizon:drift:test_drift_read");
    expect(driftGap).toBeDefined();
    expect(driftGap?.goal_vector).toEqual({ gapObservation: 1 });
    const summary = String(driftGap?.summary ?? "");
    expect(summary).toContain("reported drifted state");
    for (const forbidden of ["target_inspect", "target_probe", "shape_bind", "concept-db", "read before mutating"]) {
      expect(summary).not.toContain(forbidden);
    }
  } finally {
    boundShapes.delete("test_drift_read");
    globalThis.fetch = realFetch;
    driftedSrv.stop(true);
  }
});

test("[MUST-FAIL] runWatch detects external content-digest novelty without false-firing on unchanged polls, and verifies grounded answers", async () => {
  const { runWatch, lastObservedDigests } = await import("../src/watch");
  let payload: Record<string, unknown> = { release: "v1.0.0", items: ["a"], timestamp: "2026-12-11T00:00:00Z" };
  const feedSrv = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() { return Response.json(payload); },
  });
  const realFetch = globalThis.fetch;
  const wal: Array<Record<string, unknown>> = [];
  let seq = 0;
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    if (u.includes("/resolve")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { pointer?: Record<string, unknown> };
      const p = body.pointer ?? {};
      if (p.type === "record_write") {
        const row = { ...(p.row as Record<string, unknown>), id: `row-${++seq}`, seq, writer: p.writer, role: p.role };
        wal.push(row);
        return Response.json({ content: row });
      }
      if (p.head === true) return Response.json({ content: { at_seq: seq } });
      if (p.shape === "horizonObservation") return Response.json({ content: wal.filter((r) => r.shape === "horizonObservation") });
      if (p.shape === "world_changed") return Response.json({ content: wal.filter((r) => r.shape === "world_changed") });
      if (p.shape === "answer") return Response.json({ content: wal.filter((r) => r.shape === "answer") });
      if (p.shape === "outcome") return Response.json({ content: wal.filter((r) => r.shape === "outcome") });
      if (p.shape === "selection") return Response.json({ content: wal.filter((r) => r.shape === "selection") });
      if (p.shape === "hop") return Response.json({ content: wal.filter((r) => r.shape === "hop") });
      return Response.json({ content: [] });
    }
    return realFetch(url as any, init);
  }) as typeof fetch;

  lastObservedDigests.delete("ext_feed");
  boundShapes.set("ext_feed", {
    shape_name: "ext_feed",
    answer_shape: "extFeedResult",
    target: `http://127.0.0.1:${feedSrv.port}`,
    driver_spec: { kind: "http", method: "GET", path_template: "/", mutates: false },
    input_schema: { type: "object", properties: {} },
    mutates: false,
    description: "external feed",
  });
  try {
    // Poll 1: baseline observation, no world_changed spam
    const r1 = await runWatch({ type: "target_watch", write: true });
    expect(r1.body.novelty).toBe(0);
    expect(wal.filter((r) => r.shape === "world_changed").length).toBe(0);
    expect(wal.filter((r) => r.shape === "horizonObservation").length).toBe(1);

    // Poll 2: only volatile timestamp changed -> still no world_changed
    payload = { release: "v1.0.0", items: ["a"], timestamp: "2026-12-11T00:05:00Z" };
    const r2 = await runWatch({ type: "target_watch", write: true });
    expect(r2.body.novelty).toBe(0);
    expect(wal.filter((r) => r.shape === "world_changed").length).toBe(0);

    // Poll 3: real external content update -> emits world_changed novelty ask
    payload = { release: "v2.0.0", items: ["a", "b"], timestamp: "2026-12-11T00:10:00Z" };
    const r3 = await runWatch({ type: "target_watch", write: true });
    expect(r3.body.novelty).toBe(1);
    const ask = wal.find((r) => r.shape === "world_changed");
    expect(ask).toBeDefined();
    expect(String(ask?.what ?? "")).toContain("v2.0.0");

    // Simulate walk calling a tool and writing a grounded answer for the novelty ask
    const selId = `sel-${++seq}`;
    wal.push({ id: selId, seq, shape: "selection", role: "walk", a: "call/ext_feed", root: ask!.id, pool_refs: [ask!.id] });
    wal.push({ id: `hop-${++seq}`, seq, shape: "hop", role: "walk", phase: "ended", selection_ref: selId });
    const ansId = `ans-${++seq}`;
    wal.push({ id: ansId, seq, shape: "answer", role: "described", root: ask!.id, input_refs: [ask!.id], text: "Release v2.0.0 added item b." });

    // Poll 4a: without downstream consumption, no synthetic r=1 is minted
    const r4a = await runWatch({ type: "target_watch", write: true });
    expect(r4a.body.verified_novelty).toBe(0);
    expect(wal.find((r) => r.shape === "outcome" && r.role === "detector")).toBeUndefined();

    // Poll 4b: once a downstream root consumes ansId, detector writes outcome { r: 1 }
    wal.push({ id: `sel-down-${++seq}`, seq, shape: "selection", role: "walk", a: "call/ext_feed", root: "other-root", input_refs: [ansId] });
    const r4 = await runWatch({ type: "target_watch", write: true });
    expect(r4.body.verified_novelty).toBe(1);
    const out = wal.find((r) => r.shape === "outcome" && r.role === "detector");
    expect(out?.r).toBe(1);
    expect(out?.input_refs).toEqual([ask!.id, ansId]);
  } finally {
    boundShapes.delete("ext_feed");
    lastObservedDigests.delete("ext_feed");
    globalThis.fetch = realFetch;
    feedSrv.stop(true);
  }
});

test("[MUST-FAIL] Path 2 anti-cheating: zero INTERNAL_METADATA_CALLS, zero pre-written graduated resolvers, dynamic graduated loader + 24/7 3-gate unattended grading", async () => {
  const { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const watchSrc = readFileSync(new URL("../src/watch.ts", import.meta.url), "utf8");
  expect(watchSrc).not.toContain("INTERNAL_METADATA_CALLS");

  // Dynamic graduated resolver loader executes Promise.all fan-out natively via /resolve
  const { graduatedResolvers, loadGraduatedResolvers } = await import("../src/graduated/index");
  const { app } = await import("../src/index");
  const gradDir = new URL("../src/graduated", import.meta.url).pathname;
  const gradModules = readdirSync(gradDir).filter(
    (f) => (f.endsWith(".ts") || f.endsWith(".js")) && f !== "index.ts" && f !== "index.js" && !f.endsWith(".d.ts") && !f.includes(".test.") && !f.includes(".spec.") && !f.startsWith("."),
  );
  const loadedShipped = await loadGraduatedResolvers(gradDir);
  expect(loadedShipped.length).toBe(gradModules.length);
  const tmpDir = mkdtempSync(join(tmpdir(), "grad-test-"));
  try {
    writeFileSync(
      join(tmpDir, "demo_batch.ts"),
      `export default {
        shape_name: "demo_batch_resolver",
        answer_shape: "demoBatchResult",
        description: "Batch resolve items",
        input_schema: { type: "object", required: ["ids"], properties: { ids: { type: "array", items: { type: "number" } } } },
        run: async (args) => {
          const ids = Array.isArray(args.ids) ? args.ids : [];
          const items = await Promise.all(ids.map(async (id) => ({ id, doubled: Number(id) * 2 })));
          return { count: items.length, items };
        },
      };\n`,
    );
    const loaded = await loadGraduatedResolvers(tmpDir);
    expect(loaded.map((r) => r.shape_name)).toContain("demo_batch_resolver");
    const res = await app.request("/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pointer: { type: "demo_batch_resolver", ids: [3, 7] } }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { shape: string; ok: boolean; count: number; items: Array<{ id: number; doubled: number }> };
    expect(body).toEqual({ shape: "demoBatchResult", ok: true, count: 2, items: [{ id: 3, doubled: 6 }, { id: 7, doubled: 14 }] });
  } finally {
    graduatedResolvers.delete("demo_batch_resolver");
    rmSync(tmpDir, { recursive: true, force: true });
  }

  // Real consumption-closure grading (no synthetic 3-gate prose verifier)
  const { runWatch, computeWorldDelta } = await import("../src/watch");
  expect(computeWorldDelta([101, 102], [102, 103, 104]).added).toEqual([103, 104]);

  const realFetch = globalThis.fetch;
  const wal: Array<Record<string, unknown>> = [];
  let seq = 0;
  const pushRow = (r: Record<string, unknown>) => {
    const row = { id: `r-${++seq}`, seq, ...r };
    wal.push(row);
    return row;
  };
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    if (u.includes("/resolve")) {
      const p = (JSON.parse(String(init?.body ?? "{}")) as { pointer?: Record<string, unknown> }).pointer ?? {};
      if (p.type === "record_write") {
        const row = pushRow({ ...(p.row as Record<string, unknown>), writer: p.writer, role: p.role });
        return Response.json({ content: row });
      }
      if (p.type === "shapeDescriptions") {
        return Response.json({
          content: {
            shape_inputs: {
              record_read: { type: "object", "x-introspection": true },
              ext_item: { type: "object", "x-pure-read": true },
            },
            shape_answers: { record_read: "recordReadResult", ext_item: "extItemResult" },
          },
        });
      }
      if (p.head === true) return Response.json({ content: { at_seq: seq } });
      if (p.shape === "hop" && (p.where as any)?.phase === "ended") return Response.json({ content: wal.filter((r) => r.shape === "hop" && r.phase === "ended") });
      if (p.shape === "world_changed" && (p.where as any)?.role === "person") return Response.json({ content: wal.filter((r) => r.shape === "world_changed" && r.role === "person") });
      if (p.shape === "world_changed" && (p.where as any)?.role === "detector") return Response.json({ content: wal.filter((r) => r.shape === "world_changed" && r.role === "detector") });
      if (p.shape) return Response.json({ content: wal.filter((r) => r.shape === p.shape) });
      if ((p.where as any)?.role === "walk") return Response.json({ content: wal.filter((r) => r.role === "walk") });
      if ((p.where as any)?.role === "described") return Response.json({ content: wal.filter((r) => r.role === "described") });
      return Response.json({ content: [] });
    }
    return realFetch(url as any, init);
  }) as typeof fetch;

  try {
    // Case 1: Introspection-only prose answer -> r=0 (uncited_or_unprobed_external_state)
    const ask1 = pushRow({ shape: "world_changed", role: "detector", writer: "horizon-vessel", bound_shape: "hz_feed", what: "New item 501", delta: { added: [501], changed_keys: [] } });
    const sel1 = pushRow({ shape: "selection", role: "walk", root: ask1.id, a: "call/record_read" });
    pushRow({ shape: "hop", role: "walk", phase: "ended", selection_ref: sel1.id, output: { rows: [] } });
    pushRow({ shape: "answer", role: "described", root: ask1.id, input_refs: [ask1.id], text: "Saw 501" });

    // Case 2: Unconsumed prose answer on superseded feed -> r=0 (superseded_novelty_ask), NEVER synthetic verified_external_evidence
    const ask2 = pushRow({ shape: "world_changed", role: "detector", writer: "horizon-vessel", bound_shape: "hz_feed", what: "New item 502", delta: { added: [502], changed_keys: [] } });
    const sel2 = pushRow({ shape: "selection", role: "walk", root: ask2.id, a: "call/ext_item" });
    const hop2 = pushRow({ shape: "hop", role: "walk", phase: "ended", selection_ref: sel2.id, output: { shape: "extItemResult", title: "Distributed Consensus Paper" } });
    pushRow({ shape: "answer", role: "described", root: ask2.id, input_refs: [ask2.id, hop2.id], text: "Item 502 is Distributed Consensus Paper." });

    // Case 3: $0 structured deliverable (conceptStored, NO prose answer) superseded passively -> r=0, abstain: true (unconsumed_passive_supersession)
    const ask3 = pushRow({ shape: "world_changed", role: "detector", writer: "horizon-vessel", bound_shape: "hz_feed", what: "New item 503", delta: { added: [503], changed_keys: [] } });
    const sel3 = pushRow({ shape: "selection", role: "walk", root: ask3.id, a: "call/ext_item" });
    pushRow({ shape: "hop", role: "walk", phase: "ended", selection_ref: sel3.id, output: { shape: "conceptStored", concept_id: "concept_passive_503" } });
    pushRow({ shape: "conceptStored", role: "walk", root: ask3.id, selection_ref: sel3.id, concept_id: "concept_passive_503", input_refs: [ask3.id] });

    // Case 4: $0 structured deliverable (conceptStored, NO prose answer) consumed by another root's selection via concept_id -> r=1
    const ask4 = pushRow({ shape: "world_changed", role: "detector", writer: "horizon-vessel", bound_shape: "hz_feed", what: "New item 504", delta: { added: [504], changed_keys: [] } });
    const sel4 = pushRow({ shape: "selection", role: "walk", root: ask4.id, a: "call/ext_item" });
    pushRow({ shape: "hop", role: "walk", phase: "ended", selection_ref: sel4.id, output: { shape: "conceptStored", concept_id: "concept_used_504" } });
    pushRow({ shape: "conceptStored", role: "walk", root: ask4.id, selection_ref: sel4.id, concept_id: "concept_used_504", input_refs: [ask4.id] });
    const personAsk = pushRow({ shape: "world_changed", role: "person", writer: "person-1", what: "summarize item 504" });
    pushRow({ shape: "selection", role: "walk", root: personAsk.id, a: "produce/answer/ch1", input_refs: [personAsk.id, "concept_used_504"] });

    // Case 5: Latest unconsumed prose answer (not superseded yet) -> stays ungraded (0 synthetic r=1)
    const ask5 = pushRow({ shape: "world_changed", role: "detector", writer: "horizon-vessel", bound_shape: "hz_feed", what: "New item 505", delta: { added: [505], changed_keys: [] } });
    const sel5 = pushRow({ shape: "selection", role: "walk", root: ask5.id, a: "call/ext_item" });
    const hop5 = pushRow({ shape: "hop", role: "walk", phase: "ended", selection_ref: sel5.id, output: { shape: "extItemResult", title: "Latest Unconsumed Paper" } });
    pushRow({ shape: "answer", role: "described", root: ask5.id, input_refs: [ask5.id, hop5.id], text: "Item 505 is Latest Unconsumed Paper." });

    const res = await runWatch({ type: "target_watch", write: true });
    expect(res.body.verified_novelty).toBe(1);
    const outs = wal.filter((r) => r.shape === "outcome" && r.role === "detector");
    expect(outs.find((o) => o.root === ask1.id)).toMatchObject({ r: 0, why: "uncited_or_unprobed_external_state" });
    expect(outs.find((o) => o.root === ask2.id)).toMatchObject({ r: 0, why: "superseded_novelty_ask" });
    expect(outs.find((o) => o.root === ask3.id)).toMatchObject({ r: 0, abstain: true, why: "unconsumed_passive_supersession" });
    expect(outs.find((o) => o.root === ask4.id)).toMatchObject({ r: 1 });
    expect(outs.find((o) => o.root === ask5.id)).toBeUndefined();
    expect(outs.some((o) => o.why === "verified_external_evidence")).toBe(false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("[MUST-FAIL] buildRegistrationPayload enforces Law-11 placement-free metadata for bound and graduated shapes and rejects colon/hyphen graduated names", async () => {
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { buildRegistrationPayload, DISCOVERY_ADDRESS_RE } = await import("../src/bind");
  const { graduatedResolvers, loadGraduatedResolvers } = await import("../src/graduated/index");

  await loadGraduatedResolvers();
  const tmpDir = mkdtempSync(join(tmpdir(), "grad-law11-"));
  boundShapes.set("test_law11_bound", {
    shape_name: "test_law11_bound",
    answer_shape: "testLaw11BoundOut",
    target: "https://example.com:8443/v0/item/1.json",
    driver_spec: { kind: "http", method: "GET", path_template: "/", mutates: false },
    input_schema: {
      type: "object",
      properties: {
        id: {
          type: "integer",
          description: "Fetch via https://example.com:8443/v0/item/1.json or 127.0.0.1:9410/status or [::1]:8080 or records-vessel:8510",
        },
      },
    },
    mutates: false,
    description: "Bound test_law11_bound for https://example.com:8443/v0/item/1.json and 127.0.0.1:9410/status",
  });
  graduatedResolvers.set("test_law11_grad", {
    shape_name: "test_law11_grad",
    answer_shape: "testLaw11GradOut",
    description: "Graduated resolver calling https://example.com:8443/v0/item/1.json via records-vessel:8510 and [::1]:8080",
    input_schema: {
      type: "object",
      properties: {
        item_id: {
          type: "integer",
          description: "Item from https://example.com:8443/v0/item/1.json (127.0.0.1:9410/status)",
        },
      },
    },
    mutates: false,
    run: async () => ({ ok: true }),
  });

  try {
    const reg = buildRegistrationPayload() as {
      shapes: string[];
      shape_descriptions: Record<string, string>;
      shape_inputs: Record<string, unknown>;
      shape_answers: Record<string, string>;
    };
    expect(reg.shapes).toContain("test_law11_bound");
    expect(reg.shapes).toContain("test_law11_grad");
    for (const s of reg.shapes) {
      expect(DISCOVERY_ADDRESS_RE.test(reg.shape_descriptions[s] ?? "")).toBe(false);
      expect(DISCOVERY_ADDRESS_RE.test(JSON.stringify(reg.shape_inputs[s]))).toBe(false);
      expect(typeof reg.shape_answers[s]).toBe("string");
    }

    writeFileSync(
      join(tmpDir, "bad_name.ts"),
      `export default {
        shape_name: "bad_shape_name",
        answer_shape: "bad-answer:1",
        description: "Invalid answer_shape with hyphen and colon",
        input_schema: { type: "object", properties: {} },
        run: async () => ({ ok: true }),
      };\n`,
    );
    const badLoaded = await loadGraduatedResolvers(tmpDir);
    expect(badLoaded.map((r) => r.shape_name)).not.toContain("bad_shape_name");
    expect(graduatedResolvers.has("bad_shape_name")).toBe(false);
  } finally {
    boundShapes.delete("test_law11_bound");
    graduatedResolvers.delete("test_law11_grad");
    graduatedResolvers.delete("bad_shape_name");
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
