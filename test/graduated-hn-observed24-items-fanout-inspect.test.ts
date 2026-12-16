import { describe, expect, test } from "bun:test";
import { graduatedResolvers, loadGraduatedResolvers } from "../src/graduated/index";

describe("graduated resolver hz_hn_observed24_items_fanout_inspect", () => {
  test("[MUST-FAIL] loadGraduatedResolvers discovers hz_hn_observed24_items_fanout_inspect and executes deterministic fanout inspect", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_hn_observed24_items_fanout_inspect");
    expect(grad).toBeDefined();
    expect(grad?.shape_name).toBe("hz_hn_observed24_items_fanout_inspect");
    expect(grad?.answer_shape).toBe("targetDescriptor");

    const calledPointers: any[] = [];
    const res = await grad!.run(
      { observed: [0, 1, 50907779, 3, 50907780] },
      {
        resolve: async (p) => {
          calledPointers.push(p);
          return { ok: true, status: 200, body: { id: (p as any).target } };
        },
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );

    expect(calledPointers).toEqual([
      {
        type: "target_inspect",
        target: "https://hacker-news.firebaseio.com/v0/item/50907779.json",
      },
      {
        type: "target_inspect",
        target: "https://hacker-news.firebaseio.com/v0/item/50907780.json",
      },
    ]);
    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    expect(res.fanout).toBe(2);
  });
});
