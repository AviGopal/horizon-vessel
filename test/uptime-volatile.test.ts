import { expect, test } from "bun:test";
import { computeWorldDelta } from "../src/watch";

test("[MUST-FAIL] computeWorldDelta ignores volatile uptime changes in external health payloads", () => {
  const prev = {
    status: "ok",
    vessel: "discovery",
    version: "0.1.0",
    registeredVessels: 27,
    uptime: 359500,
    peer_rows: 18,
    peer_rows_reachable: 18,
    peer_rows_healthy_reachable: 18,
  };
  const curr = {
    ...prev,
    uptime: 359506,
  };

  const delta = computeWorldDelta(prev, curr);
  expect(delta.changed_keys).toEqual([]);
  expect(delta.added).toEqual([]);
});
