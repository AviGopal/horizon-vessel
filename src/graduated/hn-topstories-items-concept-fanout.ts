import type { GraduatedResolver } from "./index";

// Graduated from open gap graduation:fanout:hz_https_hacker_news_firebaseio:hz_hn_topstories_item_concept:
// credited episodes on world_changed(hz_https_hacker_news_firebaseio) repeatedly invoke
// hz_hn_topstories_item_concept (up to 5x per episode across 2 recorded episodes);
// this module fixes that fanout deterministically in a single typed resolver, mirroring the
// already-landed hz_hn_topstories_item_concept / hz_hn_items_fanout_inspect resolvers.

const MAX_FANOUT = 5;

interface HnItem {
  id?: number;
  title?: string;
  by?: string;
  score?: number;
  url?: string;
}

interface ConceptOutcome {
  item_id: number;
  ok: boolean;
  status: number;
  body: unknown;
}

const resolver: GraduatedResolver = {
  shape_name: "hz_hn_topstories_items_concept_fanout",
  answer_shape: "conceptStored",
  description:
    "Deterministically inspect up to 5 Hacker News item ids from a world_changed row on bound shape hz_https_hacker_news_firebaseio via https://hacker-news.firebaseio.com/v0/item/<id>.json each and store the resolved-title digests with concept_write, graduating the repeated hz_hn_topstories_item_concept fanout cited by gap graduation:fanout:hz_https_hacker_news_firebaseio:hz_hn_topstories_item_concept.",
  input_schema: {
    type: "object",
    required: ["item_ids"],
    properties: {
      item_ids: {
        type: "array",
        maxItems: 5,
        items: {
          type: "integer",
          description:
            "Hacker News item ids (up to 5), e.g. the observed or delta.added entries of a world_changed row for bound shape hz_https_hacker_news_firebaseio",
        },
      },
    },
  },
  consumes: [{ shape: "world_changed", binds: { "observed": "item_ids" } }],
  mutates: true,
  async run(args, ctx) {
    const raw = (args as { item_ids?: unknown }).item_ids;
    if (!Array.isArray(raw) || raw.length === 0) {
      return {
        ok: false,
        status: 400,
        error: `hz_hn_topstories_items_concept_fanout requires a non-empty array item_ids, got ${JSON.stringify(raw)}`,
      };
    }
    const ids = [...new Set(raw.map((v) => Number(v)))].filter(
      (id) => Number.isInteger(id) && id > 0,
    );
    if (ids.length === 0) {
      return {
        ok: false,
        status: 400,
        error: `hz_hn_topstories_items_concept_fanout requires positive integer item ids, got ${JSON.stringify(raw)}`,
      };
    }
    const targets = ids.slice(0, MAX_FANOUT);
    const outcomes: ConceptOutcome[] = [];
    for (const id of targets) {
      const out = await ctx.resolve({
        type: "target_inspect",
        target: `https://hacker-news.firebaseio.com/v0/item/${id}.json`,
      });
      if (!out.ok) {
        outcomes.push({ item_id: id, ok: false, status: out.status, body: out.body });
        continue;
      }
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
        outcomes.push({
          item_id: id,
          ok: false,
          status: 422,
          body: `hz_hn_topstories_items_concept_fanout could not resolve a title for item ${id}`,
        });
        continue;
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
      outcomes.push({
        item_id: id,
        ok: Boolean(stored.ok),
        status: Number(stored.status ?? 0),
        body: stored.body,
      });
    }
    const allOk = outcomes.length > 0 && outcomes.every((r) => r.ok);
    return {
      ok: allOk,
      status: allOk ? 200 : Number(outcomes.find((r) => !r.ok)?.status ?? 500),
      fanout: outcomes.length,
      results: outcomes,
    };
  },
};

export default resolver;
