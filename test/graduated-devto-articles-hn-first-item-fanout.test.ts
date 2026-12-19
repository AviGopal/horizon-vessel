import { describe, expect, test } from "bun:test";
import { graduatedResolvers, loadGraduatedResolvers } from "../src/graduated/index";

describe("graduated resolver hz_dev_to_articles_hn_first_item_fanout", () => {
  test("[MUST-FAIL] loadGraduatedResolvers discovers hz_dev_to_articles_hn_first_item_fanout and runs the HN topstories refresh + first-item inspect + dev.to concept fanout chain", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_dev_to_articles_hn_first_item_fanout");
    expect(grad).toBeDefined();
    expect(grad?.shape_name).toBe("hz_dev_to_articles_hn_first_item_fanout");
    expect(grad?.answer_shape).toBe("conceptStored");

    const resolvedPointers: any[] = [];
    const executedBound: Array<{ shape: string; args: unknown }> = [];
    const res = await grad!.run(
      { paths: ["user/slug-a", "user/slug-b"] },
      {
        resolve: async (p) => {
          resolvedPointers.push(p);
          if ((p as any).type === "target_inspect") {
            return { ok: true, status: 200, body: { id: 50957123, title: "HN title" } };
          }
          return { ok: true, status: 200, body: {} };
        },
        executeBound: async (shape, args) => {
          executedBound.push({ shape, args });
          if (shape === "hz_https_hacker_news_firebaseio") {
            return { status: 200, body: { data: [50957123, 50957000] } };
          }
          if (shape === "hz_dev_to_articles_concept_fanout") {
            return {
              status: 200,
              body: {
                ok: true,
                status: 200,
                fanout: 2,
                results: [
                  { path: "user/slug-a", ok: true, status: 200 },
                  { path: "user/slug-b", ok: true, status: 200 },
                ],
              },
            };
          }
          return { status: 200, body: {} };
        },
      },
    );

    expect(executedBound.map((e) => e.shape)).toEqual([
      "hz_https_hacker_news_firebaseio",
      "hz_dev_to_articles_concept_fanout",
    ]);
    expect(executedBound[1].args).toEqual({ paths: ["user/slug-a", "user/slug-b"] });
    const inspects = resolvedPointers.filter((p) => p.type === "target_inspect");
    expect(inspects).toHaveLength(1);
    expect(String(inspects[0].target)).toContain("50957123.json");
    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    expect((res as any).hn).toBeDefined();
    expect((res as any).fanout.ok).toBe(true);
  });

  test("[MUST-FAIL] keeps the conceptStored contract when the best-effort HN half throws", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_dev_to_articles_hn_first_item_fanout");
    expect(grad).toBeDefined();

    const res = await grad!.run(
      { paths: ["user/slug-a"] },
      {
        resolve: async () => ({ ok: true, status: 200, body: {} }),
        executeBound: async (shape) => {
          if (shape === "hz_https_hacker_news_firebaseio") throw new Error("HN unavailable");
          return {
            status: 200,
            body: { ok: true, status: 200, fanout: 1, results: [{ path: "user/slug-a", ok: true, status: 200 }] },
          };
        },
      },
    );

    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    expect((res as any).fanout.ok).toBe(true);
  });

  test("[MUST-FAIL] rejects a non-array, empty, or malformed paths with 400", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_dev_to_articles_hn_first_item_fanout");
    expect(grad).toBeDefined();
    const ctx = {
      resolve: async () => ({ ok: true, status: 200, body: {} }),
      executeBound: async () => ({ status: 200, body: {} }),
    };
    for (const paths of ["not-an-array", [], ["not a path"]]) {
      const res = await grad!.run({ paths }, ctx as any);
      expect(res.ok).toBe(false);
      expect((res as any).status).toBe(400);
    }
  });
});
