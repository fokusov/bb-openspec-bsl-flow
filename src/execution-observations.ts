import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { readScopedArtifact } from "./bsl-flow";
import { changeRelative } from "./change-paths";
import { criterionResultsSchema, executionTaskId, runtimeStates, verificationVerdicts, type ExecutionArtifact, type ExecutionObservations } from "./execution-plan-model";
import { readExecutionPlan } from "./execution-plan";
import { storeIdSchema } from "./planning-source";

const exec = promisify(execFile);
const evidenceFile = z.object({
  schema_version: z.literal(1),
  id: executionTaskId,
  status: runtimeStates,
  reason: z.string().trim().max(4000),
  verify: criterionResultsSchema.optional().catch(undefined),
});
const stateFile = z.object({
  schema_version: z.literal(1),
  source: z.literal("evidence"),
  tasks: z.record(executionTaskId, z.object({ status: runtimeStates, reason: z.string().max(4000) })),
});

function json(bytes: Buffer) {
  try {
    return JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, "")) as unknown;
  } catch {
    return null;
  }
}

const verdictHeading = /^#{1,6}\s+(?:вердикт|verdict)\s*#*$/i;
const verdictLabel = /^(?:[-*]\s+)?(?:вердикт|verdict|техническая приёмка)\s*(?::|[—–])\s*/i;
const verdictToken = /^`?([A-Z_]+)`?(?=$|[.\s:—–])/;
const inlineRevision = /(?:^|^\.\s+)(?:ревизия|revision)\s+`([a-f\d]{40}|[a-f\d]{64})`(?:[.,\s]|$)/i;
const verifiedRevision = /^(?:проверенная ревизия|verified revision):\s*`([a-f\d]{40}|[a-f\d]{64})`\.?$/i;

export function readVerificationDecision(markdown: string) {
  let fence: string | undefined;
  const lines = markdown.replace(/^\uFEFF/, "").split(/\r?\n/).flatMap((raw) => {
    const marker = raw.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (marker && marker[1]!.startsWith(fence) && !marker[2]!.trim()) fence = undefined;
      return [];
    }
    if (marker) {
      fence = marker[1];
      return [];
    }
    return raw.trim() && !/^(?: {4}|\t)/.test(raw) ? [raw.trim()] : [];
  });
  const first = lines.findIndex((line) => !/^#{1,6}\s/.test(line));
  const verdicts = new Set<z.infer<typeof verificationVerdicts>>();
  const revisions = new Set<string>();
  for (const [index, line] of lines.entries()) {
    const plain = line.replaceAll("**", "");
    const label = plain.match(verdictLabel);
    const inVerdictSection = verdictHeading.test(lines[index - 1] ?? "");
    const compactSummary = index === first && /^\*\*[A-Z_]+\.?\*\*(?:\s|$)/.test(line);
    if (!label && !inVerdictSection && !compactSummary) continue;
    const value = plain.slice(label?.[0].length ?? 0);
    const token = value.match(verdictToken);
    const parsed = verificationVerdicts.safeParse(token?.[1]);
    if (!token || !parsed.success) continue;
    verdicts.add(parsed.data);
    const inline = value.slice(token[0].length).trim().match(inlineRevision)?.[1];
    const next = lines[index + 1]?.replaceAll("**", "").match(verifiedRevision)?.[1];
    if (inline) revisions.add(inline.toLowerCase());
    if (next) revisions.add(next.toLowerCase());
  }
  if (verdicts.size !== 1) return null;
  return {
    verdict: [...verdicts][0]!,
    revision: revisions.size === 1 ? [...revisions][0]! : null,
  };
}

async function verificationFreshness(worktree: string, revision: string) {
  const git = async (...args: string[]) => (await exec("git", [
    "--no-optional-locks", "-c", "core.fsmonitor=false", ...args,
  ], { cwd: worktree, windowsHide: true, timeout: 4000, maxBuffer: 128 * 1024 })).stdout.trim();
  try {
    if (await git("rev-parse", "--show-prefix")) return "unconfirmed";
    if (await git("rev-parse", "--verify", "HEAD") !== revision) return "stale";
    const dirty = await git("status", "--porcelain=v1", "--untracked-files=normal", "--", ".",
      ":(exclude,top)openspec", ":(exclude,top).bsl-flow/openspec-stores");
    if (dirty || await git("rev-parse", "--verify", "HEAD") !== revision) return "stale";
    return "current";
  } catch {
    return "unconfirmed";
  }
}

async function observationReader(worktree: string, changeId: string, storeId?: string | null) {
  const runtimeDirectory = storeId
    ? path.join(".bsl-flow", "openspec-stores", storeIdSchema.parse(storeId))
    : "openspec";
  const changeRoot = path.join(await realpath(worktree), runtimeDirectory, changeRelative(changeId));
  // A link to a different store or checkout must not relabel its observations.
  const physicalRoot = await realpath(changeRoot).catch(() => null);
  if (!physicalRoot || path.relative(changeRoot, physicalRoot)) return null;
  return (name: string) => readScopedArtifact(changeRoot, name, worktree)
    .then((file) => path.relative(path.join(changeRoot, name), file.absolutePath) ? null : file)
    .catch(() => null);
}

export async function resolveExecutionArtifact(
  planningRoot: string, worktree: string, changeId: string, storeId: string | null,
  artifact: Exclude<ExecutionArtifact, { kind: "managedResult" }>,
) {
  const plan = await readExecutionPlan(planningRoot, worktree, changeId);
  if (plan === null || (artifact.kind === "evidence" &&
      (plan.status !== "ready" || !plan.tasks.some(({ id }) => id === artifact.nodeId)))) return null;
  const read = await observationReader(worktree, changeId, storeId);
  const file = await read?.(artifact.kind === "verification" ? "verification.md" : `evidence/${artifact.nodeId}.json`);
  return file?.absolutePath ?? null;
}

export async function readExecutionObservations(
  planningRoot: string, worktree: string, changeId: string, storeId?: string | null,
): Promise<ExecutionObservations | null> {
  const plan = await readExecutionPlan(planningRoot, worktree, changeId);
  if (plan === null) return null;
  const read = await observationReader(worktree, changeId, storeId);
  if (!read) return { observedAt: Date.now(), evidence: [], evidenceConflict: false, verification: null };
  const [report, state, ...records] = await Promise.all([
    read("verification.md"),
    plan.status === "ready" ? read("state.json") : null,
    ...(plan.status === "ready" ? plan.tasks.map(async ({ id }) => {
      const file = await read(`evidence/${id}.json`);
      if (!file) return null;
      const parsed = evidenceFile.safeParse(json(file.bytes));
      if (!parsed.success || parsed.data.id !== id ||
          (parsed.data.status === "blocked" && !parsed.data.reason)) return null;
      return { ...parsed.data, absolutePath: file.absolutePath };
    }) : []),
  ]);
  const projection = state && stateFile.safeParse(json(state.bytes));
  const evidence = records.flatMap((record) => record ? [record] : []);
  const indexed = new Map(evidence.map((record) => [record.id, record]));
  const evidenceConflict = !!projection && (!projection.success || (plan.status === "ready" &&
    (Object.keys(projection.data.tasks).length !== plan.tasks.length || plan.tasks.some(({ id }) => {
      const projected = projection.data.tasks[id];
      const record = indexed.get(id);
      return !projected || projected.status !== (record?.status ?? "pending") ||
        projected.reason.trim() !== (record?.status === "blocked" ? record.reason : "");
    }))));
  const decision = report && readVerificationDecision(report.bytes.toString("utf8"));
  const verification: ExecutionObservations["verification"] = report ? {
    absolutePath: report.absolutePath,
    state: decision?.revision ? await verificationFreshness(worktree, decision.revision) :
      decision ? "revision-missing" : "unconfirmed",
    verdict: decision?.verdict ?? null,
  } : null;
  return {
    observedAt: Date.now(),
    evidence,
    evidenceConflict,
    verification,
  };
}
