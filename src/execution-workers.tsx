import { useBbNavigate, useRpc, useSdk, experimental_useRpcQuery as useRpcQuery } from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useState } from "react";
import { rpcContract } from "./contract";
import type { ExecutionWorkerScope, WorkerTurn } from "./execution-assignment-model";
import { useI18n } from "./i18n-react";
import { localizedError } from "./plugin-error";
import { useQuery } from "./use-query";

export function ExecutionWorkers({ scope, nodeId, nodeIds, readOnly }: {
  scope: ExecutionWorkerScope;
  nodeId?: string;
  nodeIds: string[];
  readOnly: boolean;
}) {
  const { t, locale } = useI18n();
  const sdk = useSdk();
  const navigate = useBbNavigate();
  const rpc = useRpc<typeof rpcContract>();
  const query = useRpcQuery({ contract: rpcContract, method: "executionWorkers", input: scope });
  const [workerId, setWorkerId] = useState("");
  const [turnId, setTurnId] = useState("");
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string>();
  const workers = query.data ?? [];
  const ids = [scope.parentThreadId, ...workers.map((worker) => worker.id)].join("\n");
  const refetch = query.refetch;
  const loadTurns = useCallback(() => rpc.call("executionWorkerTurns", {
    environmentId: scope.environmentId, changeId: scope.changeId, storeId: scope.storeId,
    parentThreadId: scope.parentThreadId, workerThreadId: workerId,
  }), [rpc, scope.environmentId, scope.changeId, scope.storeId, scope.parentThreadId, workerId]);
  const turns = useQuery(workerId ? loadTurns : null);
  const refreshTurns = turns.refresh;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const disposers = ids.split("\n").map((threadId) => sdk.subscribe({ threadId, event: "thread:changed", callback: () => {
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        void refetch();
        if (workerId) refreshTurns();
      }, 250);
    } }));
    return () => { clearTimeout(timer); disposers.forEach((dispose) => dispose()); };
  }, [ids, refetch, refreshTurns, sdk, workerId]);
  const subjects = workers.flatMap((worker) => worker.assignments.filter((assignment) => assignment.nodeId === nodeId)
    .map((assignment) => ({ worker, assignment })));
  const unassigned = workers.filter((worker) => !worker.assignments.some(({ nodeId: id }) => nodeIds.includes(id)));
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" });
  const turnLabel = ({ id, at, status }: WorkerTurn) =>
    `${date.format(at)} · ${t(`flow.workers.turn.${status}`)} · ${id}`;
  const threadStatus = (status: string) => status === "active" ? t("flow.workers.turn.active")
    : status === "idle" ? t("flow.workers.thread.idle") : status;

  async function save() {
    if (!nodeId || !workerId || !turnId) return;
    setSaving(true);
    setFailure(undefined);
    try {
      await rpc.call("assignExecution", { ...scope, nodeId, workerThreadId: workerId, turnId });
      setTurnId("");
      await refetch();
    } catch (cause) {
      setFailure(localizedError(cause, locale));
    } finally {
      setSaving(false);
    }
  }

  return <div className="osb-execution-workers">
    {query.error && <p role="status">{localizedError(query.error.message, locale)}</p>}
    {nodeId && <section aria-label={t("flow.workers.attempts")} className="osb-execution-attempts">
      <h3>{t("flow.workers.attempts")}</h3>
      {!!query.data && !subjects.length && <p>{t("flow.workers.noAttempts")}</p>}
      {subjects.map(({ worker, assignment }) => <article key={assignment.assignmentId} data-assignment-id={assignment.assignmentId} data-turn-id={assignment.turnId}>
        <strong>{worker.title}</strong>
        <div>{assignment.turn
          ? turnLabel(assignment.turn)
          : `${t("flow.workers.turn.unknown")} · ${assignment.turnId}`}</div>
        <div>{t("flow.workers.threadStatus", { status: threadStatus(worker.status) })} · {worker.providerId}{worker.environment ? ` · ${worker.environment}` : ""}</div>
        <code className="osb-assignment-id" title={assignment.assignmentId}>{t("flow.workers.assignment", { id: assignment.assignmentId })}</code>
        <button type="button" onClick={() => navigate.toThread(worker.id)}>{t("flow.workers.open")}</button>
      </article>)}
      {!readOnly && !!workers.length && <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <label>{t("flow.workers.childLabel")}
          <select value={workerId} onChange={(event) => { setWorkerId(event.target.value); setTurnId(""); setFailure(undefined); }}>
            <option value="">{t("flow.workers.choose")}</option>
            {workers.map((worker) => <option key={worker.id} value={worker.id}>{worker.title}</option>)}
          </select>
        </label>
        {workerId && <label>{t("flow.workers.turnLabel")}
          <select value={turnId} onChange={(event) => setTurnId(event.target.value)}>
            <option value="">{t("flow.workers.choose")}</option>
            {turns.data?.map((turn) => <option key={turn.id} value={turn.id}>{turnLabel(turn)}</option>)}
          </select>
        </label>}
        {turns.error && <p role="status">{localizedError(turns.error, locale)}</p>}
        {failure && <p role="status">{failure}</p>}
        <button type="submit" disabled={!workerId || !turnId || saving}>{t("flow.workers.bind")}</button>
      </form>}
    </section>}
    {!!unassigned.length && <details open>
      <summary>{t("flow.workers.unassigned")}</summary>
      <ul>{unassigned.map((worker) => <li key={worker.id}>
        <button type="button" onClick={() => navigate.toThread(worker.id)}>{worker.title}</button>
        <small>{threadStatus(worker.status)} · {worker.providerId}{worker.environment ? ` · ${worker.environment}` : ""}</small>
      </li>)}</ul>
    </details>}
  </div>;
}
