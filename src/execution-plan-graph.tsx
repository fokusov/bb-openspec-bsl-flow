import dagre from "@dagrejs/dagre";
import { MarkerType, Position, type Edge, type Node } from "@xyflow/react";
import { useMemo, useState } from "react";
import type { ExecutionArtifact, ExecutionObservations, ExecutionPlan, ExecutionPlanTask } from "./execution-plan-model";
import { useI18n } from "./i18n-react";
import type { ExecutionWorkerScope } from "./execution-assignment-model";
import { ExecutionWorkers } from "./execution-workers";
import { ExecutionGraphCanvas } from "./execution-graph-canvas";

const width = 168;
const height = 72;

function layout(tasks: ExecutionPlanTask[]) {
  const graph = new dagre.graphlib.Graph().setDefaultEdgeLabel(() => ({}));
  graph.setGraph({ rankdir: "TB", nodesep: 44, ranksep: 60 });
  for (const task of tasks) graph.setNode(task.id, { width, height });
  const edges: Edge[] = tasks.flatMap((task) => [...task.depends_on].sort().map((source) => {
    graph.setEdge(source, task.id);
    return { id: `${source}-${task.id}`, source, target: task.id, type: "smoothstep", markerEnd: { type: MarkerType.ArrowClosed } };
  }));
  dagre.layout(graph);
  const nodes: Node[] = tasks.map(({ id, goal }) => {
    const point = graph.node(id);
    return {
      id, className: "osb-execution-node", ariaLabel: `${id}: ${goal}`,
      position: { x: point.x - width / 2, y: point.y - height / 2 },
      sourcePosition: Position.Bottom, targetPosition: Position.Top,
      style: { width, height }, data: { goal },
    };
  });
  return { nodes, edges };
}

export function ExecutionPlanGraph({ plan, scope, readOnly, observations, onOpen }: {
  plan: Extract<ExecutionPlan, { status: "ready" }>;
  scope?: ExecutionWorkerScope;
  readOnly: boolean;
  observations?: ExecutionObservations | null;
  onOpen: (artifact: ExecutionArtifact) => void;
}) {
  const { tasks, criteria } = plan;
  const { t } = useI18n();
  const [selectedId, setSelectedId] = useState<string>();
  const sortedTasks = useMemo(() => [...tasks].sort((a, b) => a.id.localeCompare(b.id)), [tasks]);
  const { nodes, edges } = useMemo(() => layout(sortedTasks), [sortedTasks]);
  const selected = tasks.find((task) => task.id === selectedId);
  const conflict = observations?.evidenceConflict;
  const evidence = useMemo(() => new Map(
    observations?.evidenceConflict ? [] : observations?.evidence.map((item) => [item.id, item]),
  ), [observations]);
  const selectedEvidence = selected && evidence.get(selected.id);
  const displayNodes = useMemo(() => nodes.map((node) => {
    const status = evidence.get(node.id)?.status;
    const label = status && t(`flow.graph.state.${status}`);
    return {
      ...node,
      className: status ? `${node.className} osb-execution-${status}` : node.className,
      ariaLabel: label ? `${node.ariaLabel} · ${label}` : node.ariaLabel,
      data: { label: <div className="osb-execution-node-label">
        <b>{node.id}</b>
        <span className="osb-execution-node-goal">{String(node.data.goal)}</span>
        {label && <small>{label}</small>}
      </div> },
      selected: node.id === selectedId,
    };
  }), [nodes, selectedId, evidence, t]);
  const topology = JSON.stringify(sortedTasks.map(({ id, depends_on }) => [id, [...depends_on].sort()]));
  return (
    <section className="osb-execution-plan" aria-label={t("flow.graph.title")}>
      <h2>{t("flow.graph.title")}</h2>
      <ExecutionGraphCanvas key={topology} nodes={displayNodes} edges={edges} onSelect={setSelectedId} />
      {conflict && <p role="status">{t("flow.graph.evidenceConflict")}</p>}
      {selected && (
        <div className="osb-execution-selection" aria-live="polite">
          <p><code>{selected.id}</code> {selected.goal}</p>
          {selected.depends_on.length > 0 && <small>{t("flow.graph.dependencies", { ids: selected.depends_on.join(", ") })}</small>}
          {!!selected.verify?.length && (
            <section className="osb-execution-criteria" aria-label={t("flow.graph.criteriaTitle")}>
              <b>{t("flow.graph.criteriaTitle")}</b>
              {selected.verify.map((id) => {
                const criterion = criteria?.find((item) => item.id === id);
                const result = selectedEvidence?.verify?.find((item) => item.id === id)?.result;
                return <div key={id} className="osb-criterion">
                  <code>{id}</code>{criterion && <small>{criterion.requirement} · {criterion.type} · verification.yaml</small>}
                  {criterion ? <dl>{Object.entries(criterion.expect).map(([key, value]) =>
                    <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl> :
                    <small>{t("flow.graph.criterionUnavailable")}</small>}
                  {result && <p>{t("flow.graph.criterionObserved", { result })}</p>}
                </div>;
              })}
            </section>
          )}
          {selectedEvidence && (
            <div className="osb-execution-evidence">
              <b>{t(`flow.graph.state.${selectedEvidence.status}`)}</b>
              {selectedEvidence.reason && <p>{selectedEvidence.reason}</p>}
              <button type="button" className="osb-evidence-link"
                onClick={() => onOpen({ kind: "evidence", nodeId: selected.id })}>{t("flow.graph.evidenceSource")}</button>
              <small>{t("flow.graph.evidenceUnconfirmed")}</small>
            </div>
          )}
        </div>
      )}
      {scope && <ExecutionWorkers scope={scope} nodeId={selected?.id} nodeIds={tasks.map(({ id }) => id)} readOnly={readOnly} />}
      <details>
        <summary>{t("flow.graph.list")}</summary>
        <ul>{sortedTasks.map(({ id, goal, depends_on }) => (
          <li key={id}>
            <button type="button" onClick={() => setSelectedId(id)} aria-pressed={selected?.id === id}>{id} · {goal}</button>
            {depends_on.length > 0 && <small>{t("flow.graph.dependencies", { ids: depends_on.join(", ") })}</small>}
          </li>
        ))}</ul>
      </details>
    </section>
  );
}
