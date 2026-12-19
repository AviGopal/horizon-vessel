import { afterAll, beforeAll, describe, expect, test } from "bun:test";

describe("horizon-vessel world_changed observed projection for array-of-object feeds", () => {
  let discServer: ReturnType<typeof Bun.serve>;
  let feedServer: ReturnType<typeof Bun.serve>;
  let origFetch: typeof globalThis.fetch;
  let stories: Array<Record<string, unknown>> = [];
  let walRows: Array<Record<string, unknown>> = [];
  let seq = 1;

  beforeAll(() => {
    feedServer = Bun.serve({
      port: 18950,
      fetch: () => Response.json(stories),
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
    process.env.VESSEL_ENDPOINT = "http://127.0.0.1:18951";
  });

  afterAll(() => {
    globalThis.fetch = origFetch;
    discServer?.stop(true);
    feedServer?.stop(true);
  });

  test("[MUST-FAIL] runWatch projects array-of-object feed payloads into readable observed entries carrying short_id, title and score", async () => {
    const { bindShape, boundShapes } = await import("../src/bind");
    const { lastEmittedDigests, lastObservedDigests, runWatch } = await import("../src/watch");

    stories = [
      { short_id: "aaa111", title: "Old Story One", score: 10, comment_count: 2, tags: ["compilers"], submitted_by: "u1", body: "x".repeat(800) },
    ];
    walRows = [];
    boundShapes.clear();
    lastObservedDigests.clear();
    lastEmittedDigests.clear();

    const b1 = await bindShape({
      shape_name: "hz_stories_feed",
      answer_shape: "hz_stories_feedOut",
      target: `http://127.0.0.1:${feedServer.port}/hottest.json`,
      driver_spec: { kind: "http", method: "GET", response_format: "json", mutates: false },
    });
    expect(b1.status).toBe(200);

    // Baseline poll, then change the feed so a world_changed row is emitted.
    await runWatch({ write: true });
    stories = [
      { short_id: "bbb222", title: "Readable Story Two", score: 22, comment_count: 4, tags: ["a11y"], submitted_by: "u2", body: "y".repeat(800) },
      { short_id: "ccc333", title: "Readable Story Three", score: 33, comment_count: 5, tags: ["culture"], submitted_by: "u3", body: "z".repeat(800) },
    ];
    const w = await runWatch({ write: true });
    expect(w.body.novelty).toBe(1);

    const wc = walRows.filter((r) => r.shape === "world_changed" && r.bound_shape === "hz_stories_feed").at(-1)!;
    // The observed payload must carry only the readable scalar projection, not raw truncated JSON blobs.
    expect(wc.observed).toEqual([
      { short_id: "bbb222", title: "Readable Story Two", score: 22, comment_count: 4 },
      { short_id: "ccc333", title: "Readable Story Three", score: 33, comment_count: 5 },
    ]);
    const observedJson = JSON.stringify(wc.observed);
    expect(observedJson).not.toContain("submitted_by");
    expect(observedJson).not.toContain("tags");
    expect(observedJson).not.toContain("xxxx");
    expect(observedJson).not.toContain("yyyy");
    // The what text carries the readable titles so downstream episodes can resolve them without fanout.
    expect(String(wc.what)).toContain("Readable Story Two");
    expect(String(wc.what)).toContain("bbb222");
  });
});
