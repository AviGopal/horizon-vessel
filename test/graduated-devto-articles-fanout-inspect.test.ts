import { describe, expect, test } from "bun:test";
import { graduatedResolvers, loadGraduatedResolvers } from "../src/graduated/index";

describe("graduated resolver hz_dev_to_articles_fanout_inspect", () => {
  test("[MUST-FAIL] loadGraduatedResolvers discovers hz_dev_to_articles_fanout_inspect and executes deterministic fanout inspect", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_dev_to_articles_fanout_inspect");
    expect(grad).toBeDefined();
    expect(grad?.shape_name).toBe("hz_dev_to_articles_fanout_inspect");
    expect(grad?.answer_shape).toBe("targetDescriptor");

    const calledPointers: any[] = [];
    const res = await grad!.run(
      { paths: ["codenewbie/what-happens-when-1000-people-show-up-1a5m", "devteam/top-7-featured-dev-posts-of-the-week"] },
      {
        resolve: async (p) => {
          calledPointers.push(p);
          return { ok: true, status: 200, body: { path: (p as any).target } };
        },
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );

    expect(calledPointers).toHaveLength(2);
    expect(calledPointers[0]).toEqual({
      type: "target_inspect",
      target: "https://dev.to/codenewbie/what-happens-when-1000-people-show-up-1a5m",
    });
    expect(calledPointers[1]).toEqual({
      type: "target_inspect",
      target: "https://dev.to/devteam/top-7-featured-dev-posts-of-the-week",
    });
    expect(res.ok).toBe(true);
    expect(((res as any).body as any).results).toHaveLength(2);
  });

  test("[MUST-FAIL] stores resolved title with concept_write when title is present in HTML", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_dev_to_articles_fanout_inspect");
    expect(grad).toBeDefined();

    const calledPointers: any[] = [];
    const res = await grad!.run(
      { paths: ["codenewbie/what-happens-when-1000-people-show-up-1a5m"] },
      {
        resolve: async (p) => {
          calledPointers.push(p);
          if ((p as any).type === "target_inspect") {
            return {
              ok: true,
              status: 200,
              body: { shape: "targetDescriptor", body: '<meta property="og:title" content="What Happens When 1,000 People Show Up?">' },
            };
          }
          return { ok: true, status: 201, body: { id: "concept_test" } };
        },
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );

    expect(calledPointers).toHaveLength(2);
    expect(calledPointers[0].type).toBe("target_inspect");
    expect(calledPointers[1].type).toBe("concept_write");
    expect(res.ok).toBe(true);
    expect(((res as any).body as any).results[0].title).toBe("What Happens When 1,000 People Show Up?");
    expect(((res as any).body as any).results[0].stored_concept).toBe(true);
  });

  test("[MUST-FAIL] rejects a non-array or empty paths with 400", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_dev_to_articles_fanout_inspect");
    expect(grad).toBeDefined();

    const res = await grad!.run(
      { paths: [] },
      {
        resolve: async () => ({ ok: true, status: 200, body: {} }),
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );

    expect(res.ok).toBe(false);
    expect(res.status).toBe(400);
  });
});
