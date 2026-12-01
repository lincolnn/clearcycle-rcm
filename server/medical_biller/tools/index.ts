import type { Tool } from "@anthropic-ai/sdk/resources/messages.js";
import { createRememberTool } from "../../shared/tools/remember.ts";
import { createRecallTool } from "../../shared/tools/recall.ts";
import { createAppendDailyNoteTool } from "../../shared/tools/appendDailyNote.ts";
import { createUserProfileTools } from "../../shared/tools/userProfile.ts";
import { createAskAgentTool } from "../../shared/tools/askAgent.ts";
import { createListAgentsTool } from "../../shared/tools/listAgents.ts";
import * as readPriorAuths from "./readPriorAuths.ts";
import * as readDenials from "./readDenials.ts";
import * as proposeAction from "./proposeAction.ts";

type ToolModule = {
  definition: Tool;
  handler: (input: Record<string, unknown>) => unknown | Promise<unknown>;
};

const remember = createRememberTool("medical-biller");
const recall = createRecallTool("medical-biller");
const appendDailyNote = createAppendDailyNoteTool("medical-biller");
const userProfileTools = createUserProfileTools();
const askAgent = createAskAgentTool("medical-biller");
const listAgents = createListAgentsTool("medical-biller");

const modules: ToolModule[] = [
  remember,
  recall,
  appendDailyNote,
  ...userProfileTools,
  // Orchestrator capability — delegate to prior-auth + denials-appeals.
  listAgents,
  askAgent,
  // Direct tools kept for now: cheap fallback when a single-row lookup
  // doesn't justify a full sub-agent turn. Prefer delegation for any
  // briefing or multi-row classification work.
  readPriorAuths,
  readDenials,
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
    return { error: `Medical Biller tool ${name} failed: ${err}` };
  }
}
