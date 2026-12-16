import type { GraduatedResolver } from "./index";

// Graduated from compiled activity_template 5663b5af6f28127fa7c1ea1ca3ef3a7b6eb132c5ba531fed68b8b70ffaeb538c
// (n=5, mean ~0.82): a world_changed row on bound shape hz_https_hacker_news_firebaseio carries an
// observed array whose entry 1 is a Hacker News item id, and the credited chain target_inspects
// https://hacker-news.firebaseio.com/v0/item/<id>.json; this module fixes that chain deterministically.

const resolver: GraduatedResolver = {
  shape_name: "hz_hn_observed1_item_inspect",
  answer_shape: "targetDescriptor",
  description:
    "Deterministically inspect the Hacker News item id carried at observed entry 1 of a world_changed row on bound shape hz_https_hacker_news_firebaseio via https://hacker-news.firebaseio.com/v0/item/<id>.json, graduating compiled template 5663b5af6f28127f (world_changed on hz_https_hacker_news_firebaseio -> target_inspect of the item URL).",
  input_schema: {
    type: "object",
    required: ["item_id"],
    properties: {
      item_id: {
        type: "integer",
        description:
          "Hacker News item id, e.g. observed entry 1 of a world_changed row for bound shape hz_https_hacker_news_firebaseio",
      },
    },
  },
  consumes: [{ shape: "world_changed", binds: { "observed.1": "item_id" } }],
  mutates: false,
  async run(args, ctx) {
    const raw = (args as { item_id?: unknown }).item_id;
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0) {
      return {
        ok: false,
        status: 400,
        error: `hz_hn_observed1_item_inspect requires a positive integer item_id, got ${JSON.stringify(raw)}`,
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
