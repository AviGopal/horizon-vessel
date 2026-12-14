import { DISCOVERY_ENDPOINT, METABOB_API_KEY, VESSEL_ENDPOINT, VESSEL_ID } from "./config";
import { executeDriver, lastProbedSpec, type DriverSpec } from "./probe";

export interface BoundShape {
  id?: string;
  shape_name: string;
  answer_shape: string;
  target: string;
  driver_spec: DriverSpec;
  input_schema: Record<string, unknown>;
  mutates: boolean;
  description: string;
  bind_selection_ref?: string;
  input_refs?: string[];
}

const RESERVED = new Set([
  "target_inspect", "target_probe", "shape_bind", "target_watch",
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

export function buildRegistrationPayload(): Record<string, unknown> {
  const shape_inputs: Record<string, unknown> = {
    target_inspect: {
      type: "object", required: ["target"],
      description: "Inspect an external HTTP URL, TCP endpoint, or CLI binary read-only.",
      properties: { target: { type: "string", minLength: 1 }, kind: { enum: ["http", "cli", "tcp"] }, path: { type: "string" }, args: { type: "array", items: { type: "string" } }, send: { type: "string" } },
    },
    target_probe: {
      type: "object", required: ["target", "driver_spec"], additionalProperties: false,
      description: "Empirically probe a candidate driver_spec against an external target read-only.",
      properties: { target: { type: "string", minLength: 1 }, sample_args: { type: "object" }, driver_spec: {
        type: "object", required: ["kind"], additionalProperties: false,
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
      } },
    },
    shape_bind: {
      type: "object", required: ["shape_name", "answer_shape", "target"], additionalProperties: false,
      description: "Bind a verified external target operation onto discovery-vessel and persist boundShape to WAL (driver_spec optional if target was already probed).",
      properties: { shape_name: { type: "string", minLength: 3 }, answer_shape: { type: "string", minLength: 3 }, target: { type: "string", minLength: 1 }, input_schema: { type: "object" }, sample_args: { type: "object" }, driver_spec: {
        type: "object", required: ["kind"], additionalProperties: false,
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
      } },
    },
    target_watch: {
      type: "object",
      description: "Scan ambient surroundings for unmodeled targets and poll bound read shapes for world drift.",
      properties: { write: { type: "boolean" } },
    },
  };
  const shape_answers: Record<string, string> = {
    target_inspect: "targetDescriptor", target_probe: "probeObservation", shape_bind: "boundShape", target_watch: "watchState",
  };
  const shape_descriptions: Record<string, string> = {
    target_inspect: "Inspect an external HTTP URL, TCP endpoint, or CLI binary read-only.",
    target_probe: "Empirically probe a candidate driver_spec against an external target read-only.",
    shape_bind: "Bind a verified external target operation onto discovery-vessel and persist boundShape to WAL.",
    target_watch: "Scan ambient surroundings for unmodeled targets and poll bound read shapes for world drift.",
  };
  const shape_consumes: Record<string, Array<{ shape: string; binds: Record<string, string> }>> = {};
  for (const b of boundShapes.values()) {
    shape_inputs[b.shape_name] = b.input_schema;
    shape_answers[b.shape_name] = b.answer_shape;
    if (b.description) shape_descriptions[b.shape_name] = b.description;
  }
  return {
    vesselId: VESSEL_ID, vesselName: "horizon-vessel", version: "0.1.0", endpoint: VESSEL_ENDPOINT,
    protocol: "http", shapes: Object.keys(shape_inputs), shape_inputs, shape_answers, shape_descriptions, shape_consumes,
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
      const rowId = typeof raw.id === "string" && raw.id ? raw.id : prev?.id;
      boundShapes.set(raw.shape_name, {
        ...(rowId ? { id: rowId } : {}),
        shape_name: raw.shape_name,
        answer_shape: typeof raw.answer_shape === "string" ? raw.answer_shape : `${raw.shape_name}Result`,
        target: raw.target,
        driver_spec: raw.driver_spec as DriverSpec,
        input_schema: (raw.input_schema && typeof raw.input_schema === "object" ? raw.input_schema : { type: "object", properties: {} }) as Record<string, unknown>,
        mutates: raw.mutates === true,
        description: typeof raw.description === "string" ? raw.description : "",
        ...(selRef ? { bind_selection_ref: selRef } : {}),
        ...(mergedRefs.length > 0 ? { input_refs: mergedRefs } : {}),
      });
      if (raw.mutates !== true) observedTargets.add(raw.target);
    }
  }
  return boundShapes.size;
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
  if (spec.mutates === true && !observedTargets.has(target)) return { status: 422, body: { error: "read-before-mutate: observe target via target_inspect or non-mutating target_probe before binding a mutating shape" } };
  const inputSchema = pointer.input_schema && typeof pointer.input_schema === "object" && !Array.isArray(pointer.input_schema)
    ? (pointer.input_schema as Record<string, unknown>) : { type: "object", properties: {} };
  if (JSON.stringify(inputSchema).length > 4096) return { status: 400, body: { error: "input_schema exceeds 4096 bytes" } };
  const sample = pointer.sample_args && typeof pointer.sample_args === "object" && !Array.isArray(pointer.sample_args)
    ? (pointer.sample_args as Record<string, unknown>) : Object.create(null);

  const probe = await executeDriver(target, spec, sample, false);
  if (probe.status !== 200 || probe.body.ok !== true) {
    return { status: 422, body: { error: "shape_bind requires passing target_probe verification", probe: probe.body } };
  }
  const bindSelRef = typeof pointer.selection_ref === "string" && pointer.selection_ref ? pointer.selection_ref : undefined;
  const inputRefs = Array.isArray(pointer.input_refs)
    ? [...new Set(pointer.input_refs.filter((x): x is string => typeof x === "string" && x.length > 0))]
    : [];
  const entry: BoundShape = {
    shape_name: name, answer_shape: ans, target, driver_spec: spec, input_schema: inputSchema,
    mutates: spec.mutates === true,
    description: typeof pointer.description === "string" ? pointer.description : `Bound ${name} for ${target}`,
    ...(bindSelRef ? { bind_selection_ref: bindSelRef } : {}),
    ...(inputRefs.length > 0 ? { input_refs: inputRefs } : {}),
  };
  const written = await writeWalRowWithId({ shape: "boundShape", ...entry, input_refs: inputRefs }, "detector");
  if (written.id) entry.id = written.id;
  boundShapes.set(name, entry);
  if (!entry.mutates) observedTargets.add(target);
  const registered = await registerWithDiscovery();
  return { status: 200, body: { shape: "boundShape", shape_name: name, answer_shape: ans, target, mutates: entry.mutates, registered } };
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
