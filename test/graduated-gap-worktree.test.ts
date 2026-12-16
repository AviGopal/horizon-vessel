import { describe, expect, test } from "bun:test";
import { graduatedResolvers, loadGraduatedResolvers } from "../src/graduated/index";

describe("graduated resolver hz_gap_worktree", () => {
  test("[MUST-FAIL] loadGraduatedResolvers discovers hz_gap_worktree and executes deterministic worktree clone", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_gap_worktree");
    expect(grad).toBeDefined();
    expect(grad?.shape_name).toBe("hz_gap_worktree");
    expect(grad?.answer_shape).toBe("gitWorktree");

    let calledPointer: any = null;
    const res = await grad!.run(
      { repo: "horizon-vessel" },
      {
        resolve: async (p) => {
          calledPointer = p;
          return {
            ok: true,
            status: 200,
            body: {
              shape: "gitWorktree",
              cwd: "/workspace/git/walk-trees/horizon-vessel-test-clone",
              repo: "horizon-vessel",
              branch: "dev",
            },
          };
        },
        executeBound: async () => ({ status: 200, body: {} }),
      },
    );

    expect(calledPointer).toEqual({ type: "git_worktree", repo: "horizon-vessel" });
    expect(res).toEqual({
      ok: true,
      status: 200,
      body: {
        shape: "gitWorktree",
        cwd: "/workspace/git/walk-trees/horizon-vessel-test-clone",
        repo: "horizon-vessel",
        branch: "dev",
      },
    });
  });

  test("[MUST-FAIL] rejects a missing, empty, or non-string repo with 400", async () => {
    await loadGraduatedResolvers();
    const grad = graduatedResolvers.get("hz_gap_worktree");
    expect(grad).toBeDefined();

    for (const bad of [undefined, "", "   ", 42, null]) {
      const res = await grad!.run(
        { repo: bad },
        {
          resolve: async () => ({ ok: false, status: 500, body: {} }),
          executeBound: async () => ({ status: 200, body: {} }),
        },
      );
      expect(res.ok).toBe(false);
      expect(res.status).toBe(400);
    }
  });
});
