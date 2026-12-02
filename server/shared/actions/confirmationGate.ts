import type { Server as SocketIOServer } from "socket.io";
import { logEvent } from "./actionLog.ts";
import { emitAction } from "./bus.ts";
import { loadPendingActions, savePendingActions } from "./pendingStore.ts";

export interface Action {
  action_id: string;
  action_type: string;
  category: string;
  status: "pending" | "approved" | "rejected" | "expired" | "executing" | "completed" | "failed";
  risk_level: "low" | "medium" | "high" | "critical";
  summary: string;
  triggered_by: string;
  triggered_at: string;
  expires_at: string;
  preview: { type: string; content: string; metadata?: Record<string, unknown> };
  requires_typed_confirmation: boolean;
  confirmation_phrase: string | null;
  /**
   * Non-empty when the action preview contains content from canon files
   * marked `founder-only`. Surfaced in the Action Center so the Founder
   * can redact or override before approving.
   */
  confidential_hits?: string[];
  approved_at: string | null;
  rejected_at: string | null;
  executed_at: string | null;
  execution_result: unknown | null;
  error: string | null;
}

const pendingActions = new Map<string, Action>();
const expiryTimers = new Map<string, ReturnType<typeof setTimeout>>();
const MAX_CONFIRMATION_ATTEMPTS = 3;

// How long a pending action waits for review before it expires. The old
// fixed 5 minutes assumed a human watching the chat that produced the
// draft; unattended (scheduled) runs need drafts to survive until someone
// opens the Action Center. Override with ACTION_TTL_MINUTES.
const DEFAULT_ACTION_TTL_MINUTES = 24 * 60;
// setTimeout overflows above ~24.8 days; stay well under it.
const MAX_ACTION_TTL_MINUTES = 20 * 24 * 60;

export function actionTtlMs(): number {
  const parsed = Number(process.env.ACTION_TTL_MINUTES);
  const minutes =
    Number.isFinite(parsed) && parsed >= 1 ? parsed : DEFAULT_ACTION_TTL_MINUTES;
  return Math.min(minutes, MAX_ACTION_TTL_MINUTES) * 60_000;
}

function persist(): void {
  try {
    savePendingActions(Array.from(pendingActions.values()));
  } catch (err) {
    // Durability is best-effort: a full disk must not break approvals.
    console.warn(`[actions] failed to persist pending actions: ${(err as Error).message}`);
  }
}

/** Expire `action` when its `expires_at` passes. */
function armExpiry(action: Action, io: SocketIOServer): void {
  const delay = Math.max(0, new Date(action.expires_at).getTime() - Date.now());
  const timer = setTimeout(() => {
    const a = pendingActions.get(action.action_id);
    if (a && a.status === "pending") {
      a.status = "expired";
      logEvent(action.action_id, "expired");
      io.emit("action:expired", { action_id: action.action_id });
      emitAction("expired", { action_id: action.action_id });
      cleanup(action.action_id);

      // Resolve waiting caller as rejected
      const waiter = waitingCallers.get(action.action_id);
      if (waiter) {
        waiter.resolve(false);
        waitingCallers.delete(action.action_id);
      }
    }
  }, delay);
  // Don't let a long review window keep a script or test process alive.
  timer.unref();
  expiryTimers.set(action.action_id, timer);
}

/**
 * Reload actions that were pending when the server last stopped.
 *
 * Call once at startup. Already-expired items are dropped. Workflow
 * actions are dropped too: their post-approval runner lives in a closure
 * that did not survive the restart, so approving one would do nothing —
 * better to expire it visibly and let the agent re-propose.
 */
export function restorePendingActions(io: SocketIOServer): number {
  let restored = 0;
  for (const action of loadPendingActions()) {
    if (pendingActions.has(action.action_id) || action.status !== "pending") continue;
    const expired = new Date(action.expires_at).getTime() <= Date.now();
    if (expired || action.category === "workflow") {
      logEvent(action.action_id, "expired", {
        reason: expired ? "expired while server was down" : "workflow cannot resume after restart",
      });
      continue;
    }
    pendingActions.set(action.action_id, action);
    confirmationAttempts.set(action.action_id, 0);
    armExpiry(action, io);
    logEvent(action.action_id, "restored");
    restored++;
  }
  persist();
  return restored;
}

/** Test-only: forget in-memory state, as a process restart would. */
export function _resetForTests(): void {
  for (const timer of expiryTimers.values()) clearTimeout(timer);
  expiryTimers.clear();
  pendingActions.clear();
  confirmationAttempts.clear();
  waitingCallers.clear();
}
const confirmationAttempts = new Map<string, number>();

// Resolve/reject callbacks for waiting callers
const waitingCallers = new Map<
  string,
  { resolve: (approved: boolean) => void }
>();

export function getPendingActions(): Action[] {
  return Array.from(pendingActions.values());
}

export function getActionById(id: string): Action | undefined {
  return pendingActions.get(id);
}

export function requestConfirmation(
  action: Action,
  io: SocketIOServer
): Promise<boolean> {
  // Validate action
  if (!action.action_id || !action.action_type) {
    throw new Error("Malformed action: missing action_id or action_type");
  }

  if (pendingActions.has(action.action_id)) throw new Error("Duplicate action id");
  if (action.requires_typed_confirmation && !action.confirmation_phrase?.trim()) {
    throw new Error("Confirmation phrase is required");
  }

  // Set pending state
  action.status = "pending";
  action.expires_at = new Date(Date.now() + actionTtlMs()).toISOString();

  pendingActions.set(action.action_id, action);
  confirmationAttempts.set(action.action_id, 0);
  persist();
  logEvent(action.action_id, "created", { type: action.action_type });

  // Emit to all dashboard clients
  io.emit("action:pending", { action });
  // Server-side bus: outbound channel notifiers subscribe here.
  emitAction("pending", { action });

  armExpiry(action, io);

  return new Promise((resolve) => {
    waitingCallers.set(action.action_id, { resolve });
  });
}

export function approveAction(
  actionId: string,
  phrase: string | undefined,
  io: SocketIOServer
): { success: boolean; error?: string } {
  const action = pendingActions.get(actionId);
  if (!action) return { success: false, error: "Action not found or expired" };
  if (action.status !== "pending")
    return { success: false, error: `Action is ${action.status}, not pending` };

  // Typed confirmation check for high/critical
  if (action.requires_typed_confirmation && action.confirmation_phrase) {
    if (typeof phrase !== "string" || phrase.toLowerCase() !== action.confirmation_phrase.toLowerCase()) {
      const attempts = (confirmationAttempts.get(actionId) || 0) + 1;
      confirmationAttempts.set(actionId, attempts);

      if (attempts >= MAX_CONFIRMATION_ATTEMPTS) {
        const reason = "Max confirmation attempts exceeded";
        logEvent(actionId, "auto_rejected", { reason });
        rejectAction(actionId, reason);
        io.emit("action:rejected", { action_id: actionId, reason });
        return { success: false, error: "Max confirmation attempts exceeded. Action rejected." };
      }

      // Re-emit pending for retry
      io.emit("action:pending", { action });
      return {
        success: false,
        error: `Incorrect confirmation phrase. ${MAX_CONFIRMATION_ATTEMPTS - attempts} attempts remaining.`,
      };
    }
  }

  action.status = "approved";
  action.approved_at = new Date().toISOString();
  logEvent(actionId, "approved");
  emitAction("approved", { action_id: actionId });

  // All action handlers in this codebase do their work at PROPOSAL
  // time (handler returns content into the preview). There's no
  // separate post-approval execution step. So once approved, the
  // action is effectively complete — we just need to tell the UI.
  // Emit action:completed so the frontend moves the card from
  // "pending" → "completed".
  const completed = {
    action_id: actionId,
    result: {
      action_type: action.action_type,
      summary: action.summary,
      status: "completed",
    },
  };

  // Critical actions: 10-second delay before completion
  if (action.risk_level === "critical") {
    let countdown = 10;
    io.emit("action:executing_in", { action_id: actionId, secs: countdown });

    const interval = setInterval(() => {
      countdown--;
      if (countdown > 0) {
        io.emit("action:executing_in", { action_id: actionId, secs: countdown });
      } else {
        clearInterval(interval);
        action.status = "executing";
        io.emit("action:executing", { action_id: actionId });
        logEvent(actionId, "executing");
        cleanup(actionId);

        const waiter = waitingCallers.get(actionId);
        if (waiter) {
          waiter.resolve(true);
          waitingCallers.delete(actionId);
        }

        // Tell the UI the action is done.
        io.emit("action:completed", completed);
        logEvent(actionId, "completed");
      }
    }, 1000);

    // Store interval for potential cancellation
    expiryTimers.set(`${actionId}_countdown`, interval);
    return { success: true };
  }

  // Non-critical: execute immediately
  action.status = "executing";
  io.emit("action:executing", { action_id: actionId });
  logEvent(actionId, "executing");
  cleanup(actionId);

  const waiter = waitingCallers.get(actionId);
  if (waiter) {
    waiter.resolve(true);
    waitingCallers.delete(actionId);
  }

  // Tell the UI the action is done.
  io.emit("action:completed", completed);
  logEvent(actionId, "completed");

  return { success: true };
}

export function rejectAction(
  actionId: string,
  reason?: string
): { success: boolean; error?: string } {
  const action = pendingActions.get(actionId);
  if (!action) return { success: false, error: "Action not found or expired" };

  action.status = "rejected";
  action.rejected_at = new Date().toISOString();
  logEvent(actionId, "rejected", { reason });
  emitAction("rejected", { action_id: actionId, reason });

  // Side-effect: if this proposal had already created a Gmail draft
  // at proposal time, delete it now so a rejected outreach doesn't
  // linger in the Founder's Drafts folder. Best-effort.
  const draftId = action.preview?.metadata?.gmail_draft_id;
  if (typeof draftId === "string" && draftId) {
    void (async () => {
      try {
        const { deleteDraft } = await import("../../shared/gmail/client.ts");
        await deleteDraft(draftId);
        logEvent(actionId, "gmail_draft_deleted", { draft_id: draftId });
      } catch (err) {
        logEvent(actionId, "gmail_draft_delete_failed", {
          draft_id: draftId,
          error: (err as Error).message,
        });
      }
    })();
  }

  cleanup(actionId);

  const waiter = waitingCallers.get(actionId);
  if (waiter) {
    waiter.resolve(false);
    waitingCallers.delete(actionId);
  }

  return { success: true };
}

function cleanup(actionId: string) {
  const timer = expiryTimers.get(actionId);
  if (timer) {
    clearTimeout(timer);
    expiryTimers.delete(actionId);
  }
  const countdown = expiryTimers.get(`${actionId}_countdown`);
  if (countdown) {
    clearInterval(countdown);
    expiryTimers.delete(`${actionId}_countdown`);
  }
  confirmationAttempts.delete(actionId);
  pendingActions.delete(actionId);
  persist();
}
