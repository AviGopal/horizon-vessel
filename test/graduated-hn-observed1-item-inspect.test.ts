import { describe, expect, test } from "bun:test";
import { graduatedResolvers, loadGraduatedResolvers } from "../src/graduated/index";

describe("graduated resolver hz_hn_observed1_item_inspect", () => {
  test("[MUST-FAIL] loadGraduatedResolvers discovers hz_hn_observed1_item_inspect and executes deterministic inspect", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_hn_observed1_item_inspect");
    expect(grad).toBeDefined();
    expect(grad?.shape_name).toBe("hz_hn_observed1_item_inspect");
    expect(grad?.answer_shape).toBe("targetDescriptor");

    let calledPointer: any = null;
    const res = await grad!.run(
      { item_id: 50915803 },
      {
        resolve: async (p) => {
          calledPointer = p;
          return { ok: true, status: 200, body: { id: 50915803, title: "For the First Time, Physicists Have Observed Light Reflecting Backward in Time" } };
        },
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );

    expect(calledPointer).toEqual({
      type: "target_inspect",
      target: "https://hacker-news.firebaseio.com/v0/item/50915803.json",
    });
    expect(res).toEqual({
      ok: true,
      status: 200,
      body: { id: 50915803, title: "For the First Time, Physicists Have Observed Light Reflecting Backward in Time" },
    });
  });
});
