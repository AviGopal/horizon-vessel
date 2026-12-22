import { afterAll, beforeAll, describe, expect, test } from "bun:test";

describe("horizon-vessel shape_bind consumes support", () => {
  let discServer: ReturnType<typeof Bun.serve>;
  let targetServer: ReturnType<typeof Bun.serve>;
  let origFetch: typeof globalThis.fetch;
  let walRows: Array<Record<string, unknown>> = [];
  let seq = 1;

  beforeAll(() => {
    targetServer = Bun.serve({
      port: 18950,
      fetch: () => Response.json({ ok: true, result: 42 }),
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
    targetServer?.stop(true);
  });

  test("[MUST-FAIL] shape_bind accepts optional consumes entries, persists and replays them on boundShape records, and advertises shape_consumes in discovery registration", async () => {
    const { bindShape, boundShapes, buildRegistrationPayload, replayBoundShapes } = await import("../src/bind");

    boundShapes.clear();
    walRows = [];

    const target = `http://127.0.0.1:${targetServer.port}`;
    const consumesPayload = [
      {
        shape: "item_frontier",
        binds: { item_id: "target_id" },
      },
    ];

    // 1. Validation: invalid consumes entries are rejected
    const badRes1 = await bindShape({
      shape_name: "unit_consumes_bad",
      answer_shape: "unitConsumesResult",
      target,
      driver_spec: { kind: "http", method: "GET", path: "/", response_format: "json", mutates: false },
      consumes: "not-an-array",
    });
    expect(badRes1.status).toBe(422);

    const badRes2 = await bindShape({
      shape_name: "unit_consumes_bad",
      answer_shape: "unitConsumesResult",
      target,
      driver_spec: { kind: "http", method: "GET", path: "/", response_format: "json", mutates: false },
      consumes: [{ shape: "", binds: { a: "b" } }],
    });
    expect(badRes2.status).toBe(422);

    const badRes3 = await bindShape({
      shape_name: "unit_consumes_bad",
      answer_shape: "unitConsumesResult",
      target,
      driver_spec: { kind: "http", method: "GET", path: "/", response_format: "json", mutates: false },
      consumes: [{ shape: "valid_shape", binds: {} }],
    });
    expect(badRes3.status).toBe(422);

    // 2. Successful shape_bind with consumes
    const res = await bindShape({
      shape_name: "unit_consumes_test",
      answer_shape: "unitConsumesResult",
      target,
      driver_spec: { kind: "http", method: "GET", path: "/", response_format: "json", mutates: false },
      consumes: consumesPayload,
    });
    expect(res.status).toBe(200);

    // Verify in-memory boundShape record has consumes
    const entry = boundShapes.get("unit_consumes_test");
    expect(entry?.consumes).toEqual(consumesPayload);

    // Verify WAL persistence includes consumes
    const walEntry = walRows.find((r) => r.shape === "boundShape" && r.shape_name === "unit_consumes_test");
    expect(walEntry?.consumes).toEqual(consumesPayload);

    // Verify discovery registration payload includes shape_consumes
    const regPayload = buildRegistrationPayload() as { shape_consumes?: Record<string, unknown> };
    expect(regPayload.shape_consumes).toBeDefined();
    expect(regPayload.shape_consumes?.[ "unit_consumes_test"]).toEqual(consumesPayload);

    // 3. Clear in-memory and replay from WAL
    boundShapes.clear();
    expect(boundShapes.has("unit_consumes_test")).toBe(false);
    await replayBoundShapes();

    const replayed = boundShapes.get("unit_consumes_test");
    expect(replayed?.consumes).toEqual(consumesPayload);

    const replayedReg = buildRegistrationPayload() as { shape_consumes?: Record<string, unknown> };
    expect(replayedReg.shape_consumes?.[ "unit_consumes_test"]).toEqual(consumesPayload);
  });
});
