import type { GraduatedResolver } from "./index";

// Graduated from compiled activity_template 9ad0e195eb0d1197de9475d8f8a5e89e94637c4279aa863c485b1a2af95d787f
// (n=22, mean ~0.90): a world_changed row on bound shape hz_https_hacker_news_firebaseio adds a
// Hacker News item id and the credited chain target_inspects
// https://hacker-news.firebaseio.com/v0/item/<id>.json; this module fixes that chain deterministically.

const resolver: GraduatedResolver = {
  shape_name: "hz_hn_item_inspect",
  answer_shape: "targetDescriptor",
  description:
    "Deterministically inspect a Hacker News item by id via https://hacker-news.firebaseio.com/v0/item/<id>.json, graduating compiled template 9ad0e195eb0d1197 (world_changed on hz_https_hacker_news_firebaseio -> target_inspect of the item URL).",
  input_schema: {
    type: "object",
    required: ["item_id"],
    properties: {
      item_id: {
        type: "integer",
        description:
          "Hacker News item id, e.g. the first delta.added entry of a world_changed row for bound shape hz_https_hacker_news_firebaseio",
      },
    },
  },
  consumes: [{ shape: "world_changed", binds: { "delta.added.0": "item_id" } }],
  mutates: false,
  async run(args, ctx) {
    const raw = (args as { item_id?: unknown }).item_id;
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0) {
      return {
        ok: false,
        status: 400,
        error: `hz_hn_item_inspect requires a positive integer item_id, got ${JSON.stringify(raw)}`,
      };
    }
    const out = await ctx.resolve({
      type: "target_inspect",
      target: `https://hacker-news.firebaseio.com/v0/item/${id}.json`,
    });
    return { ok: out.ok, status: out.status, body: out.body };
  },
};

export default resolver;
