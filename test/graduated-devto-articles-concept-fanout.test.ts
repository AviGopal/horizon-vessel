import { describe, expect, test } from "bun:test";
import { graduatedResolvers, loadGraduatedResolvers } from "../src/graduated/index";

describe("graduated resolver hz_dev_to_articles_concept_fanout", () => {
  test("[MUST-FAIL] loadGraduatedResolvers discovers hz_dev_to_articles_concept_fanout and runs the best-effort HN topstories refresh plus the dev.to target_inspect + resolved-title concept_write chain", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_dev_to_articles_concept_fanout");
    expect(grad).toBeDefined();
    expect(grad?.shape_name).toBe("hz_dev_to_articles_concept_fanout");
    expect(grad?.answer_shape).toBe("conceptStored");

    const calledPointers: any[] = [];
    const boundCalls: any[] = [];
    const res = await grad!.run(
      { paths: ["aviddeveloper/shaping-tomorrow"] },
      {
        resolve: async (p) => {
          calledPointers.push(p);
          if ((p as any).type === "target_inspect") {
            return { ok: true, status: 200, body: "<html><head><title>Shaping Tomorrow</title></head></html>" };
          }
          return { ok: true, status: 200, body: { id: "concept-1" } };
        },
        executeBound: async (shape: string, args: Record<string, unknown>) => {
          boundCalls.push({ shape, args });
          if (shape === "hz_https_hacker_news_firebaseio") {
            return { status: 200, body: { data: [50888574, 50889013] } };
          }
          return { status: 200, body: {} };
        },
      },
    );

    expect(boundCalls).toEqual([
      { shape: "hz_https_hacker_news_firebaseio", args: {} },
      { shape: "hz_hn_topstories_items_concept_fanout", args: { item_ids: [50888574, 50889013] } },
    ]);
    expect(calledPointers).toEqual([
      { type: "target_inspect", target: "https://dev.to/aviddeveloper/shaping-tomorrow" },
      {
        type: "concept_write",
        content: "dev.to article aviddeveloper/shaping-tomorrow: Shaping Tomorrow",
        summary: "dev.to article aviddeveloper/shaping-tomorrow: Shaping Tomorrow",
        shape: "external_target_schema",
        source_type: "memo",
      },
    ]);
    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    expect((res as any).fanout).toBe(1);
    expect((res as any).results[0].title).toBe("Shaping Tomorrow");
    expect((res as any).results[0].stored).toBe(true);
  });

  test("[MUST-FAIL] rejects a non-array, empty, or malformed paths with 400", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_dev_to_articles_concept_fanout");
    const ctx = {
      resolve: async () => ({ ok: true, status: 200, body: {} }),
      executeBound: async () => ({ status: 200, body: {} }),
    };
    for (const paths of ["not-an-array", [], ["no-slash-here"]]) {
      const res = await grad!.run({ paths }, ctx as any);
      expect(res.ok).toBe(false);
      expect((res as any).status).toBe(400);
    }
  });
});
