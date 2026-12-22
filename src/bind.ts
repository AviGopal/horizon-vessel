import { DISCOVERY_ENDPOINT, METABOB_API_KEY, VESSEL_ENDPOINT, VESSEL_ID } from "./config";
import { candidateNamesFor, inferOutputSchema } from "./inspect";
import { executeDriver, lastProbedSampleArgs, lastProbedSpec, TEMPLATE_PARAM_RE, type DriverSpec } from "./probe";
import { graduatedResolvers } from "./graduated/index";

export interface BoundShape {
  id?: string;
  shape_name: string;
  answer_shape: string;
  target: string;
  driver_spec: DriverSpec;
  input_schema: Record<string, unknown>;
  output_schema?: Record<string, unknown>;
  mutates: boolean;
  description: string;
  bind_selection_ref?: string;
  input_refs?: string[];
  origin_selection_ref?: string;
  origin_input_refs?: string[];
  bound_root_id?: string;
  consumes?: Array<{ shape: string; binds: Record<string, string> }>;
}

const RESERVED = new Set([
  "target_inspect", "target_probe", "shape_bind", "target_watch", "target_expect", "probeExpectation", "probeVerdict",
  "record_read", "record_write", "world_changed", "gap", "outcome", "answer", "request", "due",
  "selection", "hop", "failure", "activity_template", "shape_schema", "requires", "rhythm", "credits",
]);
const TRANSPORT_KEYS = new Set(["type", "call_id", "input_refs", "selection_ref", "vessel_id", "target_vessel_id"]);

export const boundShapes = new Map<string, BoundShape>();
export const observedTargets = new Set<string>();

export async function resolveDiscovery(pointer: Record<string, unknown>): Promise<{ ok: boolean; status: number; body: unknown }> {
  const headers: Record<string, string> = Object.create(null);
  headers["Content-Type"] = "application/json";
  if (METABOB_API_KEY) headers["Authorization"] = `ApiKey ${METABOB_API_KEY}`;
  try {
    const r = await fetch(`${DISCOVERY_ENDPOINT}/resolve`, {
      method: "POST", headers, body: JSON.stringify({ pointer }), signal: AbortSignal.timeout(10_000),
    });
    const body = await r.json().catch(() => null);
    return { ok: r.ok, status: r.status, body };
  } catch (err) {
    return { ok: false, status: 0, body: { error: String(err) } };
  }
}

export async function writeWalRowWithId(row: Record<string, unknown>, role: "walk" | "detector" = "detector"): Promise<{ ok: boolean; id?: string }> {
  const res = await resolveDiscovery({ type: "record_write", row: { input_refs: [], ...row }, writer: VESSEL_ID, role });
  const body = res.body as { id?: unknown; content?: { id?: unknown } } | null;
  const id = typeof body?.content?.id === "string" ? body.content.id : typeof body?.id === "string" ? body.id : undefined;
  return { ok: res.ok, ...(id ? { id } : {}) };
}

export async function writeWalRow(row: Record<string, unknown>, role: "walk" | "detector" = "detector"): Promise<boolean> {
  return (await writeWalRowWithId(row, role)).ok;
}

export const DISCOVERY_ADDRESS_RE = /[a-z][a-z0-9+.-]*:\/\/|\b\d{1,3}(?:\.\d{1,3}){3}\b|\[[0-9a-f]*:[0-9a-f:]*\](?::\d{2,5})?|\b[a-z][a-z0-9.-]*:\d{2,5}\b/i;
const PLACEMENT_TOKEN_RE = /[a-z][a-z0-9+.-]*:\/\/[^\s"'`),;\]]*|\b\d{1,3}(?:\.\d{1,3}){3}\b(?::\d{2,5}\b)?(?:\/[^\s"'`),;\]]*)?|\[[0-9a-f]*:[0-9a-f:]*\](?::\d{2,5})?|\b[a-z][a-z0-9.-]*:\d{2,5}\b/gi;

export function stripPlacementAddresses(text: string): string {
  let out = text;
  for (let i = 0; i < 4 && DISCOVERY_ADDRESS_RE.test(out); i++) {
    out = out.replace(PLACEMENT_TOKEN_RE, "<target>");
  }
  return out;
}

export function sanitizeSchemaForRegistration(value: unknown): unknown {
  if (typeof value === "string") return stripPlacementAddresses(value);
  if (Array.isArray(value)) return value.map((item) => sanitizeSchemaForRegistration(item));
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[stripPlacementAddresses(k)] = sanitizeSchemaForRegistration(v);
    }
    return out;
  }
  return value;
}

const DRIVER_SPEC_SCHEMA = {
  type: "object",
  required: ["kind"],
  additionalProperties: false,
  properties: {
    kind: { enum: ["http", "cli", "tcp"] },
    method: { type: "string" },
    path_template: { type: "string" },
    path: { type: "string" },
    argv_template: { type: "array", items: { type: "string" } },
    args: { type: "array", items: { type: "string" } },
    headers: { type: "object" },
    send_template: { type: "string" },
    body_template: { type: "string" },
    response_format: { enum: ["json", "text", "lines"] },
    mutates: { type: "boolean" },
  },
};

export function buildRegistrationPayload(): Record<string, unknown> {
  const shape_inputs: Record<string, unknown> = {
    target_inspect: {
      type: "object", required: ["target"], "x-pure-read": true,
      description: "Inspect an external HTTP URL, TCP endpoint, or CLI binary read-only.",
      properties: { target: { type: "string", minLength: 1 }, kind: { enum: ["http", "cli", "tcp"] }, path: { type: "string" }, args: { type: "array", items: { type: "string" } }, send: { type: "string" } },
    },
    target_probe: {
      type: "object", required: ["target", "driver_spec"], additionalProperties: false, "x-pure-read": true,
      description: "Empirically probe a candidate driver_spec against an external target read-only.",
      properties: { target: { type: "string", minLength: 1 }, sample_args: { type: "object" }, driver_spec: DRIVER_SPEC_SCHEMA },
    },
    shape_bind: {
      type: "object", required: ["shape_name", "answer_shape", "target"], additionalProperties: false, "x-mutates": true,
      description: "Bind a verified external target operation onto discovery-vessel and persist boundShape to WAL (driver_spec optional if target was already probed).",
      properties: { shape_name: { type: "string", minLength: 3 }, answer_shape: { type: "string", minLength: 3 }, target: { type: "string", minLength: 1 }, input_schema: { type: "object" }, output_schema: { type: "object" }, sample_args: { type: "object" }, driver_spec: DRIVER_SPEC_SCHEMA, consumes: { type: "array", items: { type: "object", required: ["shape", "binds"], additionalProperties: false, properties: { shape: { type: "string", minLength: 1 }, binds: { type: "object", minProperties: 1, additionalProperties: { type: "string" } } } } } },
    },
    target_watch: {
      type: "object",
      "x-introspection": true,
      "x-mutates": true,
      "x-requires-any": [{ shape: "arm" }, { shape: "gap" }, { role: "owner" }],
      description: "Scan ambient surroundings for unmodeled targets and poll bound read shapes for world drift.",
      properties: { write: { type: "boolean" } },
    },
    target_expect: {
      type: "object",
      required: ["path", "op"],
      additionalProperties: false,
      description: "Pre-commit a falsifiable out-of-sample expectation on a future or unprobed read-only target response field for detector verification.",
      properties: {
        target: { type: "string", minLength: 1 },
        bound_shape: { type: "string", minLength: 3 },
        driver_spec: DRIVER_SPEC_SCHEMA,
        args: { type: "object" },
        path: { type: "string", minLength: 1 },
        op: { enum: ["eq", "neq", "gt", "gte", "lt", "lte", "contains", "type", "changed"] },
        expected: { type: ["string", "number", "boolean", "null"] },
        after_ms: { type: "integer", minimum: 0, maximum: 86400000 },
      },
    },
  };
  const shape_answers: Record<string, string> = {
    target_inspect: "targetDescriptor", target_probe: "probeObservation", shape_bind: "boundShape", target_watch: "watchState", target_expect: "probeExpectation",
  };
  const shape_descriptions: Record<string, string> = {
    target_inspect: "Inspect an external HTTP URL, TCP endpoint, or CLI binary read-only.",
    target_probe: "Empirically probe a candidate driver_spec against an external target read-only.",
    shape_bind: "Bind a verified external target operation onto discovery-vessel and persist boundShape to WAL.",
    target_watch: "Scan ambient surroundings for unmodeled targets and poll bound read shapes for world drift.",
    target_expect: "Pre-commit a falsifiable out-of-sample expectation on a future or unprobed read-only target response field for detector verification.",
  };
  const shape_consumes: Record<string, Array<{ shape: string; binds: Record<string, string> }>> = {
    target_inspect: [{ shape: "gap", binds: { target: "target", kind: "kind" } }],
  };
  const shape_outputs: Record<string, Record<string, unknown>> = {};
  const allBounds = [...boundShapes.values()];
  for (const b of allBounds) {
    if (isSubsumedConcreteBound(b, allBounds)) continue;
    const cleanSchema = sanitizeSchemaForRegistration(b.input_schema) as Record<string, unknown>;
    shape_inputs[b.shape_name] = { ...cleanSchema, ...(b.mutates ? { "x-mutates": true } : { "x-pure-read": true }) };
    shape_answers[b.shape_name] = b.answer_shape;
    if (b.output_schema) shape_outputs[b.shape_name] = sanitizeSchemaForRegistration(b.output_schema) as Record<string, unknown>;
    if (b.description) shape_descriptions[b.shape_name] = stripPlacementAddresses(b.description);
    if (Array.isArray(b.consumes) && b.consumes.length > 0) shape_consumes[b.shape_name] = b.consumes;
  }
  for (const g of graduatedResolvers.values()) {
    const cleanSchema = sanitizeSchemaForRegistration(g.input_schema) as Record<string, unknown>;
    shape_inputs[g.shape_name] = { ...cleanSchema, ...(g.mutates ? { "x-mutates": true } : { "x-pure-read": true }) };
    shape_answers[g.shape_name] = g.answer_shape;
    shape_descriptions[g.shape_name] = stripPlacementAddresses(g.description);
    if (Array.isArray(g.consumes) && g.consumes.length > 0) shape_consumes[g.shape_name] = g.consumes;
  }
  return {
    vesselId: VESSEL_ID, vesselName: "horizon-vessel", version: "0.1.0", endpoint: VESSEL_ENDPOINT,
    protocol: "http", shapes: Object.keys(shape_inputs), shape_inputs, shape_answers, shape_descriptions, shape_consumes,
    ...(Object.keys(shape_outputs).length > 0 ? { shape_outputs } : {}),
    resolve_endpoint: "/resolve", resolve_request_format: "pointer", resolve_timeout_ms: 15_000,
    auth_scheme: "ApiKey", systemVessel: true,
  };
}

export async function registerWithDiscovery(): Promise<boolean> {
  const headers: Record<string, string> = Object.create(null);
  headers["Content-Type"] = "application/json";
  if (METABOB_API_KEY) headers["Authorization"] = `ApiKey ${METABOB_API_KEY}`;
  try {
    const r = await fetch(`${DISCOVERY_ENDPOINT}/register`, {
      method: "POST", headers, body: JSON.stringify(buildRegistrationPayload()), signal: AbortSignal.timeout(5000),
    });
    return r.ok;
  } catch { return false; }
}

export async function replayBoundShapes(): Promise<number> {
  const res = await resolveDiscovery({ type: "record_read", shape: "boundShape" });
  const rows = (Array.isArray(res.body) ? res.body : Array.isArray((res.body as { content?: unknown })?.content) ? ((res.body as { content: unknown[] }).content) : []) as Array<Record<string, unknown>>;
  rows.sort((a, b) => Number(a.seq ?? 0) - Number(b.seq ?? 0));
  const bySelRef = new Map<string, string>();
  for (const raw of rows) {
    if (typeof raw.shape_name === "string" && typeof raw.target === "string" && typeof raw.driver_spec === "object" && raw.driver_spec !== null) {
      const prev = boundShapes.get(raw.shape_name);
      const rawRefs = Array.isArray(raw.input_refs) ? raw.input_refs.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
      const mergedRefs = [...new Set([...(prev?.input_refs ?? []), ...rawRefs])];
      const selRef = typeof raw.bind_selection_ref === "string" && raw.bind_selection_ref
        ? raw.bind_selection_ref
        : typeof raw.selection_ref === "string" && raw.selection_ref
          ? raw.selection_ref
          : prev?.bind_selection_ref;
      const originSelRef = prev?.origin_selection_ref ?? selRef;
      const originInputRefs = prev?.origin_input_refs ?? (rawRefs.length > 0 ? rawRefs : undefined);
      if (selRef) bySelRef.set(selRef, raw.shape_name);
      const rowId = typeof raw.id === "string" && raw.id ? raw.id : prev?.id;
      boundShapes.set(raw.shape_name, {
        ...(rowId ? { id: rowId } : {}),
        shape_name: raw.shape_name,
        answer_shape: typeof raw.answer_shape === "string" ? raw.answer_shape : `${raw.shape_name}Result`,
        target: raw.target,
        driver_spec: raw.driver_spec as DriverSpec,
        input_schema: (raw.input_schema && typeof raw.input_schema === "object" ? raw.input_schema : { type: "object", properties: {} }) as Record<string, unknown>,
        ...(raw.output_schema && typeof raw.output_schema === "object" && !Array.isArray(raw.output_schema) ? { output_schema: raw.output_schema as Record<string, unknown> } : prev?.output_schema ? { output_schema: prev.output_schema } : {}),
        mutates: raw.mutates === true,
        description: typeof raw.description === "string" ? raw.description : "",
        ...(Array.isArray(raw.consumes) && raw.consumes.length > 0 ? { consumes: raw.consumes as Array<{ shape: string; binds: Record<string, string> }> } : prev?.consumes ? { consumes: prev.consumes } : {}),
        ...(selRef ? { bind_selection_ref: selRef } : {}),
        ...(mergedRefs.length > 0 ? { input_refs: mergedRefs } : {}),
        ...(originSelRef ? { origin_selection_ref: originSelRef } : {}),
        ...(originInputRefs ? { origin_input_refs: originInputRefs } : {}),
      });
      if (raw.mutates !== true) observedTargets.add(raw.target);
    }
  }
  for (const raw of rows) {
    const contentObj = typeof raw.content === "object" && raw.content !== null ? (raw.content as Record<string, unknown>) : undefined;
    const rawSel = typeof raw.bind_selection_ref === "string" && raw.bind_selection_ref
      ? raw.bind_selection_ref
      : typeof raw.selection_ref === "string" && raw.selection_ref
        ? raw.selection_ref
        : undefined;
    const sName = typeof raw.shape_name === "string"
      ? raw.shape_name
      : typeof contentObj?.shape_name === "string"
        ? contentObj.shape_name
        : rawSel
          ? bySelRef.get(rawSel)
          : undefined;
    if (!sName) continue;
    const cur = boundShapes.get(sName);
    if (!cur) continue;
    const rawRefs = Array.isArray(raw.input_refs) ? raw.input_refs.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
    const mergedRefs = [...new Set([...(cur.input_refs ?? []), ...rawRefs])];
    const selRef = cur.bind_selection_ref ?? rawSel;
    const originSelRef = cur.origin_selection_ref ?? rawSel;
    const originInputRefs = cur.origin_input_refs
      ?? (rawRefs.length > 0 && (!cur.origin_selection_ref || rawSel === cur.origin_selection_ref) ? rawRefs : undefined);
    boundShapes.set(sName, {
      ...cur,
      ...(selRef ? { bind_selection_ref: selRef } : {}),
      ...(mergedRefs.length > 0 ? { input_refs: mergedRefs } : {}),
      ...(originSelRef ? { origin_selection_ref: originSelRef } : {}),
      ...(originInputRefs ? { origin_input_refs: originInputRefs } : {}),
    });
  }
  return boundShapes.size;
}

export function templateParamsOfSpec(spec: DriverSpec, target = ""): Set<string> {
  const templates = [
    target,
    spec.path_template,
    spec.path,
    spec.body_template,
    spec.send_template,
    ...(Array.isArray(spec.argv_template) ? spec.argv_template : []),
    ...(Array.isArray(spec.args) ? spec.args : []),
  ].filter((x): x is string => typeof x === "string" && x.includes("{"));
  const params = new Set<string>();
  for (const t of templates) {
    for (const m of t.matchAll(new RegExp(TEMPLATE_PARAM_RE.source, "g"))) {
      const k = m[1] ?? m[2];
      if (k) params.add(k);
    }
  }
  return params;
}

function inferInputSchemaFromSpec(spec: DriverSpec, target = ""): Record<string, unknown> {
  const params = templateParamsOfSpec(spec, target);
  if (params.size === 0) return { type: "object", properties: {} };
  return {
    type: "object",
    properties: Object.fromEntries([...params].map((p) => [p, { type: ["string", "number", "integer"] }])),
  };
}

function widenTemplateParamSchema(schema: Record<string, unknown>, spec: DriverSpec, target = ""): Record<string, unknown> {
  const params = templateParamsOfSpec(spec, target);
  if (params.size === 0) return schema;
  const rawProps = schema.properties;
  if (typeof rawProps !== "object" || rawProps === null || Array.isArray(rawProps)) return schema;
  let changed = false;
  const nextProps: Record<string, unknown> = { ...(rawProps as Record<string, unknown>) };
  for (const p of params) {
    const sub = nextProps[p];
    if (typeof sub === "object" && sub !== null && !Array.isArray(sub)) {
      const t = (sub as { type?: unknown }).type;
      if (t === "string" || t === "number" || t === "integer") {
        nextProps[p] = { ...(sub as Record<string, unknown>), type: ["string", "number", "integer"] };
        changed = true;
      }
    }
  }
  return changed ? { ...schema, properties: nextProps } : schema;
}

export function effectiveEndpointKey(target: string, spec: DriverSpec): string {
  const kind = spec.kind ?? "http";
  if (kind === "cli") {
    const argv = Array.isArray(spec.argv_template) ? spec.argv_template : Array.isArray(spec.args) ? spec.args : [];
    return `cli:${target}:${JSON.stringify(argv)}:${spec.send_template ?? spec.body_template ?? ""}`;
  }
  if (kind === "tcp") {
    return `tcp:${target}:${spec.send_template ?? ""}`;
  }
  const method = (spec.method ?? (spec.mutates ? "POST" : "GET")).toUpperCase();
  const rawPath = spec.path_template ?? spec.path;
  const normTpl = (s: string) => s
    .replace(/%7B/gi, "{")
    .replace(/%7D/gi, "}")
    .replace(new RegExp(TEMPLATE_PARAM_RE.source, "g"), "{}")
    .replace(/\/+$/, "");
  let full = normTpl(target);
  if (rawPath) {
    try {
      const safeBase = target.replace(new RegExp(TEMPLATE_PARAM_RE.source, "g"), "__param__");
      const safePath = rawPath.replace(new RegExp(TEMPLATE_PARAM_RE.source, "g"), "__param__");
      full = normTpl(new URL(safePath, safeBase).href.replace(/__param__/g, "{id}"));
    } catch {
      full = `${normTpl(target)}/${normTpl(rawPath)}`;
    }
  }
  return `http:${method}:${full}:${spec.mutates === true}`;
}

export function isSubsumedConcreteBound(b: BoundShape, allBounds: Iterable<BoundShape>): boolean {
  if (b.mutates || templateParamsOfSpec(b.driver_spec, b.target).size > 0) return false;
  const bKey = effectiveEndpointKey(b.target, b.driver_spec);
  for (const p of allBounds) {
    if (p.mutates || p.shape_name === b.shape_name) continue;
    if (templateParamsOfSpec(p.driver_spec, p.target).size === 0) continue;
    const ek = effectiveEndpointKey(p.target, p.driver_spec);
    if (!ek.includes("{}")) continue;
    const reStr = "^" + ek.split("{}").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^/?#:]+") + "$";
    if (new RegExp(reStr).test(bKey)) return true;
  }
  return false;
}

export async function bindShape(pointer: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const name = typeof pointer.shape_name === "string" ? pointer.shape_name.trim() : "";
  const ans = typeof pointer.answer_shape === "string" ? pointer.answer_shape.trim() : "";
  const target = typeof pointer.target === "string" ? pointer.target.trim() : "";
  const rawSpec = pointer.driver_spec ?? lastProbedSpec.get(target);
  if (!/^[a-z][A-Za-z0-9_]{2,48}$/.test(name) || RESERVED.has(name)) {
    return { status: 400, body: { error: `invalid or reserved shape_name: ${name}` } };
  }
  if (!ans || !target || typeof rawSpec !== "object" || rawSpec === null || Array.isArray(rawSpec)) {
    return { status: 422, body: { error: "answer_shape, target, and verified driver_spec (or prior target_probe) are required" } };
  }
  const spec = rawSpec as DriverSpec;
  const prev = boundShapes.get(name);
  if (prev && effectiveEndpointKey(prev.target, prev.driver_spec) !== effectiveEndpointKey(target, spec)) {
    const baseCand = candidateNamesFor(target, spec.path_template ?? spec.path).candidate_shape_name;
    let suggested = baseCand !== name && !boundShapes.has(baseCand) ? baseCand : `${baseCand.slice(0, 44)}_op`;
    let n = 2;
    while (boundShapes.has(suggested) || suggested === name) {
      suggested = `${baseCand.slice(0, 44)}_${n++}`;
    }
    return {
      status: 422,
      body: {
        error: `shape_name '${name}' is already bound to a different endpoint (${prev.target}); bind this endpoint under a distinct shape_name such as '${suggested}'`,
        class: "shape_name_collision",
        existing_target: prev.target,
        suggested_shape_name: suggested,
      },
    };
  }
  if (spec.mutates === true && !observedTargets.has(target)) return { status: 422, body: { error: "read-before-mutate: observe target via target_inspect or non-mutating target_probe before binding a mutating shape" } };
  const rawInputSchema = pointer.input_schema && typeof pointer.input_schema === "object" && !Array.isArray(pointer.input_schema)
    ? (pointer.input_schema as Record<string, unknown>) : inferInputSchemaFromSpec(spec, target);
  const inputSchema = widenTemplateParamSchema(rawInputSchema, spec, target);
  if (JSON.stringify(inputSchema).length > 4096) return { status: 400, body: { error: "input_schema exceeds 4096 bytes" } };
  const sample = pointer.sample_args && typeof pointer.sample_args === "object" && !Array.isArray(pointer.sample_args)
    ? (pointer.sample_args as Record<string, unknown>)
    : (lastProbedSampleArgs.get(target) ?? Object.create(null));

  const probe = await executeDriver(target, spec, sample, false);
  if (probe.status !== 200 || probe.body.ok !== true) {
    return { status: 422, body: { error: "shape_bind requires passing target_probe verification", probe: probe.body } };
  }
  const bindSelRef = typeof pointer.selection_ref === "string" && pointer.selection_ref ? pointer.selection_ref : prev?.bind_selection_ref;
  const rawInputRefs = Array.isArray(pointer.input_refs)
    ? pointer.input_refs.filter((x): x is string => typeof x === "string" && x.length > 0)
    : [];
  const inputRefs = [...new Set([...(prev?.input_refs ?? []), ...rawInputRefs])];
  const originSelRef = prev?.origin_selection_ref ?? bindSelRef;
  const originInputRefs = prev?.origin_input_refs ?? (rawInputRefs.length > 0 ? rawInputRefs : undefined);
  const rawOutSchema = pointer.output_schema && typeof pointer.output_schema === "object" && !Array.isArray(pointer.output_schema)
    ? (pointer.output_schema as Record<string, unknown>)
    : probe.body.sample_output !== undefined
      ? inferOutputSchema(probe.body.sample_output)
      : undefined;
  const cleanOutSchema = rawOutSchema ? (sanitizeSchemaForRegistration(rawOutSchema) as Record<string, unknown>) : undefined;
  const outputSchema = cleanOutSchema && JSON.stringify(cleanOutSchema).length <= 4096 ? cleanOutSchema : undefined;
  let consumes: Array<{ shape: string; binds: Record<string, string> }> | undefined;
  if (pointer.consumes !== undefined) {
    if (!Array.isArray(pointer.consumes)) {
      return { status: 422, body: { error: "consumes must be an array of { shape, binds } objects" } };
    }
    consumes = [];
    for (const item of pointer.consumes) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        return { status: 422, body: { error: "each consumes entry must be an object with shape and binds" } };
      }
      const itemObj = item as Record<string, unknown>;
      if (typeof itemObj.shape !== "string" || itemObj.shape.trim().length === 0) {
        return { status: 422, body: { error: "consumes entry shape must be a non-empty string" } };
      }
      if (!itemObj.binds || typeof itemObj.binds !== "object" || Array.isArray(itemObj.binds)) {
        return { status: 422, body: { error: "consumes entry binds must be an object" } };
      }
      const rawBinds = itemObj.binds as Record<string, unknown>;
      const bindsEntries = Object.entries(rawBinds);
      if (bindsEntries.length === 0) {
        return { status: 422, body: { error: "consumes entry binds must be non-empty" } };
      }
      const binds: Record<string, string> = {};
      for (const [k, v] of bindsEntries) {
        if (!k || typeof v !== "string" || v.length === 0) {
          return { status: 422, body: { error: "consumes entry binds must map non-empty string keys to non-empty string values" } };
        }
        binds[k] = v;
      }
      consumes.push({ shape: itemObj.shape.trim(), binds });
    }
    if (consumes.length === 0) consumes = undefined;
  }
  const entry: BoundShape = {
    shape_name: name, answer_shape: ans, target, driver_spec: spec, input_schema: inputSchema,
    ...(outputSchema ? { output_schema: outputSchema } : {}),
    ...(consumes ? { consumes } : {}),
    mutates: spec.mutates === true,
    description: typeof pointer.description === "string" ? stripPlacementAddresses(pointer.description) : `Bound ${name} (-> ${ans})`,
    ...(bindSelRef ? { bind_selection_ref: bindSelRef } : {}),
    ...(inputRefs.length > 0 ? { input_refs: inputRefs } : {}),
    ...(originSelRef ? { origin_selection_ref: originSelRef } : {}),
    ...(originInputRefs ? { origin_input_refs: originInputRefs } : {}),
    ...(prev?.bound_root_id !== undefined ? { bound_root_id: prev.bound_root_id } : {}),
  };
  const written = await writeWalRowWithId({ shape: "boundShape", ...entry, input_refs: inputRefs }, "detector");
  if (written.id) entry.id = written.id;
  boundShapes.set(name, entry);
  if (!entry.mutates) observedTargets.add(target);
  const registered = await registerWithDiscovery();
  return { status: 200, body: { shape: "boundShape", shape_name: name, answer_shape: ans, target, mutates: entry.mutates, registered, ...(outputSchema ? { output_schema: outputSchema } : {}), ...(entry.consumes ? { consumes: entry.consumes } : {}) } };
}

export async function executeBoundShape(name: string, pointer: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const b = boundShapes.get(name);
  if (!b) return { status: 404, body: { error: `unknown bound shape: ${name}` } };
  if (b.mutates && !observedTargets.has(b.target)) {
    return { status: 422, body: { error: `mutating bound shape ${name} requires a prior read or probe observation on ${b.target}`, class: "read_before_mutate" } };
  }
  const args: Record<string, unknown> = Object.create(null);
  for (const [k, v] of Object.entries(pointer)) if (!TRANSPORT_KEYS.has(k)) args[k] = v;
  const res = await executeDriver(b.target, b.driver_spec, args, b.mutates);
  if (res.status !== 200) return res;
  if (!b.mutates) observedTargets.add(b.target);
  return { status: 200, body: { shape: b.answer_shape, ok: true, target: b.target, mutates: b.mutates, data: res.body.sample_output } };
}
