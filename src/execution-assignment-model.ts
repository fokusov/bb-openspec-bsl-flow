import { z } from "zod";
import { targetSchema } from "./model";
import { storeIdSchema } from "./planning-source";

const identity = z.string().min(1).max(250);
export const executionWorkerScope = targetSchema.extend({ parentThreadId: identity });
export const workerTurnInput = executionWorkerScope.extend({ workerThreadId: identity });
export const assignExecutionInput = workerTurnInput.extend({ nodeId: z.string().regex(/^T-\d{3}$/), turnId: identity });

export const executionAssignment = z.object({
  assignmentId: z.string().uuid(),
  projectId: identity,
  environmentId: identity,
  changeId: identity,
  storeId: storeIdSchema.nullable(),
  managedTaskId: z.string().uuid().nullable(),
  parentThreadId: identity,
  workerThreadId: identity,
  workerEnvironmentId: identity,
  nodeId: assignExecutionInput.shape.nodeId,
  turnId: identity,
});
export const workerTurn = z.object({
  id: identity,
  at: z.number(),
  status: z.enum(["active", "completed", "failed", "interrupted", "unknown"]),
});
export const executionWorker = z.object({
  id: identity,
  title: z.string(),
  status: z.string(),
  providerId: z.string(),
  environment: z.string().nullable(),
  assignments: z.array(executionAssignment.extend({ turn: workerTurn.nullable() })),
});

export type AssignmentInput = z.infer<typeof assignExecutionInput>;
export type ExecutionWorkerScope = z.infer<typeof executionWorkerScope>;
export type ExecutionWorker = z.infer<typeof executionWorker>;
export type ExecutionAssignment = z.infer<typeof executionAssignment>;
export type WorkerTurn = z.infer<typeof workerTurn>;
