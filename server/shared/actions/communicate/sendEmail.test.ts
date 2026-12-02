import assert from "node:assert/strict";
import test from "node:test";
import { prepareSendEmail } from "./sendEmail.ts";

test("email drafts require a recipient and prefer the canonical to field", async () => {
  await assert.rejects(prepareSendEmail({ recipient: "  " }), /recipient is required/);
  const draft = await prepareSendEmail({ to: "review@example.test", recipient: "other@example.test" });
  assert.equal(JSON.parse(draft.content).to, "review@example.test");
  assert.equal(draft.metadata.to, "review@example.test");
});
