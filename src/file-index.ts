import { SpecificationIndex } from "./specification-index";
import { pluginError } from "./plugin-error";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import {
  artifactsFor,
  changeForPath,
  changeRelative,
  safeRelative,
} from "./change-paths";
import {
  changeTitle,
  parseTasks,
  progress,
  type Change,
  type TaskGroup,
} from "./model";
import { LIMITS } from "./limits";
import { errorMessage } from "./reader-error";
import { executionEnabled, readBslFlow, readSmallTaskRoute, readWorkflowSchema } from "./bsl-flow";
import type { BslFlow } from "./bsl-flow-model";

export type FileChange = { path: string; type: "create" | "delete" | "update" };
export type FileUpdate = {
  paths: string[];
  structural: boolean;
  rescan: boolean;
};
type Tasks = { groups: TaskGroup[]; error: string | null };

export async function exists(directory: string) {
  try {
    return (await stat(directory)).isDirectory();
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw cause;
  }
}

/** Volatile index owned by an active native watch, never persisted to disk. */
export class OpenSpecIndex {
  readonly root: string;
  readonly specifications: SpecificationIndex;
  private files = new Set<string>();
  private tasks = new Map<string, Tasks>();
  private summaries: Change[] = [];
  private missing = true;
  private modifiedTimes = new Map<string, number>();
  private flows = new Map<string, BslFlow | null>();
  private projectSchema: string | undefined | null;
  private readonly onTaskRead?: (file: string) => void;
  readonly executionPath: string;

  constructor(
    readonly workspacePath: string,
    options: { executionPath?: string; onTaskRead?: (file: string) => void } = {},
  ) {
    this.executionPath = options.executionPath ?? workspacePath;
    if (!path.isAbsolute(workspacePath) || !path.isAbsolute(this.executionPath))
      throw pluginError("error.absolutePathRequired");
    this.onTaskRead = options.onTaskRead;
    this.root = path.join(workspacePath, "openspec");
    this.specifications = new SpecificationIndex(this.root);
  }

  async initialize() {
    await this.update(null);
  }

  private async scan(): Promise<Set<string>> {
    if (!(await exists(this.root))) {
      this.missing = true;
      return new Set();
    }
    // Do not follow an OpenSpec symlink outside the selected workspace.
    const [workspaceRoot, actualRoot] = await Promise.all([
      realpath(this.workspacePath),
      realpath(this.root),
    ]);
    const relative = path.relative(workspaceRoot, actualRoot);
    if (
      relative.startsWith(`..${path.sep}`) ||
      relative === ".." ||
      path.isAbsolute(relative)
    )
      throw pluginError("error.outsideWorkspace");
    this.missing = false;
    const files = new Set<string>();
    let entriesSeen = 0;
    const visit = async (directory: string, prefix: string) => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        if (++entriesSeen > LIMITS.paths)
          throw pluginError("error.pathLimit", { limit: LIMITS.paths });
        if (entry.isSymbolicLink()) continue;
        const name = safeRelative(
          prefix ? `${prefix}/${entry.name}` : entry.name,
        );
        if (entry.isDirectory())
          await visit(path.join(directory, entry.name), name);
        else if (entry.isFile()) files.add(name);
      }
    };
    await visit(this.root, "");
    return files;
  }

  private async readTasks(relative: string): Promise<Tasks> {
    try {
      this.onTaskRead?.(relative);
      const absolute = path.join(this.root, relative);
      const actual = await realpath(absolute);
      const actualRoot = await realpath(this.root);
      const inside = path.relative(actualRoot, actual);
      if (inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside))
        throw pluginError("error.tasksOutsideRoot");
      if ((await stat(actual)).size > LIMITS.fileBytes)
        throw pluginError("error.documentTooLarge");
      return {
        groups: parseTasks(await readFile(actual, "utf8")),
        error: null,
      };
    } catch (cause) {
      return { groups: [], error: errorMessage(cause) };
    }
  }

  async update(changes: readonly FileChange[] | null): Promise<FileUpdate> {
    const oldFiles = this.files;
    const structural =
      changes === null ||
      changes.some(
        (change) => change.type !== "update" || !oldFiles.has(change.path),
      );
    const nextFiles = structural ? await this.scan() : oldFiles;
    const ids = [
      ...new Set(
        [...nextFiles]
          .map(changeForPath)
          .filter((id): id is string => id !== null),
      ),
    ].sort();
    if (ids.length > LIMITS.changes)
      throw pluginError("error.changeLimit", { limit: LIMITS.changes });
    const nextTasks = new Map<string, Tasks>();
    const nextFlows = new Map<string, BslFlow | null>();
    const schemaChanged = changes === null || changes.some((change) => change.path === "config.yaml");
    const projectSchema = schemaChanged
      ? nextFiles.has("config.yaml") ? await readWorkflowSchema(this.root, "config.yaml") : undefined
      : this.projectSchema;
    let route: ReturnType<typeof readSmallTaskRoute> | undefined;
    let enabled: ReturnType<typeof executionEnabled> | undefined;
    for (let offset = 0; offset < ids.length; offset += 8) {
      await Promise.all(
        ids.slice(offset, offset + 8).map(async (id) => {
          const prefix = changeRelative(id);
          const changedChange = changes?.some(
            (change) => changeForPath(change.path) === id ||
              change.path === prefix || prefix.startsWith(`${change.path}/`),
          );
          let flow = this.flows.get(id);
          if (schemaChanged || changedChange || flow === undefined) {
            const meta = `${prefix}/.openspec.yaml`;
            const schema = nextFiles.has(meta) ? await readWorkflowSchema(this.root, meta) : undefined;
            flow = (schema === undefined ? projectSchema : schema) === "bsl-flow"
              ? await readBslFlow(this.root, prefix, nextFiles, await (route ??= readSmallTaskRoute(this.executionPath)))
              : null;
            if (flow && !(await (enabled ??= executionEnabled(this.executionPath)))) flow = { ...flow, enabled: false };
          }
          nextFlows.set(id, flow);
          const file = `${prefix}/tasks.md`;
          if (!nextFiles.has(file)) return;
          const changed =
            changes === null ||
            changes.some(
              (change) =>
                file === change.path || file.startsWith(`${change.path}/`),
            );
          const cached = this.tasks.get(file);
          nextTasks.set(
            file,
            changed || !cached ? await this.readTasks(file) : cached,
          );
        }),
      );
    }
    const nextModifiedTimes = new Map<string, number>();
    const artifactFiles = [...nextFiles].filter(
      (file) => changeForPath(file) !== null,
    );
    for (let offset = 0; offset < artifactFiles.length; offset += 8) {
      await Promise.all(
        artifactFiles.slice(offset, offset + 8).map(async (file) => {
          const changed =
            changes === null ||
            changes.some(
              (change) =>
                file === change.path || file.startsWith(`${change.path}/`),
            );
          const cached = this.modifiedTimes.get(file);
          if (!changed && cached !== undefined) {
            nextModifiedTimes.set(file, cached);
            return;
          }
          try {
            nextModifiedTimes.set(
              file,
              (await stat(path.join(this.root, file))).mtimeMs,
            );
          } catch (cause) {
            if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
          }
        }),
      );
    }
    this.modifiedTimes = nextModifiedTimes;
    this.files = nextFiles;
    this.specifications.invalidate(nextFiles, changes);
    this.tasks = nextTasks;
    this.flows = nextFlows;
    this.projectSchema = projectSchema;
    const allFiles = [...nextFiles];
    this.summaries = ids.map((id) => {
      const flow = nextFlows.get(id);
      // The checklist is available in change details. BSL Flow owns its summary status.
      const task = flow && flow.enabled !== false ? undefined : nextTasks.get(`${changeRelative(id)}/tasks.md`);
      return {
        id,
        title: changeTitle(id.split("/").at(-1)!),
        archived: id.startsWith("archive/"),
        artifacts: artifactsFor(allFiles, id, !!flow),
        ...(flow ? { bslFlow: flow } : {}),
        ...progress(task?.groups ?? []),
        error: task?.error ?? null,
        updatedAt: Math.max(
          0,
          ...artifactFiles
            .filter((file) => changeForPath(file) === id)
            .map((file) => nextModifiedTimes.get(file) ?? 0),
        ),
      };
    });
    return {
      paths: changes?.map((change) => change.path) ?? [],
      structural,
      rescan: changes === null,
    };
  }

  snapshot() {
    return { changes: this.summaries, missing: this.missing };
  }

  change(changeId: string) {
    changeRelative(changeId);
    const change = this.summaries.find(
      (candidate) => candidate.id === changeId,
    );
    if (!change) throw pluginError("error.changeNotFound");
    return {
      change,
      groups:
        this.tasks.get(`${changeRelative(changeId)}/tasks.md`)?.groups ?? [],
    };
  }
}
