import { afterAll, beforeAll, describe, expect, test } from "bun:test";

describe("horizon-vessel lineage replay, exposure r=1, and non-locking supersession", () => {
  let discServer: ReturnType<typeof Bun.serve>;
  let feedServer: ReturnType<typeof Bun.serve>;
  let origFetch: typeof globalThis.fetch;
  let feedVersion = 1;
  let walRows: Array<Record<string, unknown>> = [];
  let seq = 1;

  beforeAll(() => {
    feedServer = Bun.serve({
      port: 18940,
      fetch: () => Response.json({ version: feedVersion, items: [feedVersion * 10] }),
    });
    discServer = Bun.serve({
      port: 0,
      fetch: async (req) => {
        const url = new URL(req.url);
        if (url.pathname === "/register") return Response.json({ ok: true });
        if (url.pathname === "/resolve") {
          const { pointer } = (await req.json()) as { pointer: Record<string, unknown> };
          if (pointer.type === "record_read") {
            if (pointer.head === true) return Response.json({ content: { at_seq: seq } });
            const sh = pointer.shape;
            const where = (pointer.where ?? {}) as Record<string, unknown>;
            const out = walRows.filter((r) =>
              (sh === undefined || r.shape === sh)
              && Object.entries(where).every(([k, v]) => String(r[k]) === String(v)),
            );
            return Response.json({ content: out });
          }
          if (pointer.type === "record_write") {
            const row = { id: `row-${seq}`, seq: seq++, role: pointer.role, writer: pointer.writer, ...(pointer.row as object) };
            walRows.push(row);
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
        const target = `http://127.0.0.1:${discServer.port}${new URL(url).pathname}`;
        return origFetch(target, init);
      }
      return origFetch(input, init);
    }) as typeof globalThis.fetch;
    process.env.DISCOVERY_ENDPOINT = `http://127.0.0.1:${discServer.port}`;
    process.env.METABOB_API_KEY = "test-key";
    process.env.VESSEL_ID = "horizon-vessel";
    process.env.VESSEL_ENDPOINT = "http://127.0.0.1:18941";
  });

  afterAll(() => {
    globalThis.fetch = origFetch;
    discServer?.stop(true);
    feedServer?.stop(true);
  });

  test("[MUST-FAIL] replayBoundShapes merges detector + walk boundShape input_refs and selection_ref, and runWatch awards r=1 on person exposure and supersedes without locking", async () => {
    const { boundShapes, replayBoundShapes } = await import("../src/bind");
    const { lastEmittedDigests, lastObservedDigests, runWatch } = await import("../src/watch");

    walRows = [
      {
        id: "bs-det-1", seq: seq++, shape: "boundShape", role: "detector", writer: "horizon-vessel",
        shape_name: "unit_feed", answer_shape: "unitFeedResult", target: `http://127.0.0.1:${feedServer.port}`,
        driver_spec: { kind: "http", method: "GET", path: "/", response_format: "json", mutates: false },
        input_schema: { type: "object", properties: {} }, mutates: false, description: "test", input_refs: [],
      },
      {
        id: "bs-walk-2", seq: seq++, shape: "boundShape", role: "walk", writer: "walk-vessel",
        shape_name: "unit_feed", answer_shape: "unitFeedResult", target: `http://127.0.0.1:${feedServer.port}`,
        driver_spec: { kind: "http", method: "GET", path: "/", response_format: "json", mutates: false },
        input_schema: { type: "object", properties: {} }, mutates: false, description: "test",
        selection_ref: "sel-bind-walk", input_refs: ["human-standing-ask-1"],
      },
    ];
    boundShapes.clear();
    lastObservedDigests.clear();
    lastEmittedDigests.clear();

    await replayBoundShapes();
    const b = boundShapes.get("unit_feed");
    expect(b?.input_refs).toContain("human-standing-ask-1");
    expect(b?.bind_selection_ref).toBe("sel-bind-walk");

    // Baseline + change -> world_changed carries lineage input_refs
    await runWatch({ write: true });
    feedVersion = 2;
    const w1 = await runWatch({ write: true });
    expect(w1.body.novelty).toBe(1);
    const ask1 = walRows.filter((r) => r.shape === "world_changed").at(-1)!;
    expect(ask1.input_refs).toContain("human-standing-ask-1");

    // Walk answers ask1 and person exposure cites ans1 -> awards r=1
    walRows.push(
      { id: "sel-1", seq: seq++, shape: "selection", role: "walk", writer: "walk-vessel", root: ask1.id, a: "call/unit_feed", input_refs: [ask1.id] },
      { id: "hop-1", seq: seq++, shape: "hop", phase: "ended", role: "walk", writer: "walk-vessel", root: ask1.id, selection_ref: "sel-1", input_refs: [ask1.id] },
      { id: "ans-1", seq: seq++, shape: "answer", role: "described", writer: "described-shape-vessel", root: ask1.id, text: "v2", input_refs: [ask1.id] },
      { id: "exp-1", seq: seq++, shape: "exposure", role: "person", writer: "u1", shown: [{ id: "ans-1", shape: "answer" }], input_refs: ["ans-1"] },
    );
    const w2 = await runWatch({ write: true });
    expect(w2.body.verified_novelty).toBe(1);
    expect(walRows.some((r) => r.shape === "outcome" && r.root === ask1.id && r.r === 1)).toBe(true);

    // Next change -> answered without exposure -> subsequent change is NOT locked and supersedes citing ans-2
    feedVersion = 3;
    await runWatch({ write: true });
    const ask2 = walRows.filter((r) => r.shape === "world_changed").at(-1)!;
    walRows.push(
      { id: "sel-2", seq: seq++, shape: "selection", role: "walk", writer: "walk-vessel", root: ask2.id, a: "call/unit_feed", input_refs: [ask2.id] },
      { id: "hop-2", seq: seq++, shape: "hop", phase: "ended", role: "walk", writer: "walk-vessel", root: ask2.id, selection_ref: "sel-2", input_refs: [ask2.id] },
      { id: "ans-2", seq: seq++, shape: "answer", role: "described", writer: "described-shape-vessel", root: ask2.id, text: "v3", input_refs: [ask2.id] },
    );
    feedVersion = 4;
    const w3 = await runWatch({ write: true });
    expect(w3.body.novelty).toBe(1);
    const sup = walRows.find((r) => r.shape === "outcome" && r.root === ask2.id && r.why === "superseded_novelty_ask");
    expect(sup?.r).toBe(0);
    expect(sup?.input_refs).toContain("ans-2");
  });

  test("[MUST-FAIL] candidateNamesFor disambiguates paths, shape_bind guards name collisions & widens template params, and runWatch caps array previews at 5 and skips novelty-bound or parameterized-instance shapes", async () => {
    const { candidateNamesFor } = await import("../src/inspect");
    const { bindShape, boundShapes } = await import("../src/bind");
    const { lastEmittedDigests, lastObservedDigests, runWatch } = await import("../src/watch");

    const topCand = candidateNamesFor("https://api.example.test/v0/topstories.json").candidate_shape_name;
    const itemConcrete = candidateNamesFor("https://api.example.test/v0/item/50888574.json").candidate_shape_name;
    const itemParam = candidateNamesFor("https://api.example.test/v0/item/{id}.json").candidate_shape_name;
    expect(topCand).not.toBe(itemConcrete);
    expect(topCand).not.toBe(itemParam);
    expect(itemConcrete).not.toBe(itemParam);
    expect(itemConcrete).toContain("50888574");

    let arrItems = [101, 102, 103, 104, 105, 106, 107, 108];
    const multiSrv = Bun.serve({
      port: 0,
      fetch: (req) => {
        const u = new URL(req.url);
        if (u.pathname === "/v0/list.json") return Response.json(arrItems);
        const m = u.pathname.match(/^\/v0\/item\/(\d+)\.json$/);
        if (m) return Response.json({ id: Number(m[1]), title: `Item ${m[1]}` });
        return new Response("not found", { status: 404 });
      },
    });
    try {
      boundShapes.clear();
      lastObservedDigests.clear();
      lastEmittedDigests.clear();
      walRows = [];

      const b1 = await bindShape({
        shape_name: "hz_list_feed",
        answer_shape: "hz_list_feedOut",
        target: `http://127.0.0.1:${multiSrv.port}/v0/list.json`,
        driver_spec: { kind: "http", method: "GET", response_format: "json", mutates: false },
      });
      expect(b1.status).toBe(200);

      // Name collision on different endpoint returns 422 shape_name_collision
      const collision = await bindShape({
        shape_name: "hz_list_feed",
        answer_shape: "hz_list_feedOut",
        target: `http://127.0.0.1:${multiSrv.port}/v0/item/101.json`,
        driver_spec: { kind: "http", method: "GET", response_format: "json", mutates: false },
      });
      expect(collision.status).toBe(422);
      expect(collision.body.class).toBe("shape_name_collision");

      // Parameterized shape widens {id} schema to string/number/integer
      const bParam = await bindShape({
        shape_name: "hz_item_param",
        answer_shape: "hz_item_paramOut",
        target: `http://127.0.0.1:${multiSrv.port}/v0/item/{id}.json`,
        driver_spec: { kind: "http", method: "GET", response_format: "json", mutates: false },
        input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
        sample_args: { id: 101 },
      });
      expect(bParam.status).toBe(200);
      expect((boundShapes.get("hz_item_param")?.input_schema as any)?.properties?.id?.type).toEqual(["string", "number", "integer"]);

      // Concrete instance of parameterized shape & novelty-bound shape are NOT polled by runWatch
      const novAskId = "wc-nov-1";
      walRows.push(
        { id: novAskId, seq: seq++, shape: "world_changed", role: "detector", writer: "horizon-vessel", bound_shape: "hz_other_feed" },
        { id: "sel-nov-bind", seq: seq++, shape: "selection", role: "walk", writer: "walk-vessel", root: novAskId, a: "call/shape_bind" },
      );
      const bConcrete = await bindShape({
        shape_name: "hz_item_101",
        answer_shape: "hz_item_101Out",
        target: `http://127.0.0.1:${multiSrv.port}/v0/item/101.json`,
        driver_spec: { kind: "http", method: "GET", response_format: "json", mutates: false },
        selection_ref: "sel-nov-bind",
      });
      expect(bConcrete.status).toBe(200);

      await runWatch({ write: true });
      arrItems = [201, 202, 203, 204, 205, 206, 207, 208];
      const wRes = await runWatch({ write: true });
      const polledNames = (wRes.body.polled as Array<{ shape_name: string }>).map((p) => p.shape_name);
      expect(polledNames).toEqual(["hz_list_feed"]);
      const latestWc = walRows.filter((r) => r.shape === "world_changed" && r.bound_shape === "hz_list_feed").at(-1)!;
      expect(latestWc.observed).toEqual([201, 202, 203, 204, 205]);
      expect(String(latestWc.what)).toContain("[201,202,203,204,205]");
      expect(String(latestWc.what)).not.toContain("206");
    } finally {
      multiSrv.stop(true);
    }
  });
});
