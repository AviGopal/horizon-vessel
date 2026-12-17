import { describe, expect, test } from "bun:test";
import { graduatedResolvers, loadGraduatedResolvers } from "../src/graduated/index";

describe("graduated resolver hz_lobste_rs_observed01_stories_fanout_inspect", () => {
  test("[MUST-FAIL] loadGraduatedResolvers discovers hz_lobste_rs_observed01_stories_fanout_inspect and executes the deterministic observed entries 0 and 1 fanout", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_lobste_rs_observed01_stories_fanout_inspect");
    expect(grad).toBeDefined();
    expect(grad?.shape_name).toBe("hz_lobste_rs_observed01_stories_fanout_inspect");
    expect(grad?.answer_shape).toBe("targetDescriptor");

    const calledPointers: any[] = [];
    const res = await grad!.run(
      { observed: ["kq3vpm", "cz1wqp", "irrelevant"] },
      {
        resolve: async (p) => {
          calledPointers.push(p);
          return { ok: true, status: 200, body: { short_id: "stub" } };
        },
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );

    expect(calledPointers).toEqual([
      { type: "target_inspect", target: "https://lobste.rs/s/kq3vpm.json" },
      { type: "target_inspect", target: "https://lobste.rs/s/cz1wqp.json" },
    ]);
    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    expect(res.fanout).toBe(2);
    expect((res.results as any[]).map((r: any) => r.short_id)).toEqual(["kq3vpm", "cz1wqp"]);
  });
  test("[MUST-FAIL] extracts short_id from full story objects at observed entries 0 and 1", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_lobste_rs_observed01_stories_fanout_inspect");
    const calledPointers: any[] = [];
    const res = await grad!.run(
      { observed: [{ short_id: "kq3vpm", title: "Story A" }, { short_id: "cz1wqp", title: "Story B" }] },
      {
        resolve: async (p) => {
          calledPointers.push(p);
          return { ok: true, status: 200, body: { short_id: "stub" } };
        },
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );

    expect(calledPointers).toEqual([
      { type: "target_inspect", target: "https://lobste.rs/s/kq3vpm.json" },
      { type: "target_inspect", target: "https://lobste.rs/s/cz1wqp.json" },
    ]);
    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    expect(res.fanout).toBe(2);
    expect((res.results as any[]).map((r: any) => r.short_id)).toEqual(["kq3vpm", "cz1wqp"]);
  });
});
