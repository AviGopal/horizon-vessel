import type { GraduatedResolver } from "./index";

// Graduated from compiled activity_template d1f231612c32ae9c9b6b53e63cb96dd3b38d31d6ec490f20fdfc25627a8309f8
// (n=5, mean=0.82): a world_changed row on bound shape hz_https_hacker_news_firebaseio carries an
// observed array whose entries 2 and 4 are Hacker News item ids; the credited chain fans out
// hz_hn_items_fanout_inspect over those two ids; this module fixes that chain deterministically,
// mirroring the already-landed hz_hn_items_fanout_inspect / hz_hn_observed_item_inspect resolvers.

const PICKED_ENTRIES = [2, 4];

interface InspectOutcome {
  item_id: number;
  ok: boolean;
  status: number;
  body: unknown;
}

const resolver: GraduatedResolver = {
  shape_name: "hz_hn_observed24_items_fanout_inspect",
  answer_shape: "targetDescriptor",
  description:
    "Deterministically inspect the Hacker News item ids carried at observed entries 2 and 4 of a world_changed row on bound shape hz_https_hacker_news_firebaseio via https://hacker-news.firebaseio.com/v0/item/<id>.json each, graduating compiled template d1f231612c32ae9c (world_changed on hz_https_hacker_news_firebaseio -> hz_hn_items_fanout_inspect of observed entries 2 and 4).",
  input_schema: {
    type: "object",
    required: ["observed"],
    properties: {
      observed: {
        type: "array",
        description:
          "The observed array of a world_changed row for bound shape hz_https_hacker_news_firebaseio; entries 2 and 4 are Hacker News item ids",
      },
    },
  },
  consumes: [{ shape: "world_changed", binds: { "observed": "observed" } }],
  mutates: false,
  async run(args, ctx) {
    const raw = (args as { observed?: unknown }).observed;
    if (!Array.isArray(raw)) {
      return {
        ok: false,
        status: 400,
        error: `hz_hn_observed24_items_fanout_inspect requires an array observed, got ${JSON.stringify(raw)}`,
      };
    }
    const ids = [...new Set(PICKED_ENTRIES.map((i) => Number(raw[i])).filter((id) => Number.isInteger(id) && id > 0))];
    if (ids.length === 0) {
      return {
        ok: false,
        status: 400,
        error: `hz_hn_observed24_items_fanout_inspect requires positive integer item ids at observed entries 2 and 4, got ${JSON.stringify(raw)}`,
      };
    }
    const outs = await Promise.all(
      ids.map((id) =>
        ctx.resolve({
          type: "target_inspect",
          target: `https://hacker-news.firebaseio.com/v0/item/${id}.json`,
        }),
      ),
    );
    const results: InspectOutcome[] = ids.map((id, i) => ({
      item_id: id,
      ok: Boolean(outs[i]?.ok),
      status: Number(outs[i]?.status ?? 0),
      body: outs[i]?.body,
    }));
    const allOk = results.length > 0 && results.every((r) => r.ok);
    return {
      ok: allOk,
      status: allOk ? 200 : Number(results.find((r) => !r.ok)?.status ?? 500),
      fanout: results.length,
      results,
    };
  },
};

export default resolver;
