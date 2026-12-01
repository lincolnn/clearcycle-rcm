import type { Tool } from "@anthropic-ai/sdk/resources/messages.js";
import { createRememberTool } from "../../shared/tools/remember.ts";
import { createRecallTool } from "../../shared/tools/recall.ts";
import { createAppendDailyNoteTool } from "../../shared/tools/appendDailyNote.ts";
import { createUserProfileTools } from "../../shared/tools/userProfile.ts";
import * as readRemittances from "./readRemittances.ts";
import * as revenueSummary from "./revenueSummary.ts";
import * as proposeAction from "./proposeAction.ts";

type ToolModule = {
  definition: Tool;
  handler: (input: Record<string, unknown>) => unknown | Promise<unknown>;
};

const remember = createRememberTool("revenue-intelligence");
const recall = createRecallTool("revenue-intelligence");
const appendDailyNote = createAppendDailyNoteTool("revenue-intelligence");
const userProfileTools = createUserProfileTools();

const modules: ToolModule[] = [
  remember,
  recall,
  appendDailyNote,
  ...userProfileTools,
  readRemittances,
  revenueSummary,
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
    return { error: `Revenue Intelligence tool ${name} failed: ${err}` };
  }
}
