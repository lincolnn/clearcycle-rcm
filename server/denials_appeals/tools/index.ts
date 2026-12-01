import type { Tool } from "@anthropic-ai/sdk/resources/messages.js";
import { createRememberTool } from "../../shared/tools/remember.ts";
import { createRecallTool } from "../../shared/tools/recall.ts";
import { createAppendDailyNoteTool } from "../../shared/tools/appendDailyNote.ts";
import { createUserProfileTools } from "../../shared/tools/userProfile.ts";
import * as readDenials from "./readDenials.ts";
import * as proposeAction from "./proposeAction.ts";
import * as listKbDocs from "./listKbDocs.ts";
import * as readKbDoc from "./readKbDoc.ts";
import * as assembleAppealsPacket from "./assembleAppealsPacket.ts";
import { makeLogDenialEventTool } from "./logDenialEvent.ts";

type ToolModule = {
  definition: Tool;
  handler: (input: Record<string, unknown>) => unknown | Promise<unknown>;
};

const remember = createRememberTool("denials-appeals");
const recall = createRecallTool("denials-appeals");
const appendDailyNote = createAppendDailyNoteTool("denials-appeals");
const userProfileTools = createUserProfileTools();
const logDenialEvent = makeLogDenialEventTool("denials-appeals");

const modules: ToolModule[] = [
  remember,
  recall,
  appendDailyNote,
  ...userProfileTools,
  readDenials,
  // Knowledge-base access — guidelines, payer policies, RCTs the founder
  // uploads. Read these BEFORE drafting an appeal so citations are real.
  listKbDocs,
  readKbDoc,
  // Bundles a finished appeal letter + cited KB docs into a single
  // appeals packet routed via draft_document.
  assembleAppealsPacket,
  // Per-denial case log — record state transitions the platform doesn't
  // auto-capture (discovered, triaged, payer responses, outcomes).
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
    return { error: `Denials & Appeals tool ${name} failed: ${err}` };
  }
}
