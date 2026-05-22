// Drop State Machine — Drop-level transition table + canTransition + transition.
//
// The shape is:
//   (currentState, event, ctx) → newState | throw IllegalTransitionError
//
// The transition table is the single source of truth for legal edges; the
// guards file holds the predicates each edge consults. Callers persist the
// returned state themselves — this module never touches I/O.

import { IllegalTransitionError } from "./errors";
import {
  allAssetsTerminal,
  hasAtLeastOneAsset,
  hasNoPendingReviewBindings,
  isArchiveEligible,
} from "./guards";
import type {
  DropEvent,
  DropEventKind,
  DropLike,
  DropState,
  DropTransitionContext,
} from "./types";

type GuardResult = { ok: true } | { ok: false; reason: string };

interface DropTransitionRule {
  readonly to: DropState;
  readonly check?: (
    drop: DropLike,
    event: DropEvent,
    ctx: DropTransitionContext,
  ) => GuardResult;
}

// (state, eventKind) → rule. Absence of an entry means the edge is illegal.
const TABLE: Readonly<
  Record<DropState, Partial<Record<DropEventKind, DropTransitionRule>>>
> = {
  DRAFT: {
    LOCK_SCOPE: { to: "SCOPED" },
  },
  SCOPED: {
    MINT_FIRST_PRESIGN: { to: "UPLOADING" },
  },
  UPLOADING: {
    PROCESS_REQUESTED: {
      to: "PROCESSING",
      check: (_d, _e, ctx) =>
        hasAtLeastOneAsset(ctx.assets)
          ? { ok: true }
          : {
              ok: false,
              reason:
                "cannot move UPLOADING → PROCESSING with zero assets; at least one photo must exist",
            },
    },
    ALL_UPLOADS_DONE: {
      to: "PROCESSING",
      check: (_d, _e, ctx) =>
        hasAtLeastOneAsset(ctx.assets)
          ? { ok: true }
          : {
              ok: false,
              reason:
                "cannot move UPLOADING → PROCESSING with zero assets; at least one photo must exist",
            },
    },
  },
  PROCESSING: {
    ADD_MORE_PHOTOS: { to: "UPLOADING" },
    PIPELINE_DRAINED: {
      to: "COMPLETED",
      check: (_d, _e, ctx) => {
        if (!allAssetsTerminal(ctx.assets)) {
          return {
            ok: false,
            reason:
              "cannot move PROCESSING → COMPLETED: one or more assets are still in-flight (not BOUND/REJECTED/FAILED)",
          };
        }
        if (!hasNoPendingReviewBindings(ctx.bindings)) {
          return {
            ok: false,
            reason:
              "cannot move PROCESSING → COMPLETED: pending reviews remain (a binding has reviewState PENDING_REVIEW)",
          };
        }
        return { ok: true };
      },
    },
  },
  COMPLETED: {
    ARCHIVE: {
      to: "ARCHIVED",
      check: (drop, event, ctx) => {
        const merchantInitiated =
          event.kind === "ARCHIVE" && event.merchantInitiated === true;
        return isArchiveEligible(drop, ctx.now, merchantInitiated)
          ? { ok: true }
          : {
              ok: false,
              reason:
                "drop is not old enough to archive automatically (30-day inactivity window not yet reached) and the ARCHIVE event was not flagged merchantInitiated",
            };
      },
    },
  },
  ARCHIVED: {},
};

// Look up the rule (and the event kind that owns it) whose destination
// matches `to`. Multiple events may share a destination (UPLOADING →
// PROCESSING is reachable via either PROCESS_REQUESTED or ALL_UPLOADS_DONE);
// their guards are identical by construction, so the first match is
// sufficient for canTransition.
function findRuleAndEvent(
  from: DropState,
  to: DropState,
):
  | { rule: DropTransitionRule; eventKind: DropEventKind }
  | undefined {
  const eventMap = TABLE[from];
  for (const eventKind of Object.keys(eventMap) as DropEventKind[]) {
    const rule = eventMap[eventKind];
    if (rule && rule.to === to) {
      return { rule, eventKind };
    }
  }
  return undefined;
}

export function canTransition(
  from: DropState,
  to: DropState,
  ctx: DropTransitionContext,
): boolean {
  const match = findRuleAndEvent(from, to);
  if (!match) {
    return false;
  }
  const { rule, eventKind } = match;
  if (!rule.check) {
    return true;
  }
  // canTransition reports *automatic* eligibility — it does not consult the
  // merchantInitiated flag. Callers who want to force a transition do so by
  // calling `transition` with the explicit event.
  const probeEvent: DropEvent =
    eventKind === "ARCHIVE" ? { kind: "ARCHIVE" } : ({ kind: eventKind } as DropEvent);
  const result = rule.check(ctx.drop, probeEvent, ctx);
  return result.ok;
}

export function transition(
  drop: DropLike,
  event: DropEvent,
  ctx: DropTransitionContext,
): DropState {
  const eventMap = TABLE[drop.state];
  const rule = eventMap[event.kind];
  if (!rule) {
    throw new IllegalTransitionError(
      drop.state,
      drop.state,
      `no legal transition from ${drop.state} on event ${event.kind}`,
    );
  }
  if (rule.check) {
    const result = rule.check(drop, event, ctx);
    if (!result.ok) {
      throw new IllegalTransitionError(drop.state, rule.to, result.reason);
    }
  }
  return rule.to;
}
