import {
  PlanError,
  buildTidyOperations,
  estimatePlan,
  planFromOperations,
  type AgentPlan,
  type PlanEstimate,
  type TidyStrategy,
} from "@remo/agent-plan";
import { boardFacts } from "./agentPlan";
import type { BoardDocument } from "./board";

/** The layouts the room computes by itself; only "by meaning" asks an agent (ADR-379). */
export type LocalTidyStrategy = Exclude<TidyStrategy, "meaning">;

export interface TidyPlan {
  plan: AgentPlan;
  estimate: PlanEstimate;
  /** The layout actually used, after `auto`. */
  strategy: TidyStrategy;
  /** What `applyAgentPlan` may move. */
  allowedIds: string[];
}

/** The ceiling of a tidy is its own sentence: "select fewer", not "the plan is large". */
function withTidyCeiling<T>(build: () => T): T {
  try {
    return build();
  } catch (error) {
    if (!(error instanceof PlanError) || error.code !== "PLAN_TOO_LARGE") throw error;
    throw new PlanError("TIDY_TOO_LARGE", error.message);
  }
}

/**
 * Tidy a selection without an agent: the same engine, contract and refusals as the agent's
 * task (ADR-143), computed from the open document. Writes nothing; `applyAgentPlan` does,
 * after the person has seen the preview.
 */
export function planTidy(
  board: BoardDocument,
  selectionIds: readonly string[],
  strategy: LocalTidyStrategy,
): TidyPlan {
  const { built, plan } = withTidyCeiling(() => {
    const operations = buildTidyOperations(board.doc, { selectionIds, strategy });
    return {
      built: operations,
      plan: planFromOperations(operations.operations, {
        ...boardFacts(board),
        allowedIds: operations.selectionIds,
      }),
    };
  });
  plan.warnings = [...built.warnings, ...plan.warnings];
  return {
    plan,
    estimate: { ...estimatePlan(plan), warnings: plan.warnings },
    strategy: built.strategy,
    allowedIds: built.selectionIds,
  };
}
