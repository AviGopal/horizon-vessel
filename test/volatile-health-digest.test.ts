import { expect, test } from "bun:test";
import { canonicalDigest } from "../src/watch";

test("[MUST-FAIL] canonicalDigest ignores volatile heartbeat and auth telemetry counters on health endpoints", () => {
  const d1 = {
    status: "ok",
    service: "identity-vessel",
    version: "0.2.0",
    timestamp: "2026-12-23T01:19:34.806Z",
    checks: {
      discovery: { status: "healthy", registered: true, lastHeartbeat: "2026-12-23T01:19:16.232Z" },
      auth: { success: 88443, invalid: 25, revoked: 0, expired: 0, unknown: 0, since: "2026-12-12T12:27:05.403Z" },
    },
  };
  const d2 = {
    status: "ok",
    service: "identity-vessel",
    version: "0.2.0",
    timestamp: "2026-12-23T01:33:05.039Z",
    checks: {
      discovery: { status: "healthy", registered: true, lastHeartbeat: "2026-12-23T01:32:16.338Z" },
      auth: { success: 88528, invalid: 25, revoked: 0, expired: 0, unknown: 0, since: "2026-12-12T12:27:05.403Z" },
    },
  };
  expect(canonicalDigest(d1)).toBe(canonicalDigest(d2));
});
