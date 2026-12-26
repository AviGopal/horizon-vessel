// SPDX-License-Identifier: MIT
import { expect, test } from "bun:test";
import { candidateNamesFor } from "../src/inspect";
import { executeDriver } from "../src/probe";

test("[MUST-FAIL] candidateNamesFor incorporates non-placeholder CLI subcommands and flags to prevent collisions", async () => {
  const target = "/usr/bin/mycli";

  const base = candidateNamesFor(target);
  const help = candidateNamesFor(target, undefined, ["--help"]);
  expect(help.candidate_shape_name).toBe(base.candidate_shape_name);
  expect(help.candidate_answer_shape).toBe(base.candidate_answer_shape);

  const status = candidateNamesFor(target, undefined, ["status"]);
  const list = candidateNamesFor(target, undefined, ["list", "--all"]);
  const getItem = candidateNamesFor(target, undefined, ["item", "get", "{{id}}"]);

  expect(status.candidate_shape_name).not.toBe(base.candidate_shape_name);
  expect(list.candidate_shape_name).not.toBe(base.candidate_shape_name);
  expect(status.candidate_shape_name).not.toBe(list.candidate_shape_name);

  expect(status.candidate_shape_name).toContain("status");
  expect(list.candidate_shape_name).toContain("list");
  expect(list.candidate_shape_name).toContain("all");
  expect(getItem.candidate_shape_name).toContain("item");
  expect(getItem.candidate_shape_name).toContain("get");
  expect(getItem.candidate_shape_name).not.toContain("id");
  expect(status.candidate_answer_shape).toBe(`${status.candidate_shape_name}Out`);

  // Verify executeDriver returns distinct candidate names for distinct CLI commands on the same binary
  const probeStatus = await executeDriver(target, { kind: "cli", mutates: true, args: ["status"] }, {}, false);
  const probeList = await executeDriver(target, { kind: "cli", mutates: true, argv_template: ["list", "--all"] }, {}, false);
  const probeHelp = await executeDriver(target, { kind: "cli", mutates: true, args: ["--help"] }, {}, false);

  expect(probeStatus.body.candidate_shape_name).toBe(status.candidate_shape_name);
  expect(probeList.body.candidate_shape_name).toBe(list.candidate_shape_name);
  expect(probeHelp.body.candidate_shape_name).toBe(base.candidate_shape_name);
  expect(probeStatus.body.candidate_shape_name).not.toBe(probeList.body.candidate_shape_name);
});
