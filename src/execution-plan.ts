import path from "node:path";
import { parseDocument } from "yaml";
import { z } from "zod";
import { executionEnabled, readScopedFile } from "./bsl-flow";
import { changeRelative } from "./change-paths";
import { criterionSchema, executionPlanTasksSchema, type ExecutionPlan } from "./execution-plan-model";

const planFile = z.object({ schema_version: z.literal(1), tasks: executionPlanTasksSchema });
const criterionFile = z.object({
  schema_version: z.literal(1),
  checks: z.array(z.object({
    ...criterionSchema.shape,
    expect: z.record(z.string().min(1).max(200), z.union([z.string(), z.number(), z.boolean()]))
      .transform((fields) => Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, String(value)]))),
  }).pipe(criterionSchema)).min(1).max(200),
});

function parseYaml(content: string): unknown {
  const document = parseDocument(content);
  if (document.errors.length || document.warnings.length) throw new Error("Invalid YAML");
  return document.toJS({ maxAliasCount: 0 });
}

export function parseExecutionPlan(content: string): NonNullable<ExecutionPlan> {
  let value: unknown;
  try {
    value = parseYaml(content);
  } catch {
    return { status: "invalid", reason: "format" };
  }
  const parsed = planFile.safeParse(value);
  if (!parsed.success) return { status: "invalid", reason: "format" };

  const { tasks } = parsed.data;
  const dependents = new Map(tasks.map(({ id }) => [id, [] as string[]]));
  const remaining = new Map(tasks.map(({ id, depends_on }) => [id, depends_on.length]));
  if (dependents.size !== tasks.length || tasks.reduce((sum, task) => sum + task.depends_on.length, 0) > 2000) {
    return { status: "invalid", reason: "references" };
  }
  for (const { id, depends_on } of tasks) {
    if (new Set(depends_on).size !== depends_on.length) return { status: "invalid", reason: "references" };
    for (const dependency of depends_on) {
      const consumers = dependents.get(dependency);
      if (!consumers) return { status: "invalid", reason: "references" };
      consumers.push(id);
    }
  }
  const ready = tasks.filter(({ depends_on }) => !depends_on.length).map(({ id }) => id);
  for (const id of ready) {
    for (const consumer of dependents.get(id)!) {
      const count = remaining.get(consumer)! - 1;
      remaining.set(consumer, count);
      if (!count) ready.push(consumer);
    }
  }
  return ready.length === tasks.length ? { status: "ready", tasks } : { status: "invalid", reason: "cycle" };
}

export function parseCriteria(content: string) {
  try {
    const { checks } = criterionFile.parse(parseYaml(content));
    if (new Set(checks.map(({ id }) => id)).size === checks.length) return checks;
  } catch {
    // The plan remains readable if the optional criteria file is invalid.
  }
}

export async function readExecutionPlan(planningRoot: string, worktree: string, changeId: string): Promise<ExecutionPlan> {
  const relative = `${changeRelative(changeId)}/execution.yaml`;
  if (!(await executionEnabled(worktree))) return null;
  try {
    const bytes = await readScopedFile(path.join(planningRoot, "openspec"), relative, planningRoot);
    const plan = parseExecutionPlan(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (plan.status !== "ready" || !plan.tasks.some(({ verify }) => verify?.length)) return plan;
    const criteria = await readScopedFile(path.join(planningRoot, "openspec"), `${changeRelative(changeId)}/verification.yaml`, planningRoot)
      .then((file) => parseCriteria(file.toString("utf8")), () => undefined);
    return criteria ? { ...plan, criteria } : plan;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? { status: "missing" } : { status: "invalid", reason: "unreadable" };
  }
}
