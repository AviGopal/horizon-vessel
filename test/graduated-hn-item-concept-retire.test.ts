import { describe, expect, test } from "bun:test";
import { graduatedResolvers, loadGraduatedResolvers } from "../src/graduated/index";

describe("graduated resolver hz_hn_topstories_item_concept_retire", () => {
  test("[MUST-FAIL] loadGraduatedResolvers discovers hz_hn_topstories_item_concept_retire and runs the target_inspect + concept_retire_write chain", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_hn_topstories_item_concept_retire");
    expect(grad).toBeDefined();
    expect(grad?.shape_name).toBe("hz_hn_topstories_item_concept_retire");
    expect(grad?.answer_shape).toBe("conceptRetired");
    expect(grad?.mutates).toBe(true);

    let inspectPointer: any = null;
    let retirePointer: any = null;
    const res = await grad!.run(
      { item_id: 50924202, concept_id: "concept_ZRoc-8bXNELj" },
      {
        resolve: async (p) => {
          if (p.type === "target_inspect") {
            inspectPointer = p;
            return {
              ok: true,
              status: 200,
              body: {
                id: 50924202,
                title: "The End of Anna's Archive",
                by: "jarboot",
                score: 521,
              },
            };
          }
          retirePointer = p;
          return { ok: true, status: 200, body: { concept_id: "concept_ZRoc-8bXNELj", retired: true } };
        },
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );

    expect(inspectPointer).toEqual({
      type: "target_inspect",
      target: "https://hacker-news.firebaseio.com/v0/item/50924202.json",
    });
    expect(retirePointer?.type).toBe("concept_retire_write");
    expect(retirePointer?.concept_id).toBe("concept_ZRoc-8bXNELj");
    expect(String(retirePointer?.reason ?? "")).toContain("The End of Anna's Archive");
    expect(res).toEqual({ ok: true, status: 200, body: { concept_id: "concept_ZRoc-8bXNELj", retired: true } });
  });

  test("[MUST-FAIL] rejects a non-positive or non-integer item_id with 400", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_hn_topstories_item_concept_retire");
    expect(grad).toBeDefined();
    const bad = await grad!.run(
      { item_id: 0, concept_id: "concept_ZRoc-8bXNELj" },
      {
        resolve: async () => ({ ok: true, status: 200, body: {} }),
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );
    expect(bad.ok).toBe(false);
    expect(bad.status).toBe(400);
  });

  test("[MUST-FAIL] returns 422 when the item body carries no title", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_hn_topstories_item_concept_retire");
    expect(grad).toBeDefined();
    const noTitle = await grad!.run(
      { item_id: 50924202, concept_id: "concept_ZRoc-8bXNELj" },
      {
        resolve: async (p) =>
          p.type === "target_inspect"
            ? { ok: true, status: 200, body: { id: 50924202, by: "nobody" } }
            : { ok: true, status: 200, body: {} },
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );
    expect(noTitle.ok).toBe(false);
    expect(noTitle.status).toBe(422);
  });

  test("[MUST-FAIL] unwraps targetDescriptor envelope from target_inspect and retires the concept", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_hn_topstories_item_concept_retire");
    expect(grad).toBeDefined();
    let retirePointer: any = null;
    const res = await grad!.run(
      { item_id: 50922999, concept_id: "concept_SqgNxnPYrjkV" },
      {
        resolve: async (p) => {
          if (p.type === "target_inspect") {
            return {
              ok: true,
              status: 200,
              body: {
                shape: "targetDescriptor",
                target: "https://hacker-news.firebaseio.com/v0/item/50922999.json",
                body: JSON.stringify({
                  id: 50922999,
                  title: "Ladybird 2026.51.0 (alpha) released with browser extension support",
                  by: "cierich",
                  score: 340,
                }),
              },
            };
          }
          retirePointer = p;
          return { ok: true, status: 200, body: { concept_id: "concept_SqgNxnPYrjkV", retired: true } };
        },
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );
    expect(res).toEqual({ ok: true, status: 200, body: { concept_id: "concept_SqgNxnPYrjkV", retired: true } });
    expect(retirePointer?.type).toBe("concept_retire_write");
    expect(retirePointer?.concept_id).toBe("concept_SqgNxnPYrjkV");
    expect(String(retirePointer?.reason ?? "")).toContain("Ladybird 2026.51.0 (alpha) released with browser extension support");
  });
});
