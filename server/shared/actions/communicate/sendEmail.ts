// MCP: Gmail — send_email action (draft-first pattern)
// Two-step safety: Create Gmail draft first → user reviews → send after typed confirmation

export async function prepareSendEmail(inputs: Record<string, unknown>) {
  const to = [inputs.to, inputs.recipient].find(
    (value): value is string => typeof value === "string" && value.trim().length > 0
  )?.trim();
  if (!to) throw new Error("A recipient is required to prepare an email draft.");
  const cc = inputs.cc as string | undefined;
  const subject = (inputs.subject as string) || "Message from your billing team";
  const body = (inputs.body as string) || "";

  const content = JSON.stringify(
    {
      to,
      cc: cc || null,
      subject,
      body,
      from: "RCM Agents (the practice)",
      draft_created: new Date().toISOString(),
    },
    null,
    2
  );

  return {
    content,
    metadata: {
      to,
      cc,
      subject,
      // In production: would call gmail_create_draft MCP tool first
      // then gmail_send_draft after typed confirmation "confirm send"
      mcp_tool: "gmail_create_draft",
      requires_send_confirmation: true,
    },
  };
}
