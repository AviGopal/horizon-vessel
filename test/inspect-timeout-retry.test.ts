import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { inspectTarget } from "../src/inspect";

describe("horizon-vessel http target_inspect timeout retry", () => {
  const origFetch = globalThis.fetch;
  let calls: number;

  beforeEach(() => {
    calls = 0;
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  test("[MUST-FAIL] http target_inspect retries once with doubled timeout when first fetch throws TimeoutError, then returns 200", async () => {
    const timeoutErr = new Error("The operation timed out.");
    timeoutErr.name = "TimeoutError";
    globalThis.fetch = (async (_input: any, init?: any) => {
      calls += 1;
      if (calls === 1) {
        expect(init.signal).toBeDefined();
        throw timeoutErr;
      }
      return new Response("{\"ok\":true}", { status: 200, headers: { "content-type": "application/json" } });
    }) as any;

    const res = await inspectTarget({ target: "https://example.com", kind: "http" });
    expect(res.status).toBe(200);
    expect(calls).toBe(2);
    expect((res.body as any).target).toBe("https://example.com");
  });
});
