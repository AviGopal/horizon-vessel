import { describe, expect, test } from "bun:test";
import { graduatedResolvers, loadGraduatedResolvers } from "../src/graduated/index";

describe("graduated resolver hz_lobste_rs_stories_fanout_inspect", () => {
  test("[MUST-FAIL] loadGraduatedResolvers discovers hz_lobste_rs_stories_fanout_inspect and executes deterministic fanout inspect", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_lobste_rs_stories_fanout_inspect");
    expect(grad).toBeDefined();
    expect(grad?.shape_name).toBe("hz_lobste_rs_stories_fanout_inspect");
    expect(grad?.answer_shape).toBe("targetDescriptor");

    const calledPointers: any[] = [];
    const res = await grad!.run(
      { short_ids: ["bxzaiy", "bxzahz"] },
      {
        resolve: async (p) => {
          calledPointers.push(p);
          return { ok: true, status: 200, body: { short_id: (p as any).target } };
        },
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );

    expect(calledPointers).toHaveLength(2);
    expect(calledPointers[0]).toEqual({
      type: "target_inspect",
      target: "https://lobste.rs/s/bxzaiy.json",
    });
    expect(calledPointers[1]).toEqual({
      type: "target_inspect",
      target: "https://lobste.rs/s/bxzahz.json",
    });
    expect(res.ok).toBe(true);
    expect((res as any).fanout).toBe(2);
  });

  test("[MUST-FAIL] rejects a non-array or empty short_ids with 400", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_lobste_rs_stories_fanout_inspect");
    expect(grad).toBeDefined();

    const res = await grad!.run(
      { short_ids: [] },
      {
        resolve: async () => ({ ok: true, status: 200, body: {} }),
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );

    expect(res.ok).toBe(false);
    expect(res.status).toBe(400);
  });
});
