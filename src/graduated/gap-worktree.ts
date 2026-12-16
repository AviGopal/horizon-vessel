import type { GraduatedResolver } from "./index";

// Graduated from compiled activity_template 400fc826811d83215b444f1d6cdbd8e66e0e12688f0cb7dbb770d90587b5e044
// (n=25, mean=0.80): an open graduation gap names a repo and the credited chain clones a
// git_worktree for it; this module fixes that chain deterministically.

const resolver: GraduatedResolver = {
  shape_name: "hz_gap_worktree",
  answer_shape: "gitWorktree",
  description:
    "Deterministically clone a git_worktree for the repo a gap row names, graduating compiled template 400fc826811d83215b444f1d6cdbd8e66e0e12688f0cb7dbb770d90587b5e044 (gap -> git_worktree).",
  input_schema: {
    type: "object",
    required: ["repo"],
    properties: {
      repo: {
        type: "string",
        description:
          "Repository name the gap wants a clone of, e.g. the repo field of a graduation gap row",
      },
    },
  },
  consumes: [{ shape: "gap", binds: { repo: "repo" } }],
  mutates: false,
  async run(args, ctx) {
    const raw = (args as { repo?: unknown }).repo;
    const repo = typeof raw === "string" ? raw.trim() : "";
    if (!repo) {
      return {
        ok: false,
        status: 400,
        error: `hz_gap_worktree requires a non-empty string repo, got ${JSON.stringify(raw)}`,
      };
    }
    const out = await ctx.resolve({ type: "git_worktree", repo });
    return { ok: out.ok, status: out.status, body: out.body };
  },
};

export default resolver;
