/**
 * `append_daily_note` tool. Each agent gets its own bound instance
 * so the tool can stamp agent_id without trusting the model.
 *
 * Usage pattern: agents call this throughout the day for the kind of
 * thing they'd otherwise drop — "kicked off X", "Founder approved Y",
 * "noticed Z anomaly". The result is a single chronological log entry
 * per (agent, day) that the consolidate job can mine for recurring
 * patterns to graduate into skills.
 *
 * Distinct from `remember`: remember writes one entry per fact,
 * append_daily_note rolls many small observations into one day entry.
 * Use remember for durable facts; use append_daily_note for the
 * running log a human would scribble in a notebook.
 */
import type { Tool } from "@anthropic-ai/sdk/resources/messages.js";
import { appendDailyNote } from "../memory/daily.ts";

export interface AppendDailyNoteToolModule {
  definition: Tool;
  handler: (input: Record<string, unknown>) => unknown;
}

export function createAppendDailyNoteTool(
  agent_id: string
): AppendDailyNoteToolModule {
  const definition: Tool = {
    name: "append_daily_note",
    description:
      "Append a short timestamped line to today's running log (one entry per agent per day). Use for progress markers and small observations — not durable facts (use 'remember'). Under 200 chars.",
    input_schema: {
      type: "object" as const,
      properties: {
        text: {
          type: "string",
          description:
            "The single line to append. Don't include a timestamp — the tool stamps it for you.",
        },
        related_agents: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional — agent ids this note touches (e.g., if you just delegated to CFO).",
        },
        extra_tags: {
          type: "array",
          items: { type: "string" },
          description: "Optional extra tags to merge into the rollup entry.",
        },
      },
      required: ["text"],
    },
  };

  function handler(input: Record<string, unknown>) {
    const text = String(input.text ?? "").trim();
    if (!text) {
      return { success: false, error: "text is required and cannot be empty" };
    }
    const entry = appendDailyNote({
      agent_id,
      text,
      related_agents: (input.related_agents as string[]) || [],
      extra_tags: (input.extra_tags as string[]) || [],
    });
    return {
      success: true,
      id: entry.id,
      scope: entry.scope,
      updated_at: entry.updated_at,
      // Approximate line count from the body — useful for the model to
      // see how active today has been.
      lines_today: entry.body.split("\n").filter((l) => l.trim()).length,
    };
  }

  return { definition, handler };
}
