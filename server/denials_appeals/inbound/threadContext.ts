import { AsyncLocalStorage } from "node:async_hooks";

export interface SlackThreadContext {
  channel_id: string;
  thread_ts: string;
  /** Stable id for this denial — usually the claim_id extracted from the PDF. */
  denial_id: string;
  /** Original Slack file id of the PDF that triggered this run. */
  source_file_id?: string;
  /** Slack user id of the biller who dropped the PDF. */
  source_user_id?: string;
  /** Bot token to use for posting back. */
  bot_token: string;
}

const threads = new AsyncLocalStorage<SlackThreadContext>();

export function withSlackThreadContext<T>(context: SlackThreadContext, run: () => T): T {
  return threads.run(context, run);
}

export function getSlackThreadContext(): SlackThreadContext | null {
  return threads.getStore() ?? null;
}
