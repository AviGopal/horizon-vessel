import type { GraduatedResolver } from "./index";

// Graduated from open gap provider-utility:horizon-vessel:hz_lobste_rs_hottest:
// episodes consuming world_changed(hz_lobste_rs_hottest) settled at r=0 because they
// relayed digest churn without resolving observed story titles; this module mirrors the
// already-landed hz_hn_topstories_items_concept_fanout pattern, resolving each observed
// lobste.rs story via https://lobste.rs/s/<short_id>.json and storing the resolved-title
// digest with concept_write so downstream episodes achieve r=1.

const MAX_FANOUT = 3;

interface LobsteStory {
  short_id?: string;
  title?: string;
  submitter_user?: string;
  score?: number;
  url?: string;
  comment_count?: number;
}

interface ConceptOutcome {
  short_id: string;
  ok: boolean;
  status: number;
  body: unknown;
}

const SHORT_ID_RE = /^[A-Za-z0-9]{1,16}$/;

const resolver: GraduatedResolver = {
  shape_name: "hz_lobste_rs_stories_concept_fanout",
  answer_shape: "conceptStored",
  description:
    "Deterministically inspect up to 3 lobste.rs story short_ids from a world_changed row on bound shape hz_lobste_rs_hottest via https://lobste.rs/s/<short_id>.json each and store the resolved-title digests with concept_write, graduating the provider-utility gap on hz_lobste_rs_hottest where episodes relayed digest churn without resolving observed story titles.",
  input_schema: {
    type: "object",
    required: ["short_ids"],
    properties: {
      short_ids: {
        type: "array",
        maxItems: 3,
        items: {
          type: "string",
          description:
            "lobste.rs story short_ids (up to 3), e.g. the observed or delta.added story short_id entries of a world_changed row for bound shape hz_lobste_rs_hottest",
        },
      },
    },
  },
  consumes: [{ shape: "world_changed", binds: { "delta.added": "short_ids" } }],
  mutates: true,
  async run(args, ctx) {
    const raw = (args as { short_ids?: unknown }).short_ids;
    if (!Array.isArray(raw) || raw.length === 0) {
      return {
        ok: false,
        status: 400,
        error: `hz_lobste_rs_stories_concept_fanout requires a non-empty array short_ids, got ${JSON.stringify(raw)}`,
      };
    }
    const ids = [...new Set(raw.map((v) => String(v)))].filter((id) =>
      SHORT_ID_RE.test(id),
    );
    if (ids.length === 0) {
      return {
        ok: false,
        status: 400,
        error: `hz_lobste_rs_stories_concept_fanout requires non-empty short_id strings, got ${JSON.stringify(raw)}`,
      };
    }
    const targets = ids.slice(0, MAX_FANOUT);
    const outcomes: ConceptOutcome[] = [];
    for (const id of targets) {
      const out = await ctx.resolve({
        type: "target_inspect",
        target: `https://lobste.rs/s/${id}.json`,
      });
      if (!out.ok) {
        outcomes.push({ short_id: id, ok: false, status: out.status, body: out.body });
        continue;
      }
      let rawBody: unknown = out.body;
      for (let depth = 0; depth < 4; depth++) {
        if (typeof rawBody === "string") {
          try {
            rawBody = JSON.parse(rawBody);
          } catch {
            break;
          }
        }
        if (
          rawBody &&
          typeof rawBody === "object" &&
          (rawBody as { shape?: unknown }).shape === "targetDescriptor"
        ) {
          rawBody = (rawBody as { body?: unknown }).body;
          continue;
        }
        break;
      }
      let story: LobsteStory = {};
      try {
        story = typeof rawBody === "string" ? (JSON.parse(rawBody) as LobsteStory) : ((rawBody ?? {}) as LobsteStory);
      } catch {
        story = {};
      }
      const title = typeof story.title === "string" ? story.title : "";
      if (!title) {
        outcomes.push({
          short_id: id,
          ok: false,
          status: 422,
          body: `hz_lobste_rs_stories_concept_fanout could not resolve a title for story ${id}`,
        });
        continue;
      }
      const by = typeof story.submitter_user === "string" ? story.submitter_user : "unknown";
      const score = typeof story.score === "number" ? story.score : 0;
      const comments = typeof story.comment_count === "number" ? story.comment_count : 0;
      const url = typeof story.url === "string" ? story.url : "";
      const content =
        `lobste.rs hottest story ${id} resolved via https://lobste.rs/s/${id}.json: ` +
        `title "${title}" by ${by}, score ${score}, ${comments} comments${url ? `, url ${url}` : ""}. ` +
        `Live landing view digest interpolates this title for hz_lobste_rs_hottest instead of raw short_id ${id}.`;
      const stored = await ctx.resolve({
        type: "concept_write",
        content,
        summary: `lobste.rs hottest story ${id} resolved to title for readable landing digest`,
        shape: "external_target_schema",
        source_type: "memo",
      });
      outcomes.push({
        short_id: id,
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
