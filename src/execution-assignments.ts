import { createHash, randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Workspace } from "./model";
import { managedTaskBindingSchema, targetSchema } from "./model";
import { pluginError } from "./plugin-error";
import { executionAssignment, workerTurn, type AssignmentInput, type ExecutionAssignment, type WorkerTurn } from "./execution-assignment-model";
import { linkedArchive } from "./archive-model";

type Sdk = BbPluginApi["sdk"];
type Thread = Awaited<ReturnType<Sdk["threads"]["get"]>>;
const prefix = "executionAssignment:";

type Context = Omit<ExecutionAssignment, "assignmentId" | "workerThreadId" | "workerEnvironmentId" | "nodeId" | "turnId">;

function matchesContext(assignment: ExecutionAssignment, context: Context) {
  return assignment.projectId === context.projectId && assignment.environmentId === context.environmentId &&
    assignment.changeId === context.changeId && assignment.storeId === context.storeId &&
    assignment.managedTaskId === context.managedTaskId && assignment.parentThreadId === context.parentThreadId;
}

function isVisibleChild(thread: Pick<Thread, "parentThreadId" | "projectId" | "visibility" | "deletedAt" | "archivedAt">, context: Context) {
  return thread.parentThreadId === context.parentThreadId && thread.projectId === context.projectId &&
    thread.visibility === "visible" && thread.deletedAt === null && thread.archivedAt === null;
}

function assignmentKey(turnId: string) {
  return prefix + createHash("sha256").update(turnId).digest("hex");
}

function metadataRecord(metadata: unknown): Record<string, unknown> {
  return metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata as Record<string, unknown> : {};
}

export function executionAssignments(sdk: Sdk) {
  const writing = new Map<string, Promise<unknown>>();

  async function context(source: Workspace, changeId: string, storeId: Context["storeId"], parentThreadId: string): Promise<Context> {
    const parent = await sdk.threads.get({ threadId: parentThreadId });
    if (parent.projectId !== source.projectId || parent.environmentId !== source.id || parent.deletedAt !== null || parent.archivedAt !== null)
      throw pluginError("error.workerContext");
    const metadata = await sdk.threads.getPluginMetadata({ threadId: parentThreadId });
    const binding = targetSchema.safeParse(metadata);
    if (binding.success && binding.data.environmentId === source.id && (binding.data.storeId ?? null) === storeId &&
        linkedArchive(binding.data, metadataRecord(metadata).archiveLink) === changeId)
      changeId = binding.data.changeId;
    const managed = managedTaskBindingSchema.safeParse(metadataRecord(metadata).managedTask);
    const managedTaskId = binding.success && managed.success && [binding.data, managed.data].every((record) => (
      record.environmentId === source.id && record.changeId === changeId && (record.storeId ?? null) === storeId
    )) ? managed.data.taskId : null;
    return { projectId: source.projectId, environmentId: source.id, changeId, storeId, parentThreadId, managedTaskId };
  }

  async function child(ctx: Context, id: string) {
    const thread = await sdk.threads.get({ threadId: id });
    if (!isVisibleChild(thread, ctx) || !thread.environmentId) throw pluginError("error.workerChild");
    return { ...thread, environmentId: thread.environmentId };
  }

  async function turns(thread: Pick<Thread, "id" | "status">) {
    const events = await sdk.threads.events.list({
      threadId: thread.id, order: "desc", limit: "100", types: ["turn/started", "turn/completed"],
    });
    const result = new Map<string, WorkerTurn>();
    for (const event of events) {
      if (event.scope.kind !== "turn" || result.has(event.scope.turnId)) continue;
      const status = event.type === "turn/completed" ? event.data.status
        : !result.size && thread.status === "active" ? "active" : "unknown";
      const row = workerTurn.safeParse({ id: event.scope.turnId, at: event.createdAt, status });
      if (row.success) result.set(row.data.id, row.data);
    }
    return result;
  }

  async function list(ctx: Context) {
    const children = (await sdk.threads.list({ parentThreadId: ctx.parentThreadId, includeHidden: false, archived: false, limit: 30 }))
      .filter((thread) => isVisibleChild(thread, ctx));
    if (!children.length) return [];
    const { threads } = await sdk.threads.experimental_listPluginMetadata({ threadIds: children.map((thread) => thread.id) });
    return Promise.all(children.map(async (thread) => {
      const metadata = metadataRecord(threads.find((row) => row.threadId === thread.id)?.metadata);
      const records = Object.entries(metadata).flatMap(([key, value]) => {
        if (!key.startsWith(prefix)) return [];
        const parsed = executionAssignment.safeParse(value);
        if (!parsed.success) return [];
        const entry = parsed.data;
        return key === assignmentKey(entry.turnId) && matchesContext(entry, ctx) &&
          entry.workerThreadId === thread.id && entry.workerEnvironmentId === thread.environmentId ? [entry] : [];
      });
      const observations = records.length ? await turns(thread).catch(() => null) : null;
      const environmentId = thread.environmentId;
      const environment = environmentId ? await sdk.environments.get({ environmentId }).catch(() => null) : null;
      return {
        id: thread.id, title: thread.title ?? thread.titleFallback ?? thread.id, status: thread.status,
        providerId: thread.providerId, environment: environment?.branchName ?? environment?.name ?? environmentId,
        assignments: records.map((record) => ({ ...record, turn: observations?.get(record.turnId) ?? null }))
          .sort((a, b) => (b.turn?.at ?? 0) - (a.turn?.at ?? 0)),
      };
    }));
  }

  function assign(ctx: Context, input: AssignmentInput) {
    const key = assignmentKey(input.turnId);
    const lock = `${input.workerThreadId}:${key}`;
    const operation = (writing.get(lock) ?? Promise.resolve()).catch(() => undefined).then(async () => {
      const worker = await child(ctx, input.workerThreadId);
      const metadata = await sdk.threads.getPluginMetadata({ threadId: worker.id });
      const stored = metadataRecord(metadata)[key];
      if (stored !== undefined) {
        const record = executionAssignment.safeParse(stored);
        if (record.success && matchesContext(record.data, ctx) && record.data.nodeId === input.nodeId &&
          record.data.workerThreadId === worker.id && record.data.workerEnvironmentId === worker.environmentId && record.data.turnId === input.turnId)
          return record.data;
        throw pluginError("error.workerConflict");
      }
      if (!(await turns(worker)).has(input.turnId)) throw pluginError("error.workerTurn");
      const assignment: ExecutionAssignment = {
        ...ctx, assignmentId: randomUUID(), nodeId: input.nodeId, turnId: input.turnId,
        workerThreadId: worker.id, workerEnvironmentId: worker.environmentId,
      };
      await sdk.threads.updatePluginMetadata({ threadId: worker.id, set: { [key]: assignment } });
      return assignment;
    });
    writing.set(lock, operation);
    return operation.finally(() => { if (writing.get(lock) === operation) writing.delete(lock); });
  }

  return { context, list, assign, child, turns };
}
