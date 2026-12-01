import type { Tool } from "@anthropic-ai/sdk/resources/messages.js";
import { createRememberTool } from "../../shared/tools/remember.ts";
import { createRecallTool } from "../../shared/tools/recall.ts";
import { createAppendDailyNoteTool } from "../../shared/tools/appendDailyNote.ts";
import { createUserProfileTools } from "../../shared/tools/userProfile.ts";
import * as readPriorAuths from "./readPriorAuths.ts";
import * as proposeAction from "./proposeAction.ts";
import { makeLogDenialEventTool } from "../../denials_appeals/tools/logDenialEvent.ts";

type ToolModule = {
  definition: Tool;
  handler: (input: Record<string, unknown>) => unknown | Promise<unknown>;
};

const remember = createRememberTool("prior-auth");
const recall = createRecallTool("prior-auth");
const appendDailyNote = createAppendDailyNoteTool("prior-auth");
const userProfileTools = createUserProfileTools();
// Prior-auth uses the shared denial case-log tool to flag a PA-turned-
// denial for the denials-appeals specialist to pick up.
const logDenialEvent = makeLogDenialEventTool("prior-auth");

const modules: ToolModule[] = [
  remember,
  recall,
  appendDailyNote,
  ...userProfileTools,
  readPriorAuths,
  logDenialEvent,
  proposeAction,
];

export const toolDefinitions: Tool[] = modules.map((m) => m.definition);

const handlerMap = new Map<
  string,
  (input: Record<string, unknown>) => unknown | Promise<unknown>
>(modules.map((m) => [m.definition.name, m.handler]));

export async function executeTool(
  name: string,
  input: Record<string, unknown>
): Promise<unknown> {
  const handler = handlerMap.get(name);
  if (!handler) {
    return { error: `Unknown tool: ${name}` };
  }
  try {
    return await handler(input);
  } catch (err) {
    return { error: `Prior Auth tool ${name} failed: ${err}` };
  }
}
