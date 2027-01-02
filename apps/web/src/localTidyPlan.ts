import { planTidy, type BoardDocument, type LocalTidyStrategy, type TidyStrategy } from "@remo/doc";
import type { AgentPlanSource, AgentPlanStatus } from "./agentPlanApi";

export function isLocalTidy(strategy: TidyStrategy): strategy is LocalTidyStrategy {
  return strategy !== "meaning";
}

/**
 * A tidy the room computes by itself (ADR-379), in the shape the plan panel already reads.
 *
 * Nothing leaves the browser: there is no task, no agent and nobody else to approve, so the
 * decision lives here until the panel closes. The apply is the same local transaction.
 */
export function localTidySource(board: BoardDocument, selectionIds: readonly string[], first: LocalTidyStrategy): AgentPlanSource {
  let strategy = first;
  let status: AgentPlanStatus = "proposed";
  const planId = "local-tidy";
  const lay = (next: LocalTidyStrategy) => {
    const built = planTidy(board, selectionIds, next);
    strategy = next;
    return built;
  };
  const settle = <S extends AgentPlanStatus>(next: S) => {
    status = next;
    return { status: next, planId };
  };
  return {
    taskPlan: async (taskId) => {
      const built = lay(strategy);
      return {
        task: { id: taskId, status: "awaiting_approval", intent: "", skillSlug: "tidy-selection" },
        plan: built.plan,
        estimate: built.estimate,
        status,
        planId,
        proposedAt: null,
        approvedAt: null,
        appliedAt: null,
        rejectedAt: null,
        rejectionReason: null,
        file: null,
        selection: {
          ids: built.allowedIds,
          counts: {
            selected: selectionIds.length, expanded: built.allowedIds.length, included: 0, texts: 0,
            connectors: 0, chars: 0, empty: 0, duplicates: 0, frames: 0, groups: 0,
          },
          truncated: false,
        },
        // What "auto" turned out to be, as the agent's plan names it.
        strategy: built.strategy,
        agent: null,
      };
    },
    relayout: async (_taskId, next) => {
      const built = lay(isLocalTidy(next) ? next : "auto");
      return {
        plan: built.plan,
        estimate: built.estimate,
        status,
        planId,
        strategy: built.strategy,
        requestedStrategy: next,
      };
    },
    approve: async () => settle("approved"),
    reject: async () => settle("rejected"),
    applied: async () => settle("applied"),
  };
}
