import { describe, expect, test, afterEach } from "bun:test";
import { inspectTarget } from "../src/inspect";

describe("horizon-vessel http target_inspect timeout budget", () => {
  const origFetch = globalThis.fetch;
  const origTimeout = AbortSignal.timeout;

  afterEach(() => {
    globalThis.fetch = origFetch;
    AbortSignal.timeout = origTimeout;
  });

  test("[MUST-FAIL] unresponsive http target_inspect retries once, budgets both fetch timeouts strictly below the 15000ms resolve_timeout_ms, and returns 422", async () => {
    const timeouts: number[] = [];
    (AbortSignal as any).timeout = (ms: number) => {
      timeouts.push(ms);
      return origTimeout.call(AbortSignal, 1);
    };
    const timeoutErr = new Error("The operation timed out.");
    timeoutErr.name = "TimeoutError";
    globalThis.fetch = (async () => {
      throw timeoutErr;
    }) as any;

    const res = await inspectTarget({ target: "https://example.com", kind: "http" });
    expect(res.status).toBe(422);
    expect(timeouts.length).toBe(2);
    expect(timeouts.reduce((a, b) => a + b, 0)).toBeLessThan(15000);
  });
});
