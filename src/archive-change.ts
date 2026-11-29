import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { archiveIdSchema, archiveNameSchema } from "./archive-model";
import { pluginError } from "./plugin-error";
import { runOpenSpec, type RunOpenSpec } from "./source-resolver";

const rootSchema = z.object({ path: z.string(), store_id: z.string().optional() });
const listResult = z.object({
  root: rootSchema,
  changes: z.array(z.object({
    name: z.string(), completedTasks: z.number().int().nonnegative(), totalTasks: z.number().int().nonnegative(),
  })),
});
const archiveResult = z.object({
  root: rootSchema,
  archive: z.object({ change: z.string(), archivedAs: z.string(), path: z.string(), warnings: z.array(z.string()).default([]) }),
});

function checkRoot(expected: string, actual: z.infer<typeof rootSchema>) {
  if (!path.isAbsolute(actual.path) || path.relative(expected, actual.path) || actual.store_id)
    throw pluginError("error.archiveSourceChanged");
}

async function preview(workspacePath: string, changeId: string, run: RunOpenSpec) {
  archiveNameSchema.parse(changeId);
  if (!path.isAbsolute(workspacePath)) throw pluginError("error.absolutePathRequired");
  const root = await realpath(workspacePath);
  if (path.relative(workspacePath, root)) throw pluginError("error.archiveSourceChanged");
  const source = path.join(root, "openspec", "changes", changeId);
  const info = await lstat(source).catch((cause) => {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") throw pluginError("error.changeNotFound");
    throw cause;
  });
  if (!info.isDirectory() || path.relative(source, await realpath(source)))
    throw pluginError("error.archiveSourceChanged");

  // Use the resolved planning checkout as cwd, so a store registry change cannot redirect a write.
  const result = listResult.parse(await run(["list", "--json"], root));
  checkRoot(root, result.root);
  const entry = result.changes.find(({ name }) => name === changeId);
  if (!entry) throw pluginError("error.changeNotFound");
  return { root, pending: Math.max(0, entry.totalTasks - entry.completedTasks) };
}

export async function archivePreview(workspacePath: string, changeId: string, run: RunOpenSpec = runOpenSpec) {
  const { pending } = await preview(workspacePath, changeId, run);
  return { pending };
}

export async function archiveChange(workspacePath: string, changeId: string, expectedPending: number, run: RunOpenSpec = runOpenSpec) {
  const { root, pending } = await preview(workspacePath, changeId, run);
  if (pending !== expectedPending) throw pluginError("error.archiveTasksChanged");
  const result = archiveResult.parse(await run(["archive", changeId, "--json", "--yes"], root));
  checkRoot(root, result.root);
  const archivedId = archiveIdSchema.parse(`archive/${result.archive.archivedAs}`);
  const expectedPath = path.join(root, "openspec", "changes", archivedId);
  if (result.archive.change !== changeId || !path.isAbsolute(result.archive.path) || path.relative(expectedPath, result.archive.path))
    throw pluginError("error.archiveReceipt");
  return { changeId: archivedId, warnings: result.archive.warnings };
}
