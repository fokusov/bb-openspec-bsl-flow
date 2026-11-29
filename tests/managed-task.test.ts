import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import {
  isPathWithin,
  managedTaskInvocation,
  verifyManagedResult,
} from "../src/managed-task.ts";
import {
  parseManagedTaskEnvelope,
  parseManagedTaskHistory,
  parseManagedRoute,
} from "../src/managed-task-contract.ts";
import { managedRouteView } from "../src/managed-route-model";

const taskId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const attemptId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

test("uses the controller route for the exact revision and keeps off-route attempts separate", () => {
  const status = parseManagedTaskEnvelope(JSON.stringify({
    schema_version: 1, task_id: taskId, revision: 3, status: "ready",
    stage: "verify", next_stage: "diagnose", next_action: "dispatch", blockers: [], evidence_refs: [attemptId],
  }), taskId);
  const envelope = { task_id: taskId, revision: 3, route: ["inspect", "implement", "verify", "acceptance"] };
  const route = parseManagedRoute(JSON.stringify(envelope), status);
  assert.throws(() => parseManagedRoute(JSON.stringify({ ...envelope, revision: 4 }), status), /revision/);
  assert.throws(() => parseManagedRoute(JSON.stringify({ ...envelope, route: ["inspect", "inspect"] }), status));
  const attempt = { attempt_id: attemptId, stage: "verify", outcome: "FAIL", fresh: true };
  const history = { attempts: [attempt], result: null };
  const complete = managedRouteView({ ...status, route, history });
  assert.deepEqual(complete.stages.map(({ id }) => id), [...route, "diagnose"]);
  assert.deepEqual(complete.transitions.at(-1), { source: "verify", target: "acceptance" });
  assert.equal(complete.stages.at(-1)?.extra, true);
  assert.deepEqual(complete.stages[2]?.latest, attempt);
  const partial = managedRouteView({ ...status, history: null });
  assert.deepEqual(partial.stages.map(({ id }) => id), ["verify", "diagnose"]);
  assert.deepEqual(partial.transitions, []);
});

test("projects only confirmed attempts and public result receipts from the same task revision", () => {
  const status = parseManagedTaskEnvelope(JSON.stringify({
    schema_version: 1, task_id: taskId, revision: 3, status: "needs_input",
    stage: "inspect", next_action: "needs_input", blockers: ["Question"], evidence_refs: [attemptId],
  }), taskId);
  const attempt = { attempt_id: attemptId, stage: "inspect", outcome: "NEEDS_INPUT", fresh: true };
  const result = { name: "result.json", path: "C:/pilot/.bsl-flow/tasks/result.json", sha256: "f".repeat(64) };
  const context = {
    schema_version: 1, task_id: taskId, revision: 3,
    evidence: [attempt, { ...attempt, attempt_id: taskId }],
    last_attempt: {
      attempt_id: attemptId,
      receipts: [{ ...result, name: "raw/worker/model-result.json" }, result],
    },
    question: "Private context that is not projected",
  };
  assert.deepEqual(parseManagedTaskHistory(JSON.stringify(context), status), {
    attempts: [attempt], result: { attemptId, file: result },
  });
  assert.throws(() => parseManagedTaskHistory(JSON.stringify({ ...context, revision: 4 }), status), /revision/);
  assert.throws(() => parseManagedTaskHistory(JSON.stringify({ ...context, task_id: attemptId }), status), /revision/);
  assert.throws(() => parseManagedTaskHistory(JSON.stringify({
    ...context, generated_from: { adr_index_sha256: "error" },
  }), status), /read error/);
});

test("validates the exact receipt path and bytes before offering a link", async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), "bsl-flow-receipt-"));
  try {
    const dir = path.join(workspace, ".bsl-flow", "tasks", taskId, "attempts", attemptId);
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, "result.json");
    const content = '{"outcome":"PASS"}';
    await writeFile(file, content);
    const data = { attemptId, file: {
      name: "result.json" as const, path: file, sha256: createHash("sha256").update(content).digest("hex"),
    } };
    assert.ok(await verifyManagedResult(workspace, taskId, data));
    assert.equal(await verifyManagedResult(workspace, attemptId, data), null);
    await writeFile(file, "{}");
    assert.equal(await verifyManagedResult(workspace, taskId, data), null);
  } finally {
    await rm(workspace, { force: true, recursive: true });
  }
});

test("parses the public read-only Status envelope, including missing-task blockers", () => {
  const envelope = parseManagedTaskEnvelope(
    JSON.stringify({
      schema_version: 1,
      task_id: taskId,
      revision: null,
      status: "blocked",
      stage: null,
      next_action: "inspect_blocker",
      blockers: ["BF_INVALID: task does not exist."],
      evidence_refs: [],
    }),
    taskId,
  );
  assert.equal(envelope.status, "blocked");
  assert.deepEqual(envelope.blockers, ["BF_INVALID: task does not exist."]);
  assert.equal(envelope.next_stage, undefined);
  assert.equal(
    parseManagedTaskEnvelope(
      JSON.stringify({
        schema_version: 1,
        task_id: taskId,
        revision: 1,
        status: "ready",
        stage: "inspect",
        next_action: "review_request",
        blockers: [],
        evidence_refs: [],
      }),
      taskId.toUpperCase(),
    ).task_id,
    taskId,
  );
});

test("Status invocation binds only the selected absolute worktree and exact UUID", () => {
  const projectPath = path.join(tmpdir(), "worktree with spaces");
  const controllerScript = path.join(
    tmpdir(),
    "installed-skills",
    "1c-task",
    "scripts",
    "Invoke-BSLFlowTask.ps1",
  );
  for (const action of ["Status", "Context"] as const) {
    const { args, env } = managedTaskInvocation(action, projectPath, taskId, controllerScript);
    assert.equal(env.BB_OPENSPEC_CONTROLLER, controllerScript);
    assert.equal(env.BB_OPENSPEC_WORKTREE, projectPath);
    assert.equal(env.BB_OPENSPEC_TASK, taskId);
    assert.equal(env.BB_OPENSPEC_ACTION, action);
    assert.ok(!args.join(" ").includes(projectPath));
    assert.match(args.at(-1) ?? "", /OutputEncoding.+UTF8Encoding/);
  }
  assert.throws(
    () => managedTaskInvocation("Status", projectPath, "not-a-uuid", controllerScript),
  );
  assert.throws(
    () => managedTaskInvocation("Status", "relative-project", taskId, controllerScript),
    /absolute project path/,
  );
});

test("controller path boundary accepts installed Core and rejects checkout paths", () => {
  const project = path.join(tmpdir(), "worktree");
  assert.equal(isPathWithin(project, path.join(project, ".git", "hooks")), true);
  assert.equal(isPathWithin(project, path.join(tmpdir(), "skills", "controller.ps1")), false);
  assert.equal(isPathWithin(project, `${project}-other${path.sep}controller.ps1`), false);
});

test("rejects an envelope for a different UUID", () => {
  assert.throws(
    () =>
      parseManagedTaskEnvelope(
        JSON.stringify({
          schema_version: 1,
          task_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
          revision: 2,
          status: "running",
          stage: "verify",
          next_stage: "acceptance",
          next_action: "complete_verification",
          blockers: [],
          evidence_refs: [],
        }),
        taskId,
      ),
    /different task ID/,
  );
});
