import type { ManagedTaskEnvelope } from "./managed-task-contract";

export function managedRouteView(task: ManagedTaskEnvelope) {
  const attempts = task.history?.attempts ?? [];
  const observed = [...new Set([
    ...attempts.map(({ stage }) => stage), task.stage, task.next_stage,
  ].filter((stage): stage is string => !!stage))];
  const route = task.route ?? observed;
  const extra = task.route ? observed.filter((stage) => !route.includes(stage)) : [];
  const stages = [...route, ...extra].map((id) => {
    const history = attempts.filter(({ stage }) => stage === id);
    return { id, attempts: history, latest: history.at(-1), extra: extra.includes(id) };
  });
  return {
    stages,
    confirmed: !!task.route,
    // An observed timeline has no authority to invent skipped transitions.
    transitions: task.route?.slice(1).map((target, index) => ({ source: route[index]!, target })) ?? [],
  };
}
