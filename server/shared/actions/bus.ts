/**
 * Action lifecycle event bus — server-side only.
 *
 * The confirmationGate also broadcasts via socket.io so the dashboard
 * UI updates in realtime. That's a *client* path. This bus is the
 * *server* path: notifier modules (Telegram push, Slack push, future
 * SMS / email) subscribe here to react to lifecycle transitions and
 * push to external channels.
 *
 * Why a separate bus instead of `io.on(...)`: socket.io's emit
 * broadcasts to clients. Subscribing server-side to your own emits
 * isn't first-class; using a Node EventEmitter is idiomatic, typed,
 * and keeps the io.emit semantics untouched.
 */

import { EventEmitter } from "events";
import type { Action } from "./confirmationGate.ts";

export type ActionEventName =
  | "pending"
  | "approved"
  | "rejected"
  | "expired"
  | "completed";

export interface ActionEventPayloads {
  pending: { action: Action };
  approved: { action_id: string };
  rejected: { action_id: string; reason?: string };
  expired: { action_id: string };
  completed: { action_id: string };
}

const emitter = new EventEmitter();
// Multiple notifier instances can subscribe (Telegram + Slack + future).
emitter.setMaxListeners(50);

export function emitAction<E extends ActionEventName>(
  event: E,
  payload: ActionEventPayloads[E]
): void {
  emitter.emit(event, payload);
}

export function onAction<E extends ActionEventName>(
  event: E,
  handler: (payload: ActionEventPayloads[E]) => void
): () => void {
  emitter.on(event, handler);
  return () => emitter.off(event, handler);
}
