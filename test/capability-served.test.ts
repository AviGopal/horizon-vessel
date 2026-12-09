import { describe, expect, test } from "bun:test";
import { verifyServedCapabilities } from "../src/capabilities";

describe("verifyServedCapabilities", () => {
  test("[MUST-FAIL] emits nothing while unserved persists, and emits { role: detector, served } once live executeDriver succeeds", async () => {
    const written: Array<{ row: Record<string, unknown>; role: string }> = [];
    const resolveFake = async (ptr: Record<string, unknown>) => {
      if (ptr.head === true) return { ok: true, status: 200, body: { at_seq: 100 } };
      if (ptr.shape === "failure") return { ok: true, status: 200, body: [{ id: "f-1", seq: 80, shape: "failure", role: "walk", unserved: "cap_x", call_id: "c-1" }] };
      if (ptr.shape === "hop") return { ok: true, status: 200, body: [{ id: "h-1", seq: 79, shape: "hop", phase: "started", pointer_type: "target_probe", call_id: "c-1", args: { target: "/usr/local/share/horizon/bin/demo", driver_spec: { kind: "cli", send_template: "hi\n" } } }] };
      if (ptr.shape === "capabilityObservation") return { ok: true, status: 200, body: [] };
      return { ok: true, status: 200, body: [] };
    };
    const writeFake = async (row: Record<string, unknown>, role: "walk" | "detector" = "walk") => { written.push({ row, role }); return true; };

    const r1 = await verifyServedCapabilities(async () => ({ status: 200, body: { error: "still unserved", unserved: "cap_x" } }), resolveFake, writeFake);
    expect(r1.checked).toBe(1);
    expect(r1.emitted).toEqual([]);
    expect(written.length).toBe(0);

    const r2 = await verifyServedCapabilities(async () => ({ status: 200, body: { shape: "probeObservation", ok: true } }), resolveFake, writeFake);
    expect(r2.checked).toBe(1);
    expect(r2.emitted).toEqual(["cap_x"]);
    expect(written.length).toBe(1);
    expect(written[0]?.role).toBe("detector");
    expect(written[0]?.row.served).toBe("cap_x");
  });
});
