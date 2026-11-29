import { specificationInputSchema, specificationCatalogSchema, specificationDocumentSchema } from "./specification-model";
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { archiveNameSchema, archivePreviewSchema, archiveResultSchema } from "./archive-model";
import {
  actionSchema,
  changeSchema,
  environmentSchema,
  executionSchema,
  groupSchema,
  targetSchema,
  threadSchema,
} from "./model";

import { snapshotSchema } from "./host-contract";
import { executionArtifactSchema, executionObservationsSchema, executionPlanSchema } from "./execution-plan-model";
import { assignExecutionInput, executionAssignment, executionWorker, executionWorkerScope, workerTurn, workerTurnInput } from "./execution-assignment-model";
import { liveTags } from "./live-tags";
import {
  sourceSelectionSchema,
  planningSourceSchema,
  planningCatalogSchema,
  storeIdSchema,
} from "./planning-source";
const environmentInput = sourceSelectionSchema.extend({
  environmentId: z.string(),
});
const archiveTarget = targetSchema.extend({ planningRoot: z.string().min(1), changeId: archiveNameSchema });

export const rpcContract = defineRpcContract({
  sources: {
    tags: (input) => (input.threadId ? [liveTags.binding(input.threadId)] : []),
    input: z.object({
      projectId: z.string().optional(),
      threadId: z.string().optional(),
      environmentId: z.string().optional(),
    }),
    output: z.object({
      projects: z.array(z.object({ id: z.string(), name: z.string() })),
      environments: z.array(environmentSchema),
      preferredEnvironmentId: z.string().nullable(),
      preferredChangeId: z.string().nullable(),
      preferredStoreId: storeIdSchema.nullable(),
    }),
  },
  planningSources: {
    input: environmentInput,
    output: planningCatalogSchema,
    tags: (input) => [liveTags.environment(input.environmentId)],
  },
  changes: {
    input: environmentInput,
    output: snapshotSchema.extend({
      source: planningSourceSchema,
      changes: z.array(changeSchema.extend({ threads: z.array(threadSchema) })),
    }),
    tags: (input) => [
      liveTags.environment(input.environmentId),
      liveTags.changes(input.environmentId),
    ],
  },
  specifications: {
    input: environmentInput,
    output: specificationCatalogSchema.extend({ source: planningSourceSchema }),
    tags: input => [liveTags.environment(input.environmentId), liveTags.specifications(input.environmentId)],
  },
  specification: {
    input: environmentInput.extend(specificationInputSchema.shape),
    output: specificationDocumentSchema,
    tags: input => [liveTags.environment(input.environmentId), liveTags.specification(input.environmentId, input.capabilityId)],
  },
  refresh: { input: environmentInput, output: z.null() },
  detail: {
    input: targetSchema,
    tags: (input) => [
      liveTags.environment(input.environmentId),
      liveTags.detail(input.environmentId, input.changeId),
      liveTags.threads(input.environmentId),
    ],
    output: z.object({
      groups: z.array(groupSchema),
      threads: z.array(threadSchema),
      projectTestReport: z.string().optional(),
    }),
  },
  archivePreview: { input: archiveTarget, output: archivePreviewSchema },
  archiveChange: {
    input: archiveTarget.extend(archivePreviewSchema.shape),
    output: archiveResultSchema.extend({ linkFailures: z.number().int().nonnegative(), refreshed: z.boolean() }),
  },
  document: {
    input: targetSchema.extend({ path: z.string().max(1000) }),
    output: z.object({ content: z.string(), absolutePath: z.string() }),
    tags: (input) => [
      liveTags.environment(input.environmentId),
      liveTags.document(input.environmentId, input.path),
    ],
  },
  executionPlan: {
    input: targetSchema,
    output: executionPlanSchema,
    tags: (input) => [
      liveTags.environment(input.environmentId),
      liveTags.document(input.environmentId, `changes/${input.changeId}/execution.yaml`),
      liveTags.document(input.environmentId, `changes/${input.changeId}/verification.yaml`),
    ],
  },
  executionObservations: {
    input: targetSchema,
    output: executionObservationsSchema,
    tags: (input) => [
      liveTags.environment(input.environmentId),
      liveTags.executionObservations(input.environmentId, input.changeId),
    ],
  },
  executionArtifact: {
    input: targetSchema.extend({ artifact: executionArtifactSchema }),
    output: z.string().nullable(),
  },
  executionWorkers: {
    input: executionWorkerScope,
    output: z.array(executionWorker),
    tags: (input) => [liveTags.workers(input.parentThreadId), liveTags.binding(input.parentThreadId)],
  },
  executionWorkerTurns: { input: workerTurnInput, output: z.array(workerTurn) },
  assignExecution: { input: assignExecutionInput, output: executionAssignment },
  launchDefaults: {
    input: z.object({ environmentId: z.string() }),
    output: executionSchema.nullable(),
  },
  launch: {
    input: targetSchema.extend({
      action: actionSchema,
      prompt: z.string().trim().min(1).max(32000),
      execution: executionSchema.nullable(),
    }),
    output: z.object({ threadId: z.string() }),
  },
  threadChoices: {
    input: z.object({ environmentId: z.string() }),
    output: z.array(
      threadSchema.extend({
        changeId: z.string().nullable(),
        storeId: storeIdSchema.nullable(),
      }),
    ),
  },
  attach: {
    input: targetSchema.extend({
      threadId: z.string(),
      managedTaskId: z.string().uuid().optional(),
    }),
    output: z.object({ ok: z.literal(true) }),
  },
});
