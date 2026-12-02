import { describe, expect, test } from "bun:test";
import { checkCliTarget, checkHttpOrTcpTarget } from "../src/ssrf";
import { FramingError, parseResponse } from "../src/probe";
import { boundShapes, executeBoundShape, observedTargets } from "../src/bind";
import { parseProcNetTcp } from "../src/watch";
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
  expect(reg.shape_inputs.shape_bind.properties.description).toBeUndefined();
});
