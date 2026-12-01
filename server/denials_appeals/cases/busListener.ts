/**
 * Bridges the action lifecycle bus into the per-denial case log.
 *
 * On server boot, the route initializer calls `startCaseLogListener()`
 * once. After that, every `action:approved` / `action:rejected` event
 * is checked against the action↔denial index — when a match exists,
 * we append the corresponding `packet_approved` / `packet_rejected`
 * event to that denial's case log. Other actions (CFO emails, sales
 * outreach drafts, etc.) flow past untouched.
 */

import { onAction } from "../../shared/actions/bus.ts";
import { appendEvent, getDenialForAction } from "./store.ts";

let started = false;
let unsubscribers: Array<() => void> = [];

export function startCaseLogListener(): void {
  if (started) return;
  started = true;

  unsubscribers.push(
    onAction("approved", ({ action_id }) => {
      const link = getDenialForAction(action_id);
      if (!link) return;
      try {
        appendEvent({
          denial_id: link.denial_id,
          type: "packet_approved",
          action_id,
          summary: `Founder approved the appeals packet${
            link.payer ? ` for ${link.payer}` : ""
          }.`,
          metadata: {
            payer: link.payer,
            amount_usd: link.amount_usd,
            reason_code: link.reason_code,
          },
        });
      } catch (err) {
        console.warn(
          "[denials-appeals] failed to log packet_approved:",
          (err as Error).message
        );
      }
    })
  );

  unsubscribers.push(
    onAction("rejected", ({ action_id, reason }) => {
      const link = getDenialForAction(action_id);
      if (!link) return;
      try {
        appendEvent({
          denial_id: link.denial_id,
          type: "packet_rejected",
          action_id,
          summary: reason
            ? `Founder rejected the packet: ${reason}`
            : `Founder rejected the packet.`,
          metadata: {
            payer: link.payer,
            amount_usd: link.amount_usd,
            reason_code: link.reason_code,
            reason,
          },
        });
      } catch (err) {
        console.warn(
          "[denials-appeals] failed to log packet_rejected:",
          (err as Error).message
        );
      }
    })
  );
}

/** For tests + clean shutdown. */
export function stopCaseLogListener(): void {
  for (const u of unsubscribers) u();
  unsubscribers = [];
  started = false;
}
