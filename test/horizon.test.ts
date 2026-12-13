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
