// MCP: Google Calendar — schedule_call action
// Calls gcal_find_meeting_times first to verify slots, then gcal_create_event on approval

export async function prepareScheduleCall(inputs: Record<string, unknown>) {
  const title = (inputs.title as string) || "Meeting scheduled by CFO Agent";
  const attendees = (inputs.attendees as string[]) || [];
  const duration = (inputs.duration as number) || 30;
  const proposedSlots = (inputs.proposed_slots as string[]) || [
    new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  ];
  const description = (inputs.description as string) || "";

  const content = JSON.stringify(
    {
      title,
      attendees,
      duration_minutes: duration,
      proposed_slots: proposedSlots,
      description,
      organizer: "CFO Agent (the practice)",
    },
    null,
    2
  );

  return {
    content,
    metadata: {
      title,
      attendee_count: attendees.length,
      duration,
      // In production: would call gcal_find_meeting_times first
      // then gcal_create_event after approval
      mcp_tool: "gcal_create_event",
      checked_availability: false,
    },
  };
}
