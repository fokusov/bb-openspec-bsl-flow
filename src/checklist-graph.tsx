import { useI18n } from "./i18n-react";
import { standardArtifactKinds, type Change, type TaskGroup } from "./model";

export function ChecklistGraph({ groups, artifacts }: {
  groups: TaskGroup[];
  artifacts: Change["artifacts"];
}) {
  const { t, number } = useI18n();
  const tasks = (group: TaskGroup) => group.tasks.map((task, index) => (
    <li key={index} data-state={task.done ? "completed" : "pending"}>
      {task.number && <code>{task.number} </code>}{task.title}
      <small className="osb-checklist-state">{t(task.done ? "completed" : "notCompleted")}</small>
    </li>
  ));
  return (
    <section className="osb-checklist-graph" aria-label={t("checklistGraph.title")}>
      <h2>{t("checklistGraph.title")}</h2>
      {!groups.length ? (
        <ol className="osb-ordered-graph">
          <li>
            <b>{t("checklistGraph.artifacts")}</b>
            <ul className="osb-checklist-artifacts">
              {artifacts.filter(({ kind }) => kind !== "tasks" && standardArtifactKinds.some((standard) => standard === kind)).map(({ kind, paths }) => (
                <li key={kind}><span>{t(`artifact.${kind}`)}</span><small>{t(paths.length ? "fileExists" : "fileMissing")}</small></li>
              ))}
            </ul>
          </li>
          <li><b>{t("tasks")}</b><small>{t("noTasksYet")}</small></li>
        </ol>
      ) : <>
        <p className="osb-flow-note">{t("checklistGraph.source")}</p>
        {groups.length === 1 ? <ol className="osb-ordered-graph">{tasks(groups[0])}</ol> : (
          <ol className="osb-ordered-graph">
            {groups.map((group, index) => {
              const done = group.tasks.filter((task) => task.done).length;
              return <li key={index} data-state={done === group.tasks.length ? "completed" : "pending"}>
                <details>
                  <summary>
                    <b>{group.title || t("tasks")}</b> <small>{number(done)} / {number(group.tasks.length)}</small>
                  </summary>
                  <ol className="osb-checklist-items">{tasks(group)}</ol>
                </details>
              </li>;
            })}
          </ol>
        )}
      </>}
    </section>
  );
}
