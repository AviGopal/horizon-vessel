import { describe, expect, test } from "bun:test";
import { graduatedResolvers, loadGraduatedResolvers } from "../src/graduated/index";

describe("graduated resolver hz_hn_topstories_item_concept", () => {
  test("[MUST-FAIL] loadGraduatedResolvers discovers hz_hn_topstories_item_concept and runs the target_inspect + concept_write chain", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_hn_topstories_item_concept");
    expect(grad).toBeDefined();
    expect(grad?.shape_name).toBe("hz_hn_topstories_item_concept");
    expect(grad?.answer_shape).toBe("conceptStored");
    expect(grad?.mutates).toBe(true);

    let inspectPointer: any = null;
    let conceptPointer: any = null;
    const res = await grad!.run(
      { item_id: 50917360 },
      {
        resolve: async (p) => {
          if (p.type === "target_inspect") {
            inspectPointer = p;
            return {
              ok: true,
              status: 200,
              body: {
                id: 50917360,
                title: "Volumetric clouds in WebGL 2, rendered in real time in the browser",
                by: "Ericuka",
                score: 106,
                url: "https://cloud-lab-lovis.vercel.app",
              },
            };
          }
          conceptPointer = p;
          return { ok: true, status: 200, body: { concept_id: "concept_test" } };
        },
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );

    expect(inspectPointer).toEqual({
      type: "target_inspect",
      target: "https://hacker-news.firebaseio.com/v0/item/50917360.json",
    });
    expect(conceptPointer?.type).toBe("concept_write");
    expect(conceptPointer?.summary).toBe("HN topstories item 50917360 resolved to title for readable landing digest");
    expect(conceptPointer?.shape).toBe("external_target_schema");
    expect(String(conceptPointer?.content ?? "")).toContain("Volumetric clouds in WebGL 2, rendered in real time in the browser");
    expect(res).toEqual({ ok: true, status: 200, body: { concept_id: "concept_test" } });
  });

  test("[MUST-FAIL] rejects a non-positive or non-integer item_id with 400", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_hn_topstories_item_concept");
    expect(grad).toBeDefined();
    const bad = await grad!.run(
      { item_id: 0 },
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
    const grad = graduatedResolvers.get("hz_hn_topstories_item_concept");
    expect(grad).toBeDefined();
    const noTitle = await grad!.run(
      { item_id: 50917360 },
      {
        resolve: async (p) =>
          p.type === "target_inspect"
            ? { ok: true, status: 200, body: { id: 50917360, by: "nobody" } }
            : { ok: true, status: 200, body: {} },
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );
    expect(noTitle.ok).toBe(false);
    expect(noTitle.status).toBe(422);
  });

  test("[MUST-FAIL] unwraps targetDescriptor envelope from target_inspect and stores concept", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_hn_topstories_item_concept");
    expect(grad).toBeDefined();
    let conceptPointer: any = null;
    const res = await grad!.run(
      { item_id: 50917761 },
      {
        resolve: async (p) => {
          if (p.type === "target_inspect") {
            return {
              ok: true,
              status: 200,
              body: {
                shape: "targetDescriptor",
                target: "https://hacker-news.firebaseio.com/v0/item/50917761.json",
                body: JSON.stringify({
                  id: 50917761,
                  title: "10 years after stop training radiologists, AI fails 81-93% of full CT reports",
                  by: "mbekhit",
                  score: 521,
                }),
              },
            };
          }
          conceptPointer = p;
          return { ok: true, status: 200, body: { concept_id: "concept_50917761" } };
        },
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );
    expect(res).toEqual({ ok: true, status: 200, body: { concept_id: "concept_50917761" } });
    expect(conceptPointer?.type).toBe("concept_write");
    expect(String(conceptPointer?.content ?? "")).toContain("10 years after stop training radiologists");
  });
});
