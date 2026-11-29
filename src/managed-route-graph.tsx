import { MarkerType, Position, type Node } from "@xyflow/react";
import { useCallback, useMemo, useState } from "react";
import { ExecutionGraphCanvas } from "./execution-graph-canvas";
import { useI18n } from "./i18n-react";
import type { ManagedTaskEnvelope } from "./managed-task-contract";
import type { ExecutionArtifact } from "./execution-plan-model";
import { managedRouteView } from "./managed-route-model";

const knownStages = ["inspect", "spec", "spec_review", "implement", "code_review", "verify", "diagnose", "acceptance"] as const;
function knownStage(id: string): id is (typeof knownStages)[number] {
  return knownStages.some((stage) => stage === id);
}

export function ManagedRouteGraph({ task, onOpen }: {
  task: ManagedTaskEnvelope;
  onOpen: (artifact: ExecutionArtifact) => void;
}) {
  const { t } = useI18n();
  const route = useMemo(() => managedRouteView(task), [task]);
  const [selection, setSelection] = useState<string>();
  const selected = route.stages.find(({ id }) => id === selection) ??
    route.stages.find(({ id }) => id === task.stage) ?? route.stages[0];
  const title = useCallback((id: string) => knownStage(id) ? t(`managedRoute.stage.${id}`) : id, [t]);
  const terminal = ["completed", "failed", "cancelled"].includes(task.status);
  const labels = useMemo(() => route.stages.map(({ id, latest, extra }) => {
    if (id === task.stage) return { id, tone: task.status, text: t(`managedStatus.${task.status}`) };
    if (id === task.next_stage && !terminal) return { id, tone: "next", text: t("managedRoute.next") };
    if (latest) return {
      id, tone: latest.fresh && latest.outcome === "PASS" ? "passed" : "observed",
      text: latest.fresh ? latest.outcome : t("managedEvidenceUnconfirmed"),
    };
    return { id, tone: "planned", text: t(extra ? "managedRoute.extra" : "managedRoute.noEvidence") };
  }), [route, task.stage, task.next_stage, task.status, terminal, t]);
  const width = 212;
  const height = 54;
  const nodes: Node[] = useMemo(() => labels.map(({ id, tone, text }, index) => ({
    id, position: { x: 0, y: index * 88 },
    className: `osb-execution-node osb-managed-node osb-managed-node-${tone}${id === task.stage ? " osb-managed-node-current" : ""}`,
    ariaLabel: `${title(id)} · ${text}`,
    sourcePosition: Position.Bottom, targetPosition: Position.Top, style: { width, height },
    selected: id === selected?.id,
    data: { label: <div className="osb-execution-node-label"><b>{title(id)}</b><small>{text}</small></div> },
  })), [labels, task.stage, selected?.id, title]);
  const edges = useMemo(() => route.transitions.map(({ source, target }) => ({
    id: `${source}-${target}`, source, target, markerEnd: { type: MarkerType.ArrowClosed },
  })), [route]);
  if (!selected) return null;
  const result = task.history?.result;
  return (
    <section className="osb-execution-plan osb-managed-route" aria-label={t("managedRoute.title")}>
      <h2>{t("managedRoute.title")}</h2>
      {!route.confirmed && <p className="osb-flow-note">{t("managedRoute.partial")}</p>}
      <ExecutionGraphCanvas key={JSON.stringify([route.confirmed, route.stages.map(({ id }) => id)])}
        className="osb-managed-canvas" nodes={nodes} edges={edges} onSelect={setSelection} keepSelection />
      <div className="osb-managed-stage" aria-live="polite">
        <b>{title(selected.id)}</b> <code>{selected.id}</code>
        {selected.extra && <small>{t("managedRoute.extra")}</small>}
        {selected.id === task.stage && <p>{t(`managedStatus.${task.status}`)} · <code>{task.next_action}</code></p>}
        {selected.id === task.stage && !!task.blockers.length && <p>{t("managedTaskBlockers", { blockers: task.blockers.join(" · ") })}</p>}
        {!!selected.attempts.length && (
          <ul>{selected.attempts.map((attempt) => (
            <li key={attempt.attempt_id}>
              {attempt.outcome} · {t(attempt.fresh ? "managedEvidenceFresh" : "managedEvidenceUnconfirmed")}
              {result?.attemptId === attempt.attempt_id && (
                <button type="button" className="osb-evidence-link"
                  onClick={() => onOpen({ kind: "managedResult", taskId: task.task_id, attemptId: result.attemptId, sha256: result.file.sha256 })}>
                  {t("managedResultFile")}</button>
              )}
            </li>
          ))}</ul>
        )}
        {!selected.attempts.length && task.history !== null && <small>{t("managedRoute.noEvidence")}</small>}
      </div>
      {task.history === null && <p className="osb-managed-history">{t("managedHistoryUnavailable")}</p>}
      <details>
        <summary>{t("managedRoute.list")}</summary>
        <ol>{labels.map(({ id, text }) => <li key={id}>
          <button type="button" aria-pressed={selected.id === id} onClick={() => setSelection(id)}>{title(id)} · {text}</button>
        </li>)}</ol>
      </details>
    </section>
  );
}
