import { z } from "zod";
import { managedTaskIdSchema } from "./managed-task-contract";

export const executionTaskId = z.string().regex(/^T-[0-9]{3}$/);
export const criterionId = z.string().regex(/^V-[0-9]{3}$/);
export const criterionResultsSchema = z.array(z.object({ id: criterionId, result: z.string().max(4000) })).max(200);
export const executionArtifactSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("verification") }),
  z.object({ kind: z.literal("evidence"), nodeId: executionTaskId }),
  z.object({
    kind: z.literal("managedResult"), taskId: managedTaskIdSchema, attemptId: managedTaskIdSchema,
    sha256: z.string().regex(/^[a-f\d]{64}$/i),
  }),
]);
export type ExecutionArtifact = z.infer<typeof executionArtifactSchema>;
export const criterionSchema = z.object({
  id: criterionId,
  requirement: z.string().regex(/^R-[0-9]{3}$/),
  type: z.enum(["scenario", "regression", "static", "integration"]),
  expect: z.record(z.string().min(1).max(200), z.string().trim().min(1).max(4000)),
}).refine(({ expect }) => Object.keys(expect).length > 0 && Object.keys(expect).length <= 32);
export const executionPlanTasksSchema = z.array(z.object({
  id: executionTaskId,
  goal: z.string().trim().min(1).max(4000),
  depends_on: z.array(executionTaskId).max(200),
  verify: z.array(criterionId).max(200).optional(),
})).min(1).max(200);

export const executionPlanSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("missing") }),
  z.object({ status: z.literal("invalid"), reason: z.enum(["format", "references", "cycle", "unreadable"]) }),
  z.object({
    status: z.literal("ready"), tasks: executionPlanTasksSchema,
    criteria: z.array(criterionSchema).max(200).optional(),
  }),
]).nullable();
export type ExecutionPlan = z.infer<typeof executionPlanSchema>;
export type ExecutionPlanTask = z.infer<typeof executionPlanTasksSchema>[number];

export const runtimeStates = z.enum(["pending", "running", "done", "blocked"]);
export const verificationVerdicts = z.enum(["PASS", "PASS_WITH_LIMITATIONS", "FAIL", "BLOCKED"]);
const taskEvidence = z.object({
  id: executionTaskId,
  status: runtimeStates,
  reason: z.string().max(4000),
  verify: criterionResultsSchema.optional(),
  absolutePath: z.string(),
});
export const executionObservationsSchema = z.object({
  observedAt: z.number().int().nonnegative().optional(),
  evidence: z.array(taskEvidence),
  evidenceConflict: z.boolean(),
  verification: z.object({
    state: z.enum(["current", "stale", "revision-missing", "unconfirmed"]),
    verdict: verificationVerdicts.nullable(),
    absolutePath: z.string(),
  }).nullable(),
}).nullable();
export type ExecutionObservations = NonNullable<z.infer<typeof executionObservationsSchema>>;
