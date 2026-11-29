import assert from "node:assert/strict";
import test from "node:test";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { executionAssignments } from "../src/execution-assignments";
import type { ExecutionAssignment } from "../src/execution-assignment-model";

test("stores one assignment per actual child turn and retains retries independently", async () => {
  const parent = makeThreadResponse({ id: "parent", projectId: "project", environmentId: "main" });
  const worker = makeThreadResponse({ id: "worker", parentThreadId: parent.id, projectId: "project", environmentId: "child", visibility: "visible", status: "active" });
  const hidden = makeThreadResponse({ ...worker, id: "hidden", visibility: "hidden" });
  const { bb, harness } = createFakePluginHost();
  const metadata: Record<string, ExecutionAssignment> = {};
  harness.sdk.stub("threads.get", async ({ threadId }) => [parent, worker, hidden].find(({ id }) => id === threadId)!);
  harness.sdk.stub("threads.list", async () => [worker, hidden]);
  harness.sdk.stub("environments.get", async () => { throw new Error("Environment details unavailable"); });
  harness.sdk.stub("threads.getPluginMetadata", async ({ threadId }) => threadId === worker.id ? metadata : {});
  harness.sdk.stub("threads.experimental_listPluginMetadata", async () => ({ threads: [{ threadId: worker.id, metadata }] }));
  harness.sdk.stub("threads.updatePluginMetadata", async ({ set }) => {
    Object.assign(metadata, set);
    return metadata;
  });
  harness.sdk.stub("threads.events.list", async () => [
    { id: "event-2", seq: 2, threadId: worker.id, createdAt: 200, type: "turn/started", scope: { kind: "turn", turnId: "turn-2" }, data: { providerThreadId: "p" } },
    { id: "event-1", seq: 1, threadId: worker.id, createdAt: 100, type: "turn/completed", scope: { kind: "turn", turnId: "turn-1" }, data: { status: "completed", providerThreadId: "p" } },
  ]);
  const service = executionAssignments(bb.sdk);
  const source = { id: "main", projectId: "project", hostId: "host", name: "main", path: "/main" };
  const context = await service.context(source, "sample", null, "parent");
  const input = { ...context, nodeId: "T-003", workerThreadId: "worker", turnId: "turn-1" };
  try {
    const [first, repeated] = await Promise.all([service.assign(context, input), service.assign(context, input)]);
    assert.equal(first.assignmentId, repeated.assignmentId);
    await assert.rejects(service.assign(context, { ...input, nodeId: "T-002" }), /already has an assignment/);
    await assert.rejects(service.assign(context, { ...input, turnId: "unknown" }), /could not be confirmed/);
    await assert.rejects(service.assign(context, { ...input, workerThreadId: "hidden" }), /visible child/);
    const second = await service.assign(context, { ...input, turnId: "turn-2" });
    assert.notEqual(second.assignmentId, first.assignmentId);
    const [shown] = await service.list(context);
    assert.equal(shown?.environment, "child");
    assert.deepEqual(shown?.assignments.map((assignment) => [assignment.turnId, assignment.turn?.status]), [
      ["turn-2", "active"], ["turn-1", "completed"],
    ]);
    const [different] = await service.list({ ...context, changeId: "other" });
    assert.equal(different?.assignments.length, 0);
  } finally {
    await harness.lifecycle.dispose();
  }
});
