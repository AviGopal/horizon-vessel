import type { GraduatedResolver } from "./index";

// Graduated from open gap graduation:fanout:hz_https_hacker_news_firebaseio:concept_write:
// credited episodes on world_changed(hz_https_hacker_news_firebaseio) repeatedly fan out
// (up to 3x per episode across 2 recorded episodes) into target_inspect of
// https://hacker-news.firebaseio.com/v0/item/<id>.json followed by a concept_write of the
// resolved-title digest; this module fixes that chain deterministically, mirroring the
// already-landed hz_hn_item_inspect / hz_hn_observed_item_inspect resolvers.

interface HnItem {
  id?: number;
  title?: string;
  by?: string;
  score?: number;
  url?: string;
}

const resolver: GraduatedResolver = {
  shape_name: "hz_hn_topstories_item_concept",
  answer_shape: "conceptStored",
  description:
    "Deterministically inspect a Hacker News item id carried at observed entry 0 of a world_changed row on bound shape hz_https_hacker_news_firebaseio via https://hacker-news.firebaseio.com/v0/item/<id>.json and store the resolved-title digest with concept_write, graduating the repeated world_changed -> target_inspect + concept_write fanout cited by gap graduation:fanout:hz_https_hacker_news_firebaseio:concept_write.",
  input_schema: {
    type: "object",
    required: ["item_id"],
    properties: {
      item_id: {
        type: "integer",
        description:
          "Hacker News item id, e.g. observed entry 0 of a world_changed row for bound shape hz_https_hacker_news_firebaseio",
      },
    },
  },
  consumes: [{ shape: "world_changed", binds: { "observed.0": "item_id" } }],
  mutates: true,
  async run(args, ctx) {
    const raw = (args as { item_id?: unknown }).item_id;
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0) {
      return {
        ok: false,
        status: 400,
        error: `hz_hn_topstories_item_concept requires a positive integer item_id, got ${JSON.stringify(raw)}`,
      };
    }
    const out = await ctx.resolve({
      type: "target_inspect",
      target: `https://hacker-news.firebaseio.com/v0/item/${id}.json`,
    });
    if (!out.ok) return { ok: false, status: out.status, body: out.body };
    let rawBody: unknown = out.body;
    if (rawBody && typeof rawBody === "object" && (rawBody as { shape?: unknown }).shape === "targetDescriptor") {
      rawBody = (rawBody as { body?: unknown }).body;
    }
    let item: HnItem = {};
    try {
      item = typeof rawBody === "string" ? (JSON.parse(rawBody) as HnItem) : ((rawBody ?? {}) as HnItem);
    } catch {
      item = {};
    }
    const title = typeof item.title === "string" ? item.title : "";
    if (!title) {
      return {
        ok: false,
        status: 422,
        error: `hz_hn_topstories_item_concept could not resolve a title for item ${id}`,
      };
    }
    const by = typeof item.by === "string" ? item.by : "unknown";
    const score = typeof item.score === "number" ? item.score : 0;
    const url = typeof item.url === "string" ? item.url : "";
    const content =
      `Hacker News topstories update item ${id} resolved via https://hacker-news.firebaseio.com/v0/item/${id}.json: ` +
      `title "${title}" by ${by}, score ${score}${url ? `, url ${url}` : ""}. ` +
      `Live landing view digest interpolates this title for hz_https_hacker_news_firebaseio instead of raw ID ${id}.`;
    const stored = await ctx.resolve({
      type: "concept_write",
      content,
      summary: `HN topstories item ${id} resolved to title for readable landing digest`,
      shape: "external_target_schema",
      source_type: "memo",
    });
    return { ok: stored.ok, status: stored.status, body: stored.body };
  },
};

export default resolver;
