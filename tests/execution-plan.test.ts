import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { parseCriteria, parseExecutionPlan, readExecutionPlan } from "../src/execution-plan";

const fixture = `schema_version: 1
tasks:
  - {id: T-001, goal: Исходные строки, depends_on: []}
  - {id: T-002, goal: Итоги, depends_on: []}
  - {id: T-003, goal: Интеграция, depends_on: [T-001, T-002]}
`;

test("reads both predecessors and rejects cycles, broken references and invalid YAML", () => {
  const result = parseExecutionPlan(fixture);
  assert.equal(result.status, "ready");
  assert.deepEqual(result.tasks[2]?.depends_on, ["T-001", "T-002"]);
  assert.deepEqual(parseExecutionPlan(fixture.replace("depends_on: []", "depends_on: [T-003]")), { status: "invalid", reason: "cycle" });
  for (const invalid of [fixture.replace("[T-001, T-002]", "[T-999]"), fixture.replace("[T-001, T-002]", "[T-001, T-001]")]) {
    assert.deepEqual(parseExecutionPlan(invalid), { status: "invalid", reason: "references" });
  }
  assert.deepEqual(parseExecutionPlan(fixture.replace("schema_version: 1", "schema_version: 9")), { status: "invalid", reason: "format" });
  assert.deepEqual(parseExecutionPlan("tasks: ["), { status: "invalid", reason: "format" });
});

test("keeps the planning root and worktree policy separate", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "openspec-plan-"));
  try {
    const a = path.join(root, "a");
    const b = path.join(root, "b");
    const change = path.join(a, "openspec", "changes", "sample");
    await mkdir(change, { recursive: true });
    await mkdir(b);
    await writeFile(path.join(change, "execution.yaml"), fixture);
    assert.equal((await readExecutionPlan(a, b, "sample"))?.status, "ready");
    assert.deepEqual(await readExecutionPlan(b, b, "sample"), { status: "missing" });
    await writeFile(path.join(b, "bsl-flow.yaml"), "workflow:\n  enabled: false\n");
    assert.equal(await readExecutionPlan(a, b, "sample"), null);
    assert.equal((await readExecutionPlan(a, a, "sample"))?.status, "ready");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("projects observable criteria without accepting duplicate IDs or nested expectations", () => {
  const check = "  - {id: V-001, requirement: R-001, type: scenario, expect: {count: 0, allowed: false}}\n";
  const header = "schema_version: 1\nchecks:\n";
  assert.deepEqual(parseCriteria(header + check), [{
    id: "V-001", requirement: "R-001", type: "scenario", expect: { count: "0", allowed: "false" },
  }]);
  assert.equal(parseCriteria(header + check + check), undefined);
  assert.equal(parseCriteria(header + check.replace("count: 0", "count: [0]")), undefined);
  assert.equal(parseCriteria(header + check.replace("count: 0, allowed: false", "")), undefined);
});

test("rejects an OpenSpec junction outside the chosen planning root", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "openspec-plan-scope-"));
  try {
    const source = path.join(root, "source");
    const outside = path.join(root, "outside");
    const change = path.join(outside, "changes", "sample");
    await mkdir(source);
    await mkdir(change, { recursive: true });
    await writeFile(path.join(change, "execution.yaml"), fixture);
    await symlink(outside, path.join(source, "openspec"), "junction");
    assert.deepEqual(await readExecutionPlan(source, source, "sample"), { status: "invalid", reason: "unreadable" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
