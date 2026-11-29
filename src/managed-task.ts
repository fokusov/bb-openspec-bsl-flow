import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";
import { access, open, realpath, stat } from "node:fs/promises";
import {
  managedTaskIdSchema,
  parseManagedTaskEnvelope,
  parseManagedTaskHistory,
  parseManagedRoute,
  type ManagedTaskEnvelope,
} from "./managed-task-contract";

const MAX_PROCESS_OUTPUT_BYTES = 1024 * 1024;
const POWERSHELL_ENV_KEYS = [
  "SystemRoot",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "PATH",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "PROGRAMDATA",
  "OS",
  "PROCESSOR_ARCHITECTURE",
  "PSModulePath",
  "BSL_FLOW_HOST_PATH",
] as const;

function powershellEnvironment() {
  const env: NodeJS.ProcessEnv = {};
  for (const key of POWERSHELL_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

export function isPathWithin(root: string, target: string) {
  const relative = path.relative(root, target);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
}

export function managedTaskInvocation(
  action: "Status" | "Context",
  projectPath: string,
  taskId: string,
  controllerScript: string,
) {
  if (!path.isAbsolute(projectPath))
    throw new Error("BSL Flow requires an absolute project path.");
  managedTaskIdSchema.parse(taskId);
  return {
    args: [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); " +
        "& $env:BB_OPENSPEC_CONTROLLER -Action $env:BB_OPENSPEC_ACTION " +
        "-ProjectPath $env:BB_OPENSPEC_WORKTREE -TaskId $env:BB_OPENSPEC_TASK -Format Json; exit $LASTEXITCODE",
    ],
    env: {
      ...powershellEnvironment(),
      BB_OPENSPEC_CONTROLLER: controllerScript,
      BB_OPENSPEC_ACTION: action,
      BB_OPENSPEC_WORKTREE: projectPath,
      BB_OPENSPEC_TASK: taskId,
    },
  };
}

async function installedController(projectPath: string) {
  const skillsRoot = path.join(homedir(), ".agents", "skills");
  const candidate = path.join(
    skillsRoot,
    "1c-task",
    "scripts",
    "Invoke-BSLFlowTask.ps1",
  );
  let controller: string;
  try {
    const [verifiedSkillsRoot, verifiedController] = await Promise.all([
      realpath(skillsRoot),
      realpath(candidate),
    ]);
    controller = verifiedController;
    if (!(await stat(controller)).isFile()) throw new Error("not a file");
    const relative = path.relative(verifiedSkillsRoot, controller);
    if (
      relative === "" ||
      !isPathWithin(verifiedSkillsRoot, controller) ||
      path.normalize(relative).toLowerCase() !==
        path.join("1c-task", "scripts", "Invoke-BSLFlowTask.ps1").toLowerCase()
    )
      throw new Error("controller resolves outside installed skills");
  } catch (cause) {
    throw new Error(
      "Installed BSL Flow Managed controller is unavailable. A Core-only installation does not include this add-on; install it under ~/.agents/skills/1c-task/scripts.",
      { cause },
    );
  }
  if (isPathWithin(projectPath, controller))
    throw new Error("Installed BSL Flow controller resolves inside the selected project checkout.");
  return controller;
}

async function runPowerShell({ args, env }: { args: string[]; env: NodeJS.ProcessEnv }, cwd: string, timeoutMs = 30_000) {
  const action = env.BB_OPENSPEC_ACTION;
  const shell = "C:\\Program Files\\PowerShell\\7\\pwsh.exe";
  try {
    await access(shell);
  } catch (cause) {
    throw new Error("PowerShell 7 is unavailable for BSL Flow.", { cause });
  }
  return await new Promise<{ stdout: string; exitCode: number }>(
    (resolve, reject) => {
      const child = spawn(shell, args, {
        cwd,
        env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const stdout: string[] = [];
      let outputBytes = 0;
      let settled = false;
      const fail = (cause: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        child.kill();
        reject(cause);
      };
      let timeout: ReturnType<typeof setTimeout>;
      timeout = setTimeout(() => {
        fail(new Error(`BSL Flow ${action} timed out.`));
      }, timeoutMs);
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        outputBytes += Buffer.byteLength(chunk);
        if (outputBytes > MAX_PROCESS_OUTPUT_BYTES)
          return fail(new Error(`BSL Flow ${action} output exceeded the size limit.`));
        stdout.push(chunk);
      });
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
        outputBytes += Buffer.byteLength(chunk);
        if (outputBytes > MAX_PROCESS_OUTPUT_BYTES)
          fail(new Error(`BSL Flow ${action} output exceeded the size limit.`));
      });
      child.once("error", (cause) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        reject(cause);
      });
      child.once("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve({ stdout: stdout.join(""), exitCode: code ?? 1 });
      });
    },
  );
}

async function readManagedRoute(projectPath: string, controller: string, status: ManagedTaskEnvelope) {
  try {
    const directory = path.dirname(controller);
    const expected = path.join(directory, "Task.Engine.ps1");
    const engine = await realpath(expected);
    if (path.relative(expected, engine) || isPathWithin(projectPath, engine)) return undefined;
    const { args, env } = managedTaskInvocation("Status", projectPath, status.task_id, controller);
    // Use the installed controller's route rules, checking the journal revision against Status.
    const command =
      "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $ErrorActionPreference = 'Stop'; " +
      ". $env:BB_OPENSPEC_ENGINE; $state = Read-BFTask $env:BB_OPENSPEC_WORKTREE $env:BB_OPENSPEC_TASK; " +
      "@{ task_id = $state.task_id; revision = $state.revision; route = @(Get-BFRoute $state) } | ConvertTo-Json -Compress";
    const result = await runPowerShell({
      args: [...args.slice(0, -1), command],
      env: { ...env, BB_OPENSPEC_ENGINE: engine, BB_OPENSPEC_ACTION: "route projection" },
    }, projectPath, 5000);
    if (result.exitCode === 0) return parseManagedRoute(result.stdout, status);
  } catch {
    // Older controller packages and a concurrent journal update can leave only Status and Context.
  }
}

export async function verifyManagedResult(
  projectPath: string,
  taskId: string,
  result: NonNullable<NonNullable<ManagedTaskEnvelope["history"]>["result"]>,
) {
  const expected = path.join(projectPath, ".bsl-flow", "tasks", taskId, "attempts", result.attemptId, result.file.name);
  if (!path.isAbsolute(result.file.path) || path.relative(expected, result.file.path)) return null;
  try {
    const physical = await realpath(expected);
    if (path.relative(expected, physical)) return null;
    const file = await open(physical, "r");
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > MAX_PROCESS_OUTPUT_BYTES) return null;
      const bytes = Buffer.alloc(info.size + 1);
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
      if (bytesRead !== info.size) return null;
      const hash = createHash("sha256").update(bytes.subarray(0, bytesRead)).digest("hex");
      return hash === result.file.sha256.toLowerCase()
        ? { ...result, file: { ...result.file, path: physical } }
        : null;
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}

export async function resolveManagedArtifact(worktree: string, taskId: string, attemptId: string, sha256: string) {
  const root = await realpath(worktree);
  const name = "result.json";
  const result = await verifyManagedResult(root, taskId, {
    attemptId, file: { name, path: path.join(root, ".bsl-flow", "tasks", taskId, "attempts", attemptId, name), sha256 },
  });
  return result?.file.path ?? null;
}

async function readManagedHistory(projectPath: string, controller: string, status: ManagedTaskEnvelope) {
  if (!status.evidence_refs.length) return { attempts: [], result: null };
  try {
    const context = await runPowerShell(
      managedTaskInvocation("Context", projectPath, status.task_id, controller),
      projectPath,
    );
    if (context.exitCode !== 0) return null;
    const history = parseManagedTaskHistory(context.stdout, status);
    if (history.result)
      history.result = await verifyManagedResult(projectPath, status.task_id, history.result);
    return history;
  } catch {
    return null;
  }
}

export async function readManagedTaskStatus(projectPath: string, taskId: string): Promise<ManagedTaskEnvelope> {
  if (process.platform !== "win32")
    throw new Error("BSL Flow Status requires the supported Windows PowerShell 7 runtime.");
  if (!path.isAbsolute(projectPath))
    throw new Error("BSL Flow Status requires an absolute project path.");
  managedTaskIdSchema.parse(taskId);
  const verifiedProjectPath = await realpath(projectPath);
  if (!(await stat(verifiedProjectPath)).isDirectory())
    throw new Error("BSL Flow Status project path is not a directory.");
  const controller = await installedController(verifiedProjectPath);
  const result = await runPowerShell(
    managedTaskInvocation("Status", verifiedProjectPath, taskId, controller),
    verifiedProjectPath,
  );
  if (!result.stdout.trim())
    throw new Error(`BSL Flow Status returned no envelope (exit ${result.exitCode}).`);
  const status = parseManagedTaskEnvelope(result.stdout.trim(), taskId);
  if (status.revision === null) return status;
  const [route, history] = await Promise.all([
    readManagedRoute(verifiedProjectPath, controller, status),
    readManagedHistory(verifiedProjectPath, controller, status),
  ]);
  return { ...status, ...(route ? { route } : {}), history };
}
