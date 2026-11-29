import { usePlanningContext, savePlanningContext } from "./src/planning-context";
import { SpecificationsPanel } from "./src/specifications-panel";
import { BslFlowProgress, BslFlowReviewStatus } from "./src/bsl-flow-progress";
import { ExecutionPlanGraph } from "./src/execution-plan-graph";
import type { ExecutionArtifact } from "./src/execution-plan-model";
import { ManagedRouteGraph } from "./src/managed-route-graph";
import { ChecklistGraph } from "./src/checklist-graph";
import {
  Children,
  useCallback,
  useEffect,
  useState,
  useRef,
  type ReactNode,
} from "react";
import {
  definePluginApp,
  useBbContext,
  useBbNavigate,
  useRpc,
  experimental_useRpcQuery as useRpcQuery,
  Markdown,
  experimental_ProviderModelPicker as ProviderModelPicker,
  experimental_PermissionModePicker as PermissionModePicker,
  type ExperimentalProviderModelPickerValue,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Icon } from "@/components/ui/icon";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
  TooltipProvider,
} from "@/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { rpcContract } from "./src/contract";
import type { PlanningSource } from "./src/planning-source";
import {
  ACTION,
  initialPrompt,
  progress,
  type Action,
  type Change,
  type LinkedThread,
  type Workspace,
} from "./src/model";
import { useQuery, liveQueryView } from "./src/use-query";
import { errorMessage } from "./src/reader-error";
import { I18nProvider, useI18n } from "./src/i18n-react";
import { localizedError } from "./src/plugin-error";
import type { MessageKey } from "./src/i18n";
import { PLUGIN_ID } from "./src/identity";
import type { archiveResultSchema } from "./src/archive-model";
import type { z } from "zod";
import "./style.css";

type Rpc = ReturnType<typeof useRpc<typeof rpcContract>>;
type ArchiveReceipt = z.infer<typeof archiveResultSchema> & { linkFailures: number; refreshed: boolean };
const VIEW = { TASKS: "tasks", THREADS: "threads" } as const;
type View = (typeof VIEW)[keyof typeof VIEW];

function Message({
  children,
  error = false,
}: {
  children: ReactNode;
  error?: boolean;
}) {
  const { locale } = useI18n();
  return (
    <div
      className={`osb-message${error ? " osb-error" : ""}`}
      role={error ? "alert" : "status"}
    >
      {Children.map(children, (child) =>
        typeof child === "string" ? localizedError(child, locale) : child,
      )}
    </div>
  );
}

function RefreshIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 3v5h-5M3 21v-5h5" />
      <path d="M3 12a9 9 0 0 1 15.4-6.4L21 8M21 12a9 9 0 0 1-15.4 6.4L3 16" />
    </svg>
  );
}

function ViewModeIcon({ compact }: { compact: boolean }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {compact ? (
        <>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M9 4v16" />
        </>
      ) : (
        <>
          <rect x="4" y="3" width="16" height="4" rx="1" />
          <rect x="4" y="10" width="16" height="4" rx="1" />
          <rect x="4" y="17" width="16" height="4" rx="1" />
        </>
      )}
    </svg>
  );
}

function Hint({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function ProgressRing({ done, total }: { done: number; total: number }) {
  const { t, percent: formatPercent } = useI18n();
  const percent = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className="osb-ring" aria-label={t("progressLabel", { done, total })}>
      <svg viewBox="0 0 52 52" fill="none" aria-hidden="true">
        <circle cx="26" cy="26" r="22" className="osb-track" />
        <circle
          cx="26"
          cy="26"
          r="22"
          className="osb-progress"
          strokeDasharray={`${percent * 1.382} 138.2`}
        />
      </svg>
      <span>{total ? formatPercent(done / total) : "—"}</span>
    </div>
  );
}

function LaunchDialog({
  rpc,
  source,
  planningSource,
  change,
  onClose,
  onLaunched,
}: {
  rpc: Rpc;
  source: Workspace;
  planningSource: PlanningSource;
  change: Change;
  onClose: () => void;
  onLaunched: (id: string) => void;
}) {
  const { t, locale } = useI18n();
  const [action, setAction] = useState<Action>(
    change.total ? ACTION.APPLY : ACTION.EXPLORE,
  );
  const [prompt, setPrompt] = useState(() =>
    initialPrompt(action, change.id, planningSource.rootPath, !!change.bslFlow && change.bslFlow.enabled !== false),
  );
  const [execution, setExecution] =
    useState<ExperimentalProviderModelPickerValue | null>(null);
  const [permissionMode, setPermissionMode] = useState<
    "auto" | "accept-edits" | "full"
  >("auto");
  const [custom, setCustom] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const defaultsLoad = useCallback(
    () => rpc.call("launchDefaults", { environmentId: source.id }),
    [rpc, source.id],
  );
  const defaults = useQuery(defaultsLoad);
  useEffect(() => {
    if (defaults.data && !custom) {
      setExecution(defaults.data);
      setPermissionMode(defaults.data.permissionMode);
    }
  }, [defaults.data, custom]);
  const routing = { kind: "environment" as const, environmentId: source.id };
  async function launch() {
    if (pending || !prompt.trim()) return;
    setPending(true);
    setError(undefined);
    try {
      const result = await rpc.call("launch", {
        environmentId: source.id,
        changeId: change.id,
        storeId: planningSource.storeId,
        action,
        prompt,
        execution:
          custom && execution
            ? {
                providerId: execution.providerId,
                model: execution.model,
                reasoningLevel: execution.reasoningLevel,
                ...(execution.serviceTier !== undefined
                  ? { serviceTier: execution.serviceTier }
                  : {}),
                permissionMode,
              }
            : null,
      });
      onLaunched(result.threadId);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogContent className="osb-dialog" lang={locale}>
        <DialogHeader>
          <DialogTitle>{t("newThread")}</DialogTitle>
          <DialogDescription className="osb-mono">{change.id}</DialogDescription>
        </DialogHeader>
        <div className="osb-modes">
          {Object.values(ACTION).map((value) => (
            <Button
              key={value}
              variant="outline"
              disabled={pending || (value === ACTION.APPLY && !change.total)}
              aria-pressed={action === value}
              onClick={() => {
                setAction(value);
                setPrompt(
                  initialPrompt(value, change.id, planningSource.rootPath, !!change.bslFlow && change.bslFlow.enabled !== false),
                );
              }}
            >
              {t(`action.${value}`)}
              <small>
                {
                  {
                    explore: t("actionHint.explore"),
                    apply: t("actionHint.apply"),
                    verify: t("actionHint.verify"),
                  }[value]
                }
              </small>
            </Button>
          ))}
        </div>
        <div className="osb-launch-context">
          <span>{source.name || t("projectCheckout")}</span>
          <span className="osb-mono">{source.path}</span>
          {planningSource.storeId && (
            <span className="osb-mono">
              Store {planningSource.storeId}: {planningSource.rootPath}
            </span>
          )}
        </div>
        <div className="osb-agent-settings">
          <Button
            variant="outline"
            size="sm"
            disabled={pending}
            aria-pressed={custom}
            onClick={() => {
              setCustom((value) => !value);
              if (!execution)
                setExecution({ providerId: "", model: "", reasoningLevel: "" });
            }}
          >
            {custom ? t("customAgentSettings") : t("bbDefaults")}
          </Button>
          {custom && execution && (
            <div className="osb-pickers">
              <ProviderModelPicker
                value={execution}
                onChange={setExecution}
                routing={routing}
                disabled={pending}
              />
              <PermissionModePicker
                providerId={execution.providerId}
                value={permissionMode}
                onChange={setPermissionMode}
                routing={routing}
                disabled={pending}
              />
            </div>
          )}
        </div>
        <label className="osb-field" htmlFor="osb-prompt">
          {t("firstMessage")}
        </label>
        <textarea
          id="osb-prompt"
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          disabled={pending}
          rows={7}
          maxLength={32000}
        />
        {error && <Message error>{error}</Message>}
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button
            className="osb-primary"
            disabled={
              pending || !prompt.trim() || (custom && !execution?.providerId)
            }
            onClick={() => void launch()}
          >
            {pending ? t("launching") : t("createAndLaunch")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AttachDialog({
  rpc,
  source,
  planningSource,
  change,
  onClose,
  onAttached,
}: {
  rpc: Rpc;
  source: Workspace;
  planningSource: PlanningSource;
  change: Change;
  onClose: () => void;
  onAttached: () => void;
}) {
  const { t, locale } = useI18n();
  const [threadId, setThreadId] = useState("");
  const [managedTaskId, setManagedTaskId] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const load = useCallback(
    () => rpc.call("threadChoices", { environmentId: source.id }),
    [rpc, source.id],
  );
  const choices = useQuery(load);
  const previousChoice = choices.data?.find((thread) => thread.id === threadId);
  const previousChange = previousChoice?.changeId;
  const replacing =
    !!previousChange &&
    (previousChange !== change.id ||
      previousChoice?.storeId !== planningSource.storeId);
  async function attach() {
    if (pending || !threadId) return;
    setPending(true);
    setError(undefined);
    try {
      await rpc.call("attach", {
        environmentId: source.id,
        changeId: change.id,
        storeId: planningSource.storeId,
        threadId,
        ...(managedTaskId.trim() ? { managedTaskId: managedTaskId.trim() } : {}),
      });
      onAttached();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogContent className="osb-dialog" lang={locale}>
        <DialogHeader>
          <DialogTitle>{t("attachThread")}</DialogTitle>
          <DialogDescription>
            {change.title} · {source.name || t("projectCheckout")}
          </DialogDescription>
        </DialogHeader>
        {choices.error && <Message error>{choices.error}</Message>}
        {!choices.data && !choices.error && (
          <Message>{t("loadingThreads")}</Message>
        )}
        {choices.data &&
          (choices.data.length ? (
            <select
              aria-label={t("thread")}
              value={threadId}
              onChange={(event) => {
                const selectedId = event.target.value;
                setThreadId(selectedId);
                const selected = choices.data?.find(
                  (thread) => thread.id === selectedId,
                );
                setManagedTaskId(
                  selected?.changeId === change.id &&
                    selected.storeId === planningSource.storeId
                    ? selected.managedTaskId ?? ""
                    : "",
                );
              }}
              disabled={pending}
            >
              <option value="">{t("chooseThread")}</option>
              {choices.data.map((thread) => (
                <option key={thread.id} value={thread.id}>
                  {thread.title || t("untitled")} · {thread.providerId} ·{" "}
                  {thread.id.slice(-6)}
                  {thread.changeId
                    ? ` → ${thread.storeId ? `${thread.storeId}/` : ""}${thread.changeId}`
                    : ""}
                </option>
              ))}
            </select>
          ) : (
            <Message>{t("noThreads")}</Message>
          ))}
        {replacing && (
          <p className="osb-link-notice">
            {t("replaceBinding", {
              previous: `${previousChoice?.storeId ? `${previousChoice.storeId}/` : ""}${previousChange}`,
              next: change.id,
            })}
          </p>
        )}
        <label className="osb-field-label">
          {t("managedTaskId")}
          <input
            type="text"
            inputMode="text"
            autoComplete="off"
            spellCheck={false}
            placeholder="00000000-0000-0000-0000-000000000000"
            value={managedTaskId}
            onChange={(event) => setManagedTaskId(event.target.value)}
            disabled={pending}
            aria-describedby="managed-task-help"
          />
        </label>
        <p id="managed-task-help" className="osb-link-notice">
          {t("managedTaskHelp")}
        </p>
        {error && <Message error>{error}</Message>}
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button disabled={pending || !threadId} onClick={() => void attach()}>
            {pending ? t("linking") : replacing ? t("relink") : t("link")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const THREAD_STATUS: Record<string, MessageKey> = {
  active: "status.active",
  idle: "status.idle",
  error: "status.error",
  pending: "status.pending",
  starting: "status.starting",
  provisioning: "status.provisioning",
  stopping: "status.stopping",
  "waiting-for-host": "status.waiting-for-host",
};

function ThreadIndicator({ threads }: { threads: LinkedThread[] }) {
  const { t, number } = useI18n();
  const running = threads.find((thread) => thread.status === "active");
  const attention = threads.find((thread) => thread.status === "error");
  const queued = threads.find((thread) =>
    ["pending", "starting", "provisioning", "waiting-for-host"].includes(
      thread.status,
    ),
  );
  const thread = running ?? attention ?? queued ?? threads[0];
  if (!thread) return null;
  return (
    <span
      className={`osb-thread-indicator${running ? " osb-running" : ""}${attention && !running ? " osb-thread-error" : ""}`}
      title={thread.title || t("untitled")}
    >
      <i aria-hidden="true" />
      {running
        ? t("agentWorking")
        : thread.status === "idle"
          ? t("agentIdle")
          : THREAD_STATUS[thread.status]
            ? t(THREAD_STATUS[thread.status])
            : thread.status}
      {threads.length > 1 ? ` · ${number(threads.length)}` : ""}
    </span>
  );
}

function LinkedTaskRow({ thread, showRoute, showManaged, onOpen }: {
  thread: LinkedThread; showRoute: boolean; showManaged: boolean; onOpen: (artifact: ExecutionArtifact) => void;
}) {
  const { t, number } = useI18n();
  const navigate = useBbNavigate();
  const history = thread.managedTaskStatus?.history;
  const result = history?.result;
  const taskId = thread.managedTaskStatus?.task_id;
  return (
    <div>
      <button
        className="osb-thread"
        onClick={() => navigate.toThread(thread.id)}
      >
        <span className="osb-avatar">↗</span>
        <span>
          <strong>{thread.title || t("untitled")}</strong>
          <small>
            {thread.providerId} ·{" "}
            {THREAD_STATUS[thread.status]
              ? t(THREAD_STATUS[thread.status])
              : thread.status}
            {thread.archived ? t("archiveSuffix") : ""}
          </small>
          {showManaged && thread.managedTaskId &&
            (thread.managedTaskStatus ? (
              <>
                <small>
                  {t("managedTaskSummary", {
                    id: thread.managedTaskId,
                    status: t(`managedStatus.${thread.managedTaskStatus.status}`),
                    stage:
                      thread.managedTaskStatus.stage ??
                      t("managedTaskNoStage"),
                    nextAction: thread.managedTaskStatus.next_action,
                  })}
                </small>
                {!!thread.managedTaskStatus.blockers.length && (
                  <small>
                    {t("managedTaskBlockers", {
                      blockers:
                        thread.managedTaskStatus.blockers.join(" · "),
                    })}
                  </small>
                )}
              </>
            ) : (
              <small className="osb-managed-task-error">
                {t("managedTaskUnavailable", {
                  reason:
                    thread.managedTaskError ??
                    t("managedTaskUnknownError"),
                })}
              </small>
            ))}
        </span>
        <span className="osb-thread-arrow">↗</span>
      </button>
      {showManaged && showRoute && thread.managedTaskStatus && (
        <ManagedRouteGraph key={thread.managedTaskStatus.task_id} task={thread.managedTaskStatus} onOpen={onOpen} />
      )}
      {showManaged && history === null && !thread.managedTaskStatus?.stage &&
        <p className="osb-managed-history">{t("managedHistoryUnavailable")}</p>}
      {showManaged && !!history?.attempts.length && (
        <details className="osb-managed-history">
          <summary>{t("managedHistory", { count: number(history.attempts.length) })}</summary>
          <ul>
            {history.attempts.map((attempt) => (
              <li key={attempt.attempt_id}>
                <span>{attempt.stage} · {attempt.outcome} · {t(attempt.fresh ? "managedEvidenceFresh" : "managedEvidenceUnconfirmed")}</span>
                <code>{attempt.attempt_id}</code>
                {taskId && result?.attemptId === attempt.attempt_id && (
                  <Button
                    variant="link"
                    size="sm"
                    onClick={() => onOpen({ kind: "managedResult", taskId, attemptId: result.attemptId, sha256: result.file.sha256 })}
                  >
                    {t("managedResultFile")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function ArchiveDialog({ rpc, source, planningSource, change, onClose, onArchived }: {
  rpc: Rpc;
  source: Workspace;
  planningSource: PlanningSource;
  change: Change;
  onClose: () => void;
  onArchived: (result: ArchiveReceipt) => void;
}) {
  const { t, number, locale } = useI18n();
  const { rootPath, storeId } = planningSource;
  const target = { environmentId: source.id, changeId: change.id, storeId, planningRoot: rootPath };
  const load = useCallback(() => rpc.call("archivePreview", {
    environmentId: source.id, changeId: change.id, storeId, planningRoot: rootPath,
  }), [rpc, source.id, change.id, storeId, rootPath]);
  const preview = useQuery(load);
  const running = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  async function confirmArchive() {
    if (running.current || !preview.data) return;
    running.current = true;
    setPending(true);
    try {
      onArchived(await rpc.call("archiveChange", { ...target, pending: preview.data.pending }));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      running.current = false;
      setPending(false);
    }
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !running.current) onClose(); }}>
      <DialogContent className="osb-dialog" lang={locale}>
        <DialogHeader>
          <DialogTitle>{t("archiveChange")}</DialogTitle>
          <DialogDescription>{change.title} · {storeId ?? (source.name || t("projectCheckout"))}</DialogDescription>
        </DialogHeader>
        <code className="osb-archive-path">{rootPath}</code>
        <p>{t("archiveEffect")}</p>
        {!preview.data && !preview.error && <Message>{t("loading")}</Message>}
        {!!preview.data?.pending && <Message>{t("archiveIncomplete", { count: number(preview.data.pending) })}</Message>}
        {(error || preview.error) && <Message error>{error ?? preview.error}</Message>}
        <DialogFooter>
          <Button variant="outline" autoFocus disabled={pending} onClick={onClose}>{t("cancel")}</Button>
          <Button variant="destructive" disabled={!preview.data || pending || !!error} onClick={() => void confirmArchive()}>
            {t(pending ? "archivingChange" : "archiveChange")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ChangeDetail({
  rpc,
  source,
  planningSource,
  change,
  threadId,
  graphView,
  watchIssue,
  onRefresh,
  onArchived,
}: {
  rpc: Rpc;
  source: Workspace;
  planningSource: PlanningSource;
  change: Change;
  threadId?: string;
  graphView: boolean;
  watchIssue?: string | null;
  onRefresh: () => Promise<void>;
  onArchived: (result: ArchiveReceipt) => void;
}) {
  const { t, number, specCount, taskCount, locale } = useI18n();
  const navigate = useBbNavigate();
  const flow = change.bslFlow?.enabled === false ? null : change.bslFlow;
  const target = { environmentId: source.id, changeId: change.id, storeId: planningSource.storeId };
  const [view, setView] = useState<View>(VIEW.TASKS);
  const [documentPath, setDocumentPath] = useState<string>();
  const [dialog, setDialog] = useState<"launch" | "attach" | "archive">();
  const detail = liveQueryView(
    useRpcQuery({
      contract: rpcContract,
      method: "detail",
      input: {
        environmentId: source.id,
        changeId: change.id,
        storeId: planningSource.storeId,
      },
    }),
  );
  const documentQuery = liveQueryView(
    useRpcQuery({
      contract: rpcContract,
      method: "document",
      input: {
        environmentId: source.id,
        changeId: change.id,
        storeId: planningSource.storeId,
        path: documentPath ?? "",
      },
      enabled: !!documentPath,
    }),
  );
  const planQuery = useRpcQuery({
    contract: rpcContract,
    method: "executionPlan",
    input: target,
    enabled: !!flow,
  });
  const observationsQuery = useRpcQuery({
    contract: rpcContract,
    method: "executionObservations",
    input: target,
    enabled: !!flow,
  });
  const issue = watchIssue || planQuery.error?.message || observationsQuery.error?.message;
  const [lastReadAt, setLastReadAt] = useState<number>();
  const observedAt = observationsQuery.data?.observedAt;
  useEffect(() => {
    if (flow && !issue && !planQuery.isFetching && !observationsQuery.isFetching && observedAt !== undefined)
      setLastReadAt(observedAt);
  }, [!!flow, issue, planQuery.isFetching, observedAt, observationsQuery.isFetching]);
  const observations = issue ? undefined : observationsQuery.data;
  const checklistFallback = planQuery.data?.status === "missing" && !!detail.data?.groups.length;
  const refetchObservations = useRef(observationsQuery.refetch);
  refetchObservations.current = observationsQuery.refetch;
  const verification = observations?.verification;
  const checkFreshness = !!flow && !!(
    planningSource.storeId || (verification?.verdict && verification.state !== "revision-missing")
  );
  useEffect(() => {
    if (!checkFreshness) return;
    const check = () => {
      if (document.visibilityState === "visible") void refetchObservations.current();
    };
    const timer = window.setInterval(check, 15_000);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [checkFreshness]);
  const counts = detail.data ? progress(detail.data.groups) : change;
  const documentKind = change.artifacts.find((artifact) =>
    artifact.paths.includes(documentPath ?? ""),
  );
  const managedStatus = flow && detail.data?.threads.find((thread) => thread.id === threadId)?.managedTaskStatus;
  const openEvidence = (file: string) => navigate.experimental_openFilePreview({
    target: { kind: "host", hostId: source.hostId, path: file },
    location: null,
  });
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [previewError, setPreviewError] = useState<string>();
  async function openExecutionArtifact(artifact: ExecutionArtifact) {
    setPreviewError(undefined);
    try {
      const file = await rpc.call("executionArtifact", { ...target, artifact });
      if (!mounted.current) return;
      if (file) openEvidence(file);
      else setPreviewError(t("error.artifactNotFound"));
    } catch (cause) {
      if (mounted.current) setPreviewError(errorMessage(cause));
    }
  }
  async function refreshDetail() {
    await onRefresh();
    if (!mounted.current) return;
    detail.refresh();
    if (documentPath) documentQuery.refresh();
    if (flow) await Promise.all([planQuery.refetch(), observationsQuery.refetch()]);
  }
  const reportPath = detail.data?.projectTestReport;
  const state = change.archived
    ? t("archived")
    : flow
      ? t("flow.environment", { name: source.name || source.path })
      : !counts.total
        ? t("preparingArtifacts")
        : counts.done === counts.total
          ? t("tasksComplete")
          : `${number(counts.done)} / ${taskCount(counts.total)}`;
  const summary = <>
      <div className="osb-breadcrumb">changes / {change.id}</div>
      <div className="osb-hero">
        <div>
          <h1>{change.title}</h1>
          <span className="osb-state">{state}</span>
        </div>
        {flow
          ? flow.complexity && <span className="osb-flow-chip">{flow.complexity}</span>
          : <ProgressRing done={counts.done} total={counts.total} />}
      </div>
      {managedStatus && <ManagedRouteGraph key={managedStatus.task_id} task={managedStatus} onOpen={openExecutionArtifact} />}
      {flow && <BslFlowProgress flow={flow} observations={observations} onOpen={openExecutionArtifact} />}
      {flow && issue && (
        <div className="osb-flow-health" role="status">
          <p>{t("watchUnavailable")} {localizedError(issue, locale)}</p>
          <p>{lastReadAt === undefined ? t("flow.noSnapshot") : t("flow.lastSnapshot", {
            at: new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "medium" }).format(lastReadAt),
          })}</p>
          <button type="button" className="osb-evidence-link" onClick={() => void refreshDetail()}>{t("flow.refreshSnapshot")}</button>
        </div>
      )}
      {previewError && <Message error>{previewError}</Message>}
  </>;
  if (graphView) {
    return (
      <main className="osb-main">
        {summary}
        {flow && planQuery.data?.status === "invalid" && (
          <p role="status">{t(`flow.graph.${planQuery.data.reason}`)}</p>
        )}
        {flow && planQuery.data?.status === "missing" && detail.data && !checklistFallback && (
          <p className="osb-flow-note">{t("flow.graph.noTaskPlan")}</p>
        )}
        {flow && planQuery.data?.status === "ready" && (
          <ExecutionPlanGraph plan={planQuery.data} readOnly={change.archived}
            observations={observations} onOpen={openExecutionArtifact}
            scope={threadId ? { parentThreadId: threadId, environmentId: source.id, storeId: planningSource.storeId, changeId: change.id } : undefined} />
        )}
        {flow && detail.data?.threads.filter((thread) => thread.id !== threadId && thread.managedTaskId).map((thread) => (
          <LinkedTaskRow key={thread.id} thread={thread} showRoute showManaged onOpen={openExecutionArtifact} />
        ))}
        {detail.error && <Message error>{detail.error}</Message>}
        {detail.data && (!flow || checklistFallback) && (
          <ChecklistGraph groups={detail.data.groups} artifacts={change.artifacts} />
        )}
        {!detail.data && !detail.error && <Message>{t("loading")}</Message>}
      </main>
    );
  }
  return (
    <main className="osb-main">
      {summary}
      <div className="osb-actions">
        <Button
          className="osb-primary"
          size="sm"
          disabled={change.archived}
          onClick={() => setDialog("launch")}
        >
          <Icon name="Play" />
          {t("launchAgent")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={change.archived}
          onClick={() => setDialog("attach")}
        >
          <Icon name="Plus" />
          {t("attachThread")}
        </Button>
        {!change.archived && <Button variant="outline" size="sm" onClick={() => setDialog("archive")}>
          <Icon name="Archive" />
          {t("archiveChange")}
        </Button>}
      </div>
      <div className="osb-artifacts">
        {change.artifacts.map((artifact) => (
          <button
            key={artifact.kind}
            className={`osb-artifact${artifact.paths.length ? "" : " osb-missing"}`}
            disabled={!artifact.paths.length}
            aria-pressed={documentKind?.kind === artifact.kind}
            onClick={() => setDocumentPath(artifact.paths[0])}
          >
            <span aria-hidden="true" className="osb-artifact-icon">
              {artifact.paths.length ? "✓" : "○"}
            </span>
            <b>{t(`artifact.${artifact.kind}`)}</b>
            <small>
              {artifact.paths.length
                ? artifact.kind === "specs" && !flow
                  ? specCount(artifact.paths.length)
                  : t("fileExists")
                : t("fileMissing")}
            </small>
          </button>
        ))}
      </div>
      {flow && reportPath && (
        <Button
          variant="link"
          size="sm"
          onClick={() => navigate.experimental_openFilePreview({
            target: { kind: "host", hostId: source.hostId, path: reportPath },
            location: null,
          })}
        >
          {t("flow.report")} ↗
        </Button>
      )}
      <div className="osb-tabs" role="tablist" aria-label={t("changeContents")}>
        {!flow && <button
          role="tab"
          aria-selected={!documentPath && view === VIEW.TASKS}
          onClick={() => {
            setDocumentPath(undefined);
            setView(VIEW.TASKS);
          }}
        >
          {t("tasks")}{" "}
          <em>
            {number(counts.done)}/{number(counts.total)}
          </em>
        </button>}
        <button
          role="tab"
          aria-selected={!documentPath && (!!flow || view === VIEW.THREADS)}
          onClick={() => {
            setDocumentPath(undefined);
            setView(VIEW.THREADS);
          }}
        >
          {t("threads")} <em>{number(detail.data?.threads.length ?? 0)}</em>
        </button>
        {documentKind && (
          <span className="osb-doc-label">
            {t(`artifact.${documentKind.kind}`)}
          </span>
        )}
        <Hint label={t("refreshChange")}>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("refreshChange")}
            className="osb-refresh"
            onClick={() => void refreshDetail()}
          >
            <RefreshIcon />
          </Button>
        </Hint>
      </div>
      {change.error && <Message error>{change.error}</Message>}
      {detail.error && (
        <Message error>
          {detail.error}
          <Button variant="link" size="sm" onClick={detail.refresh}>
            {t("retry")}
          </Button>
        </Message>
      )}
      {documentPath ? (
        <section className="osb-document">
          {documentKind?.kind === "specs" && !change.bslFlow && (
            <select
              aria-label={t("specification")}
              value={documentPath}
              onChange={(event) => setDocumentPath(event.target.value)}
            >
              {documentKind.paths.map((file) => (
                <option key={file} value={file}>
                  {file.split("/specs/")[1]?.replace(/\/spec.md$/, "")}
                </option>
              ))}
            </select>
          )}
          <div className="osb-document-heading">
            <span className="osb-mono">{documentPath}</span>
            <Button
              variant="ghost"
              size="sm"
              disabled={!documentQuery.data}
              onClick={() =>
                documentQuery.data &&
                navigate.experimental_openFilePreview({
                  target: {
                    kind: "host",
                    hostId: source.hostId,
                    path: documentQuery.data.absolutePath,
                  },
                  location: null,
                })
              }
            >
              {t("openFile")}
            </Button>
          </div>
          {documentQuery.error && (
            <Message error>{documentQuery.error}</Message>
          )}
          {!documentQuery.data && !documentQuery.error && (
            <Message>{t("loadingDocument")}</Message>
          )}
          {documentQuery.data && (documentPath.endsWith(".json")
            ? <pre className="osb-flow-json">{documentQuery.data.content}</pre>
            : <Markdown content={documentQuery.data.content} />)}
        </section>
      ) : (
        <section role="tabpanel">
          {!detail.data && !detail.error && <Message>{t("loading")}</Message>}
          {detail.data &&
            !flow && view === VIEW.TASKS &&
            (detail.data.groups.length ? (
              detail.data.groups.map((group, index) => (
                <section key={`${index}-${group.title}`} className="osb-group">
                  <h2>
                    <span className="osb-index">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    {group.title
                      ? group.title.replace(/^\d+\.\s*/, "")
                      : t("tasks")}
                    <small>
                      {number(group.tasks.filter((task) => task.done).length)} /{" "}
                      {number(group.tasks.length)}
                    </small>
                  </h2>
                  <ul>
                    {group.tasks.map((task, taskIndex) => (
                      <li
                        key={taskIndex}
                        className={`osb-task${task.done ? " osb-done" : ""}`}
                      >
                        <span
                          className="osb-task-status"
                          role="img"
                          aria-label={
                            task.done ? t("completed") : t("notCompleted")
                          }
                        >
                          {task.done ? "✓" : "○"}
                        </span>
                        <span>
                          {task.number && <code>{task.number}</code>}
                          {task.title}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              ))
            ) : (
              <Message>
                {t("noTasksYet")}
                {!change.archived && (
                  <Button
                    variant="link"
                    size="sm"
                    onClick={() => setDialog("launch")}
                  >
                    {t("exploreWithAgent")}
                  </Button>
                )}
              </Message>
            ))}
          {detail.data &&
            (flow || view === VIEW.THREADS) &&
            (detail.data.threads.length ? (
              detail.data.threads.map((thread) => (
                <LinkedTaskRow key={thread.id} thread={thread} showRoute={thread.id !== threadId} showManaged={!!flow} onOpen={openExecutionArtifact} />
              ))
            ) : (
              <Message>{t("noLinkedThreads")}</Message>
            ))}
        </section>
      )}
      {dialog === "launch" && (
        <LaunchDialog
          rpc={rpc}
          source={source}
          planningSource={planningSource}
          change={change}
          onClose={() => setDialog(undefined)}
          onLaunched={(id) => {
            setDialog(undefined);
            detail.refresh();
            navigate.toThread(id);
          }}
        />
      )}
      {dialog === "attach" && (
        <AttachDialog
          rpc={rpc}
          source={source}
          planningSource={planningSource}
          change={change}
          onClose={() => setDialog(undefined)}
          onAttached={() => {
            setDialog(undefined);
            setView(VIEW.THREADS);
            setDocumentPath(undefined);
            detail.refresh();
          }}
        />
      )}
      {dialog === "archive" && <ArchiveDialog rpc={rpc} source={source} planningSource={planningSource} change={change}
        onClose={() => setDialog(undefined)} onArchived={(result) => { setDialog(undefined); onArchived(result); }} />}
    </main>
  );
}

function OpenSpecPage({
  subPath = "",
  threadId,
  specifications = false,
}: {
  subPath?: string;
  threadId?: string;
  specifications?: boolean;
}) {
  const { t, number, taskCount, locale } = useI18n();
  const context = useBbContext();
  const rpc = useRpc<typeof rpcContract>();
  const [routeEnvironment, ...routeChangeParts] = subPath.split("/");
  const routeChange = routeChangeParts.join("/");
  const planningContext = usePlanningContext();
  const initialContext = !threadId && (!routeEnvironment || routeEnvironment === planningContext?.environmentId) ? planningContext : undefined;
  const [projectId, setProjectId] = useState<string | undefined>(initialContext?.projectId);
  const [environmentId, setEnvironmentId] = useState<string | undefined>(initialContext?.environmentId);
  const [changeId, setChangeId] = useState<string>();
  const [storeId, setStoreId] = useState<string | null | undefined>(initialContext?.storeId);
  const lastPlanningContext = useRef(planningContext);
  const rememberedNavigationContext = useRef(false);
  useEffect(() => {
    if (lastPlanningContext.current === planningContext) return;
    lastPlanningContext.current = planningContext;
    if (threadId || !planningContext) return;
    // An incoming selection already owns this panel; do not publish stale initial data.
    rememberedNavigationContext.current = true;
    setProjectId(planningContext.projectId);
    setEnvironmentId(planningContext.environmentId);
    setStoreId(planningContext.storeId);
    setChangeId(undefined);
    setArchived(false);
    setCompactDetail(false);
  }, [planningContext, threadId]);
  const [archived, setArchived] = useState(false);
  const [graphView, setGraphView] = useState(false);
  const [archiveNotice, setArchiveNotice] = useState<{ scope: string; receipt: ArchiveReceipt }>();
  const [query, setQuery] = useState("");
  const [editingSource, setEditingSource] = useState(false);
  const [compact, setCompact] = useState(() => {
    try {
      return localStorage.getItem(`${PLUGIN_ID}:compact`) === "true";
    } catch {
      return false;
    }
  });
  const [compactDetail, setCompactDetail] = useState(false);
  useEffect(() => {
    try {
      localStorage.setItem(`${PLUGIN_ID}:compact`, String(compact));
    } catch {}
  }, [compact]);
  const sources = liveQueryView(
    useRpcQuery({
      contract: rpcContract,
      method: "sources",
      input: {
        ...((projectId ?? context.projectId)
          ? { projectId: (projectId ?? context.projectId)! }
          : {}),
        ...(threadId ? { threadId } : {}),
        ...(!projectId && routeEnvironment
          ? { environmentId: routeEnvironment }
          : {}),
      },
    }),
  );
  useEffect(() => {
    if (threadId) {
      setChangeId(undefined);
      setStoreId(undefined);
      setArchived(false);
    }
  }, [
    threadId,
    sources.data?.preferredChangeId,
    sources.data?.preferredStoreId,
  ]);
  const source =
    sources.data?.environments.find(
      (environment) => environment.id === environmentId,
    ) ??
    sources.data?.environments.find(
      (environment) => environment.id === sources.data?.preferredEnvironmentId,
    ) ??
    sources.data?.environments[0];
  const selectedStoreId =
    storeId !== undefined
      ? storeId
      : threadId && sources.data?.preferredChangeId
        ? sources.data.preferredStoreId
        : undefined;
  const sourceSelection =
    selectedStoreId !== undefined ? { storeId: selectedStoreId } : {};
  useEffect(() => {
    if (threadId || rememberedNavigationContext.current || !source) return;
    // Wait for the requested route/selection, rather than persisting a fallback
    // while a different source query is still resolving.
    const requestedEnvironment = environmentId ?? (!projectId ? routeEnvironment : undefined);
    if ((projectId && source.projectId !== projectId) ||
        (requestedEnvironment && source.id !== requestedEnvironment)) return;
    rememberedNavigationContext.current = true;
    savePlanningContext({
      projectId: source.projectId,
      environmentId: source.id,
      ...(selectedStoreId !== undefined ? { storeId: selectedStoreId } : {}),
    });
  }, [threadId, source?.id, source?.projectId, projectId, environmentId, routeEnvironment, selectedStoreId]);
  const planningSources = liveQueryView(
    useRpcQuery({
      contract: rpcContract,
      method: "planningSources",
      input: { environmentId: source?.id ?? "" },
      enabled: !!source,
    }),
  );
  const changes = liveQueryView(
    useRpcQuery({
      contract: rpcContract,
      method: "changes",
      input: { environmentId: source?.id ?? "", ...sourceSelection },
      enabled: !!source && !specifications,
    }),
  );
  const specCatalog = liveQueryView(useRpcQuery({
    contract: rpcContract, method: "specifications",
    input: { environmentId: source?.id ?? "", ...sourceSelection }, enabled: !!source && specifications,
  }));
  const sourceQuery = specifications ? specCatalog : changes;
  const refreshScope = JSON.stringify([source?.id, selectedStoreId === undefined ? { auto: true } : selectedStoreId, threadId]);
  const latestRefresh = useRef({ scope: refreshScope, request: 0 });
  if (latestRefresh.current.scope !== refreshScope)
    latestRefresh.current = { scope: refreshScope, request: latestRefresh.current.request + 1 };
  const [refreshFailure, setRefreshFailure] = useState<{ scope: string; error: string }>();
  const refreshError = refreshFailure?.scope === refreshScope ? refreshFailure.error : undefined;
  const refreshFiles = useCallback(() => {
    if (!source) return Promise.resolve();
    const request = ++latestRefresh.current.request;
    setRefreshFailure(undefined);
    return rpc
      .call("refresh", { environmentId: source.id, ...sourceSelection })
      .then(() => { changes.refresh(); specCatalog.refresh(); }, (cause) => {
        if (latestRefresh.current.scope === refreshScope && latestRefresh.current.request === request)
          setRefreshFailure({ scope: refreshScope, error: errorMessage(cause) });
      });
  }, [rpc, source?.id, selectedStoreId, refreshScope, changes.refresh, specCatalog.refresh]);
  const preferredId =
    changeId ?? (routeChange || sources.data?.preferredChangeId);
  const effectiveArchived =
    changeId === undefined && preferredId?.startsWith("archive/")
      ? true
      : archived;
  const selected =
    changes.data?.changes.find(
      (change) =>
        change.id === preferredId && change.archived === effectiveArchived,
    ) ??
    changes.data?.changes.find(
      (change) => change.archived === effectiveArchived,
    );
  const matching =
    changes.data?.changes.filter(
      (change) =>
        change.archived === effectiveArchived &&
        `${change.title} ${change.id}`
          .toLowerCase()
          .includes(query.toLowerCase()),
    ) ?? [];
  const activeCount =
    changes.data?.changes.filter((change) => !change.archived).length ?? 0;
  const archiveCount =
    changes.data?.changes.filter((change) => change.archived).length ?? 0;
  function showChanges(showArchive: boolean) {
    setGraphView(false);
    if (effectiveArchived !== showArchive) {
      setArchived(showArchive);
      setChangeId("");
      setCompactDetail(false);
    }
  }
  const selectedProjectId =
    source?.projectId ??
    projectId ??
    context.projectId ??
    sources.data?.projects[0]?.id;
  const projectName =
    sources.data?.projects.find((project) => project.id === selectedProjectId)
      ?.name ?? t("chooseProject");
  const displayedStoreId = sourceQuery.data?.source.storeId ?? selectedStoreId;
  const sourceLabel = source
    ? `${projectName} · ${source.name || t("projectCheckout")}${displayedStoreId ? ` · store: ${displayedStoreId}` : ""}`
    : projectName;
  return (
    <TooltipProvider delayDuration={350}>
      <div className="osb-root" lang={locale}>
        <header
          className={`osb-top${specifications ? " osb-spec-top" : ""}`}
          onKeyDown={(event) => {
            if (event.key === "Escape") setEditingSource(false);
          }}
        >
          <Hint
            label={`${sourceLabel} — ${editingSource ? t("collapseSelection") : t("changeContext")}`}
          >
            <Button
              variant="ghost"
              size="sm"
              className="osb-source-summary"
              aria-label={t("projectEnvironment", { source: sourceLabel })}
              aria-expanded={editingSource}
              onClick={() => setEditingSource((value) => !value)}
            >
              <span className="osb-source-name">{projectName}</span>
              {displayedStoreId ? (
                <span className="osb-source-store">· {displayedStoreId}</span>
              ) : (
                source && (
                  <span className="osb-source-environment">
                    · {source.name || t("projectCheckout")}
                  </span>
                )
              )}
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                aria-hidden="true"
                className={editingSource ? "osb-chevron-open" : ""}
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            </Button>
          </Hint>
          {!specifications && <>
          <Hint label={compact ? t("showDetails") : t("showCards")}>
            <Button
              variant="ghost"
              size="icon"
              aria-label={compact ? t("showDetails") : t("showCards")}
              aria-pressed={compact}
              className="osb-view-toggle"
              onClick={() => {
                setCompact((value) => !value);
                setCompactDetail(false);
              }}
            >
              <ViewModeIcon compact={compact} />
            </Button>
          </Hint>
          </>}
          <Hint label={t("refreshOpenSpec")}>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("refreshOpenSpec")}
              className="osb-reload"
              onClick={() => {
                sources.refresh();
                refreshFiles();
              }}
            >
              <RefreshIcon />
            </Button>
          </Hint>
          {editingSource && (
            <div className="osb-source-pickers">
              <select
                aria-label={t("project")}
                value={
                  source?.projectId ??
                  projectId ??
                  context.projectId ??
                  sources.data?.projects[0]?.id ??
                  ""
                }
                disabled={!!threadId}
                onChange={(event) => {
                  if (!threadId) savePlanningContext({ projectId: event.target.value });
                  setProjectId(event.target.value);
                  setStoreId(undefined);
                  setEnvironmentId(undefined);
                  setChangeId(undefined);
                  setArchived(false);
                }}
              >
                {!sources.data && <option>{t("loading")}</option>}
                {sources.data?.projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
              <select
                aria-label={t("environment")}
                value={source?.id ?? ""}
                disabled={!!threadId || !sources.data?.environments.length}
                onChange={(event) => {
                  if (!threadId && selectedProjectId) savePlanningContext({ projectId: selectedProjectId, environmentId: event.target.value });
                  setEnvironmentId(event.target.value);
                  setStoreId(undefined);
                  setChangeId(undefined);
                  setArchived(false);
                }}
              >
                {!sources.data?.environments.length && (
                  <option value="">{t("noReadyEnvironments")}</option>
                )}
                {sources.data?.environments.map((environment) => (
                  <option key={environment.id} value={environment.id}>
                    {environment.name || t("projectCheckout")}
                  </option>
                ))}
              </select>
              <select
                className="osb-planning-picker"
                aria-label={t("planningSource")}
                value={
                  selectedStoreId === undefined
                    ? "auto"
                    : selectedStoreId === null
                      ? "local"
                      : `store:${selectedStoreId}`
                }
                onChange={(event) => {
                  const value = event.target.value;
                  if (!threadId && selectedProjectId) savePlanningContext({ projectId: selectedProjectId, environmentId: source?.id, ...(value === "auto" ? {} : { storeId: value === "local" ? null : value.slice(6) }) });
                  setStoreId(
                    value === "auto"
                      ? undefined
                      : value === "local"
                        ? null
                        : value.slice(6),
                  );
                  setChangeId("");
                  setArchived(false);
                  setCompactDetail(false);
                  setEditingSource(false);
                }}
              >
                <option value="auto">{t("sourceAuto")}</option>
                <option value="local">{t("sourceLocal")}</option>
                {selectedStoreId &&
                  !planningSources.data?.stores.some(
                    (store) => store.id === selectedStoreId,
                  ) && (
                    <option value={`store:${selectedStoreId}`}>
                      Store · {selectedStoreId}
                    </option>
                  )}
                {planningSources.data?.stores.map((store) => (
                  <option key={store.id} value={`store:${store.id}`}>
                    Store · {store.id}
                  </option>
                ))}
              </select>
              {planningSources.data?.warning && (
                <Message>{planningSources.data.warning}</Message>
              )}
              {planningSources.error && (
                <Message error>{planningSources.error}</Message>
              )}
            </div>
          )}
        </header>
        {sources.error && <Message error>{sources.error}</Message>}
        {refreshError && <Message error>{refreshError}</Message>}
        {sourceQuery.data?.watchError && (
          <Message error>
            {t("watchUnavailable")} {sourceQuery.data.watchError}
          </Message>
        )}
        {!source && sources.data && (
          <Message>{t("chooseReadyProject")}</Message>
        )}
        {source && specifications && <SpecificationsPanel
          key={JSON.stringify([source.id, selectedStoreId, specCatalog.data?.source.rootPath])}
          environmentId={source.id} hostId={source.hostId}
          source={specCatalog.data?.source ?? { rootPath: source.path, storeId: selectedStoreId ?? null }}
          catalog={specCatalog.data} error={specCatalog.error} routeCapability={routeChange} navigateSelection={!threadId} onRefresh={refreshFiles}
        />}
        {source && !specifications && (<>
          <nav className="osb-nav" aria-label={t("changeViews")}>
            <button type="button" aria-pressed={!graphView && !effectiveArchived} onClick={() => showChanges(false)}>
              {t("active")} · {number(activeCount)}
            </button>
            <button type="button" aria-pressed={!graphView && effectiveArchived} onClick={() => showChanges(true)}>
              {t("archive")} · {number(archiveCount)}
            </button>
            <button type="button" aria-pressed={graphView} onClick={() => {
              setGraphView(true);
              if (compact && selected) setCompactDetail(true);
            }}>
              {t("changeGraph")}
            </button>
          </nav>
          <div
            className={`osb-layout${compact ? " osb-compact" : ""}${compact && compactDetail ? " osb-compact-detail" : ""}`}
          >
            <aside className="osb-sidebar">
              <Input
                aria-label={t("searchChanges")}
                placeholder={t("findChange")}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              <div className="osb-section-name">{t("changes")}</div>
              {compact && changes.error && (
                <Message error>{changes.error}</Message>
              )}
              {compact && !changes.data && !changes.error && (
                <Message>{t("loadingChanges")}</Message>
              )}
              <div className="osb-changes">
                {matching.map((change) => (
                  <button
                    className={`osb-change${change.total > 0 && change.done === change.total && !change.error ? " osb-completed" : ""}`}
                    key={change.id}
                    aria-pressed={selected?.id === change.id}
                    onClick={() => {
                      setChangeId(change.id);
                      if (compact) setCompactDetail(true);
                    }}
                  >
                    <strong>{change.title}</strong>
                    <small>{change.id}</small>
                    {change.bslFlow && change.bslFlow.enabled !== false ? <BslFlowReviewStatus flow={change.bslFlow} /> : <div className="osb-change-foot">
                      <span
                        className="osb-task-progress"
                        title={taskCount(change.total)}
                        role="progressbar"
                        aria-label={t("taskProgress")}
                        aria-valuemin={0}
                        aria-valuemax={change.total || 1}
                        aria-valuenow={change.done}
                      >
                        <i
                          style={{
                            width: `${change.total ? (change.done / change.total) * 100 : 0}%`,
                          }}
                        />
                      </span>
                      <span>
                        {change.error
                          ? t("error")
                          : change.total
                            ? `${number(change.done)} / ${number(change.total)}`
                            : t("noTasks")}
                      </span>
                    </div>}
                    <div className="osb-change-meta">
                      {change.total > 0 &&
                        change.done === change.total &&
                        !change.error && (
                          <span className="osb-completion">
                            ✓ {t("completed")}
                          </span>
                        )}
                      <ThreadIndicator threads={change.threads} />
                    </div>
                  </button>
                ))}
              </div>
              {changes.data && !matching.length && (
                <Message>
                  {changes.data.missing ? t("notInitialized") : t("noChanges")}
                </Message>
              )}
            </aside>
            <div className="osb-detail">
              {compact && compactDetail && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="osb-back"
                  onClick={() => setCompactDetail(false)}
                >
                  {t("allChanges")}
                </Button>
              )}
              {changes.error && (
                <Message error>
                  {changes.error}
                  <Button variant="link" size="sm" onClick={refreshFiles}>
                    {t("retry")}
                  </Button>
                </Message>
              )}
              {!changes.data && !changes.error && (
                <Message>{t("loadingChanges")}</Message>
              )}
              {archiveNotice?.scope === refreshScope && effectiveArchived && (
                <Message>
                  {t("archiveDone", { id: archiveNotice.receipt.changeId })}
                  {!!archiveNotice.receipt.linkFailures && <p>{t("archiveLinkFailures", { count: number(archiveNotice.receipt.linkFailures) })}</p>}
                  {!archiveNotice.receipt.refreshed && <p>{t("archiveRefreshNeeded")}</p>}
                  {archiveNotice.receipt.warnings.map((warning, index) => <p key={index}>{warning}</p>)}
                </Message>
              )}
              {selected && changes.data && (!compact || compactDetail) && (
                <ChangeDetail
                  key={JSON.stringify([
                    source.id,
                    changes.data.source.storeId,
                    changes.data.source.rootPath,
                    selected.id,
                    threadId,
                  ])}
                  rpc={rpc}
                  source={source}
                  planningSource={changes.data.source}
                  change={selected}
                  threadId={threadId}
                  graphView={graphView}
                  watchIssue={changes.data.watchError ?? changes.error ?? refreshError}
                  onRefresh={refreshFiles}
                  onArchived={(receipt) => {
                    if (latestRefresh.current.scope !== refreshScope) return;
                    setArchiveNotice({ scope: refreshScope, receipt });
                    setArchived(true);
                    setChangeId(receipt.changeId);
                    setQuery("");
                    setCompactDetail(true);
                  }}
                />
              )}
              {changes.data && !selected && (
                <Message>
                  {changes.data.missing
                    ? t("noOpenSpecDirectory")
                    : t("emptySection")}
                </Message>
              )}
            </div>
          </div>
        </>)}
      </div>
    </TooltipProvider>
  );
}

function NavigationPage({ subPath }: PluginNavPanelProps) {
  return (
    <I18nProvider>
      <OpenSpecPage subPath={subPath} />
    </I18nProvider>
  );
}
function SpecificationsPage({ subPath }: PluginNavPanelProps) {
  return <I18nProvider><OpenSpecPage subPath={subPath} specifications /></I18nProvider>;
}
function ThreadSpecificationsPanel({ threadId }: { threadId: string }) {
  return <I18nProvider><OpenSpecPage threadId={threadId} specifications /></I18nProvider>;
}
function ThreadPanel({ threadId }: { threadId: string }) {
  return (
    <I18nProvider>
      <OpenSpecPage threadId={threadId} />
    </I18nProvider>
  );
}

export default definePluginApp((app) => {
  app.experimental_icons.register({ name: "openspec.book", component: ({ className }) => <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 5v16M12 5C9 2.5 5 2.5 2 4v15c3-1.5 7-1.5 10 1 3-2.5 7-2.5 10-1V4c-3-1.5-7-1.5-10 1Z"/><path d="M5 7h3M5 11h3M16 7h3M16 11h3"/></svg> });
  app.slots.navPanel({
    id: "openspec",
    title: "OpenSpec BSL Flow · Changes",
    icon: "ListTodo",
    path: "openspec",
    component: NavigationPage,
  });
  app.slots.navPanel({ id: "specifications", title: "OpenSpec BSL Flow · Specs", icon: "openspec.book", path: "specifications", component: SpecificationsPage });
  app.slots.experimental_tab({
    context: { kind: "thread" },
    availability: "action",
    id: "change",
    title: "OpenSpec BSL Flow · Changes",
    icon: "ListTodo",
    component: ThreadPanel,
    layout: "flush",
  });
  app.slots.experimental_tab({
    context: { kind: "thread" },
    availability: "action",
    id: "specifications",
    title: "OpenSpec BSL Flow · Specs",
    icon: "openspec.book",
    component: ThreadSpecificationsPanel,
    layout: "flush",
  });
});
