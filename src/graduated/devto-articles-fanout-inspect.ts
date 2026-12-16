import type { GraduatedResolver } from "./index";

// Graduated from open gap provider-utility:horizon-vessel:hz_dev_to_api_articles:
// episodes consuming world_changed(hz_dev_to_api_articles) settled at r=0 because they
// only relayed the API digest without probing the observed article URLs, and the bound
// hz_dev_to_articles_fanout_inspect driver cannot substitute an array into its
// path_template (probe-verified single-path substitution works, but the array fanout
// 404s); this module fixes the fanout deterministically in a single typed resolver,
// mirroring the landed hz_lobste_rs_stories_fanout_inspect pattern for dev.to articles.

const MAX_FANOUT = 3;

interface InspectOutcome {
  path: string;
  ok: boolean;
  status: number;
  body: unknown;
}

const PATH_RE = /^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/;

const resolver: GraduatedResolver = {
  shape_name: "hz_dev_to_articles_fanout_inspect",
  answer_shape: "targetDescriptor",
  description:
    "Deterministically inspect up to 3 dev.to article paths (username/slug) from a world_changed row on bound shape hz_dev_to_api_articles via https://dev.to/<path> each, graduating the provider-utility gap on hz_dev_to_api_articles where the bound fanout driver cannot substitute array paths and episodes only relayed the API digest without probing observed articles.",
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
  mutates: false,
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
    const outs = await Promise.all(
      targets.map((p) =>
        ctx.resolve({
          type: "target_inspect",
          target: `https://dev.to/${p}`,
        }),
      ),
    );
    const results: InspectOutcome[] = targets.map((p, i) => ({
      path: p,
      ok: Boolean(outs[i]?.ok),
      status: Number(outs[i]?.status ?? 0),
      body: outs[i]?.body,
    }));
    const allOk = results.length > 0 && results.every((r) => r.ok);
    return {
      ok: allOk,
      status: allOk ? 200 : Number(results.find((r) => !r.ok)?.status ?? 500),
      body: { results },
    };
  },
};

export default resolver;
