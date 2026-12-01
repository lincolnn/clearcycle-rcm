// Full end-to-end test of the Action Center approval flow for
// send_slack_alert. Bypasses the agent loop (no LLM tokens) but
// exercises the real dispatchAction → confirmationGate → approveAction
// → executeSendSlackAlert path.
//
// Run: bun run scripts/test-action-approval-flow.ts

import { dispatchAction } from "../server/shared/actions/index.ts";
import { approveAction } from "../server/shared/actions/confirmationGate.ts";

// Minimal Socket.IO stub. dispatchAction + confirmationGate emit
// events to the dashboard but never read responses back, so a no-op
// emit is enough for the test.
const fakeIo = {
  emit: (event: string, payload: unknown) => {
    console.log(`[io.emit] ${event}`, JSON.stringify(payload).slice(0, 120));
  },
} as unknown as Parameters<typeof dispatchAction>[3];

async function main() {
  console.log("=== STEP 1: dispatch send_slack_alert (propose) ===");
  const dispatched = await dispatchAction(
    "send_slack_alert",
    "End-to-end test from scripts/test-action-approval-flow.ts",
    {
      alert_type: "sample_test",
      message:
        "*[E2E TEST]* This message proves the Action Center → Approve → Slack post wiring works.",
    },
    fakeIo,
    "test:script"
  );
  console.log("dispatch result:", dispatched);

  if (dispatched.status !== "pending" || !dispatched.action_id) {
    console.error("FAILED: dispatch did not return a pending action.");
    process.exit(1);
  }

  console.log("\n=== STEP 2: approve action ===");
  const approved = approveAction(dispatched.action_id, undefined, fakeIo);
  console.log("approve result:", approved);

  if (!approved.success) {
    console.error("FAILED: approveAction did not succeed:", approved.error);
    process.exit(1);
  }

  // The execution kicks off via the .then() handler inside dispatchAction.
  // It's fire-and-forget, so wait a bit for the Slack HTTP call to complete.
  console.log("\n=== STEP 3: wait for execution + Slack post ===");
  await new Promise((r) => setTimeout(r, 4000));

  console.log("\nDone. Check Slack DM/channel — you should see the [E2E TEST] message.");
}

main().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});
