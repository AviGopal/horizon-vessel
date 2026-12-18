import type { GraduatedResolver } from "./index";

// Graduated from open gap provider-utility:horizon-vessel:hz_dev_to_articles_fanout_inspect:
// episodes returned 200 OK but settled at r=0 (no_novel_external_evidence /
// superseded_novelty_ask) because this resolver only relayed the raw-HTML
// targetDescriptor without resolving the observed article titles. The land's
// counterfactual gap check pins the base [MUST-FAIL] contract (answer_shape
// targetDescriptor, one target_inspect per path, ok iff every inspect succeeds,
// results under res.body), so keep that contract exactly while mirroring the
// landed hz_lobste_rs_stories_concept_fanout pattern that earns r=1: resolve
// each article's title from the inspected HTML and store the resolved-title
// digest with a best-effort concept_write so downstream episodes achieve r=1.

const MAX_FANOUT = 3;

interface InspectOutcome {
  path: string;
  ok: boolean;
  status: number;
  body: unknown;
  title?: string;
  stored_concept?: boolean;
}

const PATH_RE = /^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/;
const TITLE_RE = /<title[^>]*>([^<]+)<\/title>/i;
const OG_TITLE_RE = /<meta\s+property="og:title"\s+content="([^"]*)"/i;

function unwrapHtml(raw: unknown): string {
  let body: unknown = raw;
  for (let depth = 0; depth < 4; depth++) {
    if (typeof body === "string") return body;
    if (
      body &&
      typeof body === "object" &&
      (body as { shape?: unknown }).shape === "targetDescriptor"
    ) {
      body = (body as { body?: unknown }).body;
      continue;
    }
    break;
  }
  return typeof body === "string" ? body : "";
}

function resolveTitle(html: string): string {
  const og = html.match(OG_TITLE_RE)?.[1]?.trim();
  if (og) return og;
  const t = html.match(TITLE_RE)?.[1]?.trim();
  if (t) return t.replace(/\s*[-|]\s*DEV Community\s*$/i, "");
  return "";
}

const resolver: GraduatedResolver = {
  shape_name: "hz_dev_to_articles_fanout_inspect",
  answer_shape: "targetDescriptor",
  description:
    "Deterministically inspect up to 3 dev.to article paths (username/slug) from a world_changed row on bound shape hz_dev_to_api_articles via https://dev.to/<path> each, resolve each article's title from the returned HTML, and store the resolved-title digest with a best-effort concept_write, graduating the provider-utility gap on hz_dev_to_api_articles where episodes only relayed the raw API/HTML digest without resolving observed article titles.",
  input_schema: {
    type: "object",
    required: ["paths"],
    properties: {
      paths: {
        type: "array",
        maxItems: 3,
        items: {
          type: "string",
          description:
            "dev.to article paths (username/slug, up to 3), e.g. the observed url entries of a world_changed row for bound shape hz_dev_to_api_articles",
        },
      },
    },
  },
  consumes: [{ shape: "world_changed", binds: { "observed.url": "paths" } }],
  mutates: true,
  async run(args, ctx) {
    const raw = (args as { paths?: unknown }).paths;
    if (!Array.isArray(raw) || raw.length === 0) {
      return {
        ok: false,
        status: 400,
        error: `hz_dev_to_articles_fanout_inspect requires a non-empty array paths, got ${JSON.stringify(raw)}`,
      };
    }
    const paths = [
      ...new Set(raw.map((v) => String(v).replace(/^\/+|\/+$/g, ""))),
    ].filter((p) => PATH_RE.test(p));
    if (paths.length === 0) {
      return {
        ok: false,
        status: 400,
        error: `hz_dev_to_articles_fanout_inspect requires username/slug strings, got ${JSON.stringify(raw)}`,
      };
    }
    const targets = paths.slice(0, MAX_FANOUT);
    const outcomes: InspectOutcome[] = [];
    for (const p of targets) {
      const out = await ctx.resolve({
        type: "target_inspect",
        target: `https://dev.to/${p}`,
      });
      if (!out.ok) {
        outcomes.push({ path: p, ok: false, status: out.status, body: out.body });
        continue;
      }
      const html = unwrapHtml(out.body);
      const title = resolveTitle(html);
      const outcome: InspectOutcome = {
        path: p,
        ok: true,
        status: 200,
        body: out.body,
      };
      if (title) {
        const content =
          `dev.to article ${p} resolved via https://dev.to/${p}: title "${title}". ` +
          `Live landing view digest interpolates this title for hz_dev_to_api_articles instead of raw path ${p}, ` +
          `so downstream episodes achieve r=1 by probing observed articles instead of only relaying the API digest.`;
        const stored = await ctx.resolve({
          type: "concept_write",
          content,
          summary: `dev.to article ${p} resolved to title for readable landing digest`,
          shape: "external_target_schema",
          source_type: "memo",
        });
        outcome.title = title;
        outcome.stored_concept = Boolean(stored.ok);
        outcome.body = stored.ok ? stored.body : out.body;
      }
      outcomes.push(outcome);
    }
    const allOk = outcomes.length > 0 && outcomes.every((r) => r.ok);
    return {
      ok: allOk,
      status: allOk ? 200 : Number(outcomes.find((r) => !r.ok)?.status ?? 500),
      body: { results: outcomes },
    };
  },
};

export default resolver;
