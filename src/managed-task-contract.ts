import { z } from "zod";

export const managedTaskIdSchema = z.string().uuid();
export const managedRouteSchema = z.array(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/)).min(1).max(20)
  .refine((stages) => new Set(stages).size === stages.length);
const routeEnvelopeSchema = z.object({
  task_id: managedTaskIdSchema,
  revision: z.number().int().positive(),
  route: managedRouteSchema,
});
const statusEnvelopeSchema = z.object({
  schema_version: z.literal(1),
  task_id: managedTaskIdSchema,
  revision: z.number().int().nonnegative().nullable(),
  status: z.enum([
    "ready",
    "running",
    "needs_input",
    "blocked",
    "failed",
    "completed",
    "cancelled",
  ]),
  stage: z.string().nullable(),
  next_stage: z.string().nullable().optional(),
  next_action: z.string(),
  blockers: z.array(z.string()),
  evidence_refs: z.array(z.string()),
  worker_path: z.string().optional(),
  acceptance: z.unknown().nullable().optional(),
  unresolved_effect: z.unknown().nullable().optional(),
});
const evidenceSchema = z.object({
  attempt_id: managedTaskIdSchema,
  stage: z.string(),
  outcome: z.string(),
  fresh: z.boolean(),
});
export const managedTaskReceiptSchema = z.object({
  name: z.literal("result.json"),
  path: z.string(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i),
});
const contextEnvelopeSchema = z.object({
  schema_version: z.literal(1),
  task_id: managedTaskIdSchema,
  revision: z.number().int().positive(),
  generated_from: z.object({ adr_index_sha256: z.string().optional() }).optional(),
  evidence: z.array(evidenceSchema),
  last_attempt: z.object({
    attempt_id: managedTaskIdSchema,
    receipts: z.array(z.unknown()),
  }).nullish(),
});
export const managedTaskEnvelopeSchema = statusEnvelopeSchema.extend({
  route: managedRouteSchema.optional(),
  history: z.object({
    attempts: z.array(evidenceSchema),
    result: z.object({
      attemptId: managedTaskIdSchema,
      file: managedTaskReceiptSchema,
    }).nullable(),
  }).nullish(),
});
export type ManagedTaskEnvelope = z.infer<typeof managedTaskEnvelopeSchema>;

export function parseManagedRoute(stdout: string, status: ManagedTaskEnvelope) {
  const envelope = routeEnvelopeSchema.parse(JSON.parse(stdout));
  if (envelope.task_id.toLowerCase() !== status.task_id.toLowerCase() || envelope.revision !== status.revision)
    throw new Error("BSL Flow route does not match the observed task revision.");
  return envelope.route;
}

export function parseManagedTaskEnvelope(stdout: string, taskId: string) {
  managedTaskIdSchema.parse(taskId);
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch (cause) {
    throw new Error("BSL Flow Status returned invalid JSON.", { cause });
  }
  const envelope = statusEnvelopeSchema.parse(json);
  if (envelope.task_id.toLowerCase() !== taskId.toLowerCase())
    throw new Error("BSL Flow Status returned a different task ID.");
  return envelope;
}

export function parseManagedTaskHistory(stdout: string, status: ManagedTaskEnvelope) {
  const context = contextEnvelopeSchema.parse(JSON.parse(stdout));
  if (context.task_id.toLowerCase() !== status.task_id.toLowerCase() || context.revision !== status.revision)
    throw new Error("BSL Flow Context does not match the observed task revision.");
  if (context.generated_from?.adr_index_sha256 === "error")
    throw new Error("BSL Flow Context returned a read error.");
  const refs = new Set(status.evidence_refs.map((id) => id.toLowerCase()));
  const attempts = context.evidence.filter(({ attempt_id }) => refs.has(attempt_id.toLowerCase()));
  const last = context.last_attempt;
  const result = last && attempts.some(({ attempt_id }) => attempt_id === last.attempt_id)
    ? last.receipts.map((item) => managedTaskReceiptSchema.safeParse(item)).find((item) => item.success)
    : undefined;
  return {
    attempts,
    result: last && result?.success ? { attemptId: last.attempt_id, file: result.data } : null,
  };
}
