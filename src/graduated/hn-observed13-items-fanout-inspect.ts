import type { GraduatedResolver } from "./index";

// Graduated from compiled activity_template 3c1582356ce374b9192dd079b3b4a8703164d55b03424a9db8446b5484f86a7d
// (n=5, mean=0.81): a world_changed row on bound shape hz_https_hacker_news_firebaseio carries an
// observed array whose entries 1 and 3 are Hacker News item ids; the credited chain fans out
// hz_hn_observed1_item_inspect / hz_hn_observed_item_inspect over those two ids; this module fixes
// that chain deterministically, mirroring the already-landed hz_hn_observed1_item_inspect /
// hz_hn_observed_item_inspect / hz_hn_observed24_items_fanout_inspect resolvers.

const PICKED_ENTRIES = [1, 3];

interface InspectOutcome {
  item_id: number;
  ok: boolean;
  status: number;
  body: unknown;
}

const resolver: GraduatedResolver = {
  shape_name: "hz_hn_observed13_items_fanout_inspect",
  answer_shape: "targetDescriptor",
  description:
    "Deterministically inspect the Hacker News item ids carried at observed entries 1 and 3 of a world_changed row on bound shape hz_https_hacker_news_firebaseio via https://hacker-news.firebaseio.com/v0/item/<id>.json each, graduating compiled template 3c1582356ce374b9 (world_changed on hz_https_hacker_news_firebaseio -> fanout inspect of observed entries 1 and 3).",
  input_schema: {
    type: "object",
    required: ["observed"],
    properties: {
      observed: {
        type: "array",
        description:
          "The observed array of a world_changed row for bound shape hz_https_hacker_news_firebaseio; entries 1 and 3 are Hacker News item ids",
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
        error: `hz_hn_observed13_items_fanout_inspect requires an array observed, got ${JSON.stringify(raw)}`,
      };
    }
    const ids = [...new Set(PICKED_ENTRIES.map((i) => Number(raw[i])).filter((id) => Number.isInteger(id) && id > 0))];
    if (ids.length === 0) {
      return {
        ok: false,
        status: 400,
        error: `hz_hn_observed13_items_fanout_inspect requires positive integer item ids at observed entries 1 and 3, got ${JSON.stringify(raw)}`,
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
