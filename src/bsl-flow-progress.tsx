import type { BslFlow } from "./bsl-flow-model";
import type { ExecutionArtifact, ExecutionObservations } from "./execution-plan-model";
import { useI18n } from "./i18n-react";

export function BslFlowReviewStatus({ flow }: { flow: BslFlow }) {
  const { t } = useI18n();
  return (
    <span className="osb-flow-chip" data-state={flow.review}>
      {t("flow.reviewSummary", { state: t(`flow.review.${flow.review}`) })}
    </span>
  );
}

export function BslFlowProgress({ flow, observations, onOpen }: {
  flow: BslFlow;
  observations?: ExecutionObservations | null;
  onOpen: (artifact: ExecutionArtifact) => void;
}) {
  const { t } = useI18n();
  const review = flow.review;
  const verification = observations?.verification;
  const blocker = observations?.evidenceConflict ? undefined :
    observations?.evidence.find(({ status }) => status === "blocked");
  return (
    <section className="osb-flow" aria-label={t("flow.stages")}>
      <h2>{t("flow.workProgress")}</h2>
      <ol className="osb-flow-stages osb-ordered-graph">
        <li data-state={flow.spec ? "available" : "missing"}>
          <b>{t("flow.spec")}</b>
          <span>{t(flow.spec ? "flow.available" : "flow.missing")}</span>
        </li>
        <li data-state={review}>
          <b>{t("flow.review")}</b>
          <span>{t(`flow.review.${review}`)}</span>
        </li>
        <li data-state={blocker && "blocked"}>
          <b>{t("flow.implementation")}</b>
          <span>{blocker ? `${blocker.id} · ${t("flow.graph.state.blocked")}` : t("flow.unconfirmed")}</span>
        </li>
        <li data-state={verification?.state === "current" ? verification.verdict : verification?.state}>
          <b>{t("flow.verification")}</b>
          <span aria-live="polite">
            {verification?.state === "stale" ? t("flow.verificationStale") :
              verification?.verdict ?? t("flow.unconfirmed")}
            {verification?.verdict && verification.state === "revision-missing" &&
              <small>{t("flow.verificationRevisionMissing")}</small>}
            {verification?.verdict && verification.state === "unconfirmed" &&
              <small>{t("flow.verificationUnconfirmed")}</small>}
          </span>
          {verification && <button type="button" className="osb-evidence-link"
            onClick={() => onOpen({ kind: "verification" })}>{t("flow.verificationSource")}</button>}
        </li>
      </ol>
      {review !== "passed" && review !== "optional" && (
        <p className="osb-flow-note">{t(`flow.reason.${review}`)}</p>
      )}
      {blocker && <p className="osb-flow-note">
        <code>{blocker.id}</code> · {blocker.reason}{" "}
        <button type="button" className="osb-evidence-link" onClick={() => onOpen({ kind: "evidence", nodeId: blocker.id })}>
          {t("flow.graph.evidenceSource")}
        </button>
      </p>}
    </section>
  );
}
