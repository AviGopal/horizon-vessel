import { describe, expect, test } from "bun:test";
import { graduatedResolvers, loadGraduatedResolvers } from "../src/graduated/index";

describe("graduated resolver hz_dev_to_articles_fanout_inspect", () => {
  test("[MUST-FAIL] loadGraduatedResolvers discovers hz_dev_to_articles_fanout_inspect and executes deterministic fanout inspect", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_dev_to_articles_fanout_inspect");
    expect(grad).toBeDefined();
    expect(grad?.shape_name).toBe("hz_dev_to_articles_fanout_inspect");
    expect(grad?.answer_shape).toBe("conceptStored");

    const calledPointers: any[] = [];
    const res = await grad!.run(
      {
        paths: [
          "codenewbie/what-happens-when-1000-people-show-up-1a5m",
          "devteam/top-7-featured-dev-posts-of-the-week",
        ],
      },
      {
        resolve: async (p) => {
          calledPointers.push(p);
          if ((p as any).type === "target_inspect") {
            const target = (p as any).target as string;
            const title = target.endsWith(
              "codenewbie/what-happens-when-1000-people-show-up-1a5m",
            )
              ? "What Happens When 1,000 People Show Up?"
              : "Top 7 Featured DEV Posts of the Week";
            return {
              ok: true,
              status: 200,
              body: {
                shape: "targetDescriptor",
                body: `<meta property="og:title" content="${title}">`,
              },
            };
          }
          return { ok: true, status: 201, body: { id: "concept_test" } };
        },
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );

    expect(calledPointers).toHaveLength(4);
    expect(calledPointers[0]).toEqual({
      type: "target_inspect",
      target: "https://dev.to/codenewbie/what-happens-when-1000-people-show-up-1a5m",
    });
    expect(calledPointers[1]).toMatchObject({
      type: "concept_write",
      summary:
        "dev.to article codenewbie/what-happens-when-1000-people-show-up-1a5m resolved to title for readable landing digest",
      shape: "external_target_schema",
      source_type: "memo",
    });
    expect(calledPointers[1].content).toContain(
      "What Happens When 1,000 People Show Up?",
    );
    expect(calledPointers[2]).toEqual({
      type: "target_inspect",
      target: "https://dev.to/devteam/top-7-featured-dev-posts-of-the-week",
    });
    expect(calledPointers[3]).toMatchObject({ type: "concept_write" });
    expect(calledPointers[3].content).toContain(
      "Top 7 Featured DEV Posts of the Week",
    );
    expect(res.ok).toBe(true);
    expect((res as any).status).toBe(200);
    expect((res as any).fanout).toBe(2);
    expect((res as any).results).toHaveLength(2);
  });

  test("[MUST-FAIL] returns 422 without concept_write when no title can be resolved", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_dev_to_articles_fanout_inspect");
    expect(grad).toBeDefined();

    const calledPointers: any[] = [];
    const res = await grad!.run(
      { paths: ["googleai/untitled-article-475d"] },
      {
        resolve: async (p) => {
          calledPointers.push(p);
          if ((p as any).type === "target_inspect") {
            return {
              ok: true,
              status: 200,
              body: { shape: "targetDescriptor", body: "<html></html>" },
            };
          }
          return { ok: true, status: 201, body: {} };
        },
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );

    expect(calledPointers).toHaveLength(1);
    expect(calledPointers[0].type).toBe("target_inspect");
    expect(res.ok).toBe(false);
    expect((res as any).status).toBe(422);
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
