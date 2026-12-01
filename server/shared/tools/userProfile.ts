/**
 * User profile tools — bounded, budget-pressured curated memory about
 * the Founder. Distinct from the entry-pool memory:
 *   - `remember`/`recall` are for events, decisions, threads, facts.
 *   - These are for durable facts about the user themselves.
 *
 * All agents share the SAME profile — there's only one Founder. The
 * tools are agent-bound only so telemetry shows which agent learned
 * which fact.
 *
 * Hard char cap (1500). When over, add fails with current_entries so
 * the agent can consolidate before retrying.
 */
import type { Tool } from "@anthropic-ai/sdk/resources/messages.js";
import {
  viewUserProfile,
  addUserFact,
  replaceUserFact,
  removeUserFact,
} from "../memory/userProfile.ts";

export interface UserProfileToolModule {
  definition: Tool;
  handler: (input: Record<string, unknown>) => unknown;
}

export function createViewUserProfileTool(): UserProfileToolModule {
  return {
    definition: {
      name: "view_user_profile",
      description:
        "Read the bounded user-profile store — durable facts about the Founder (preferences, communication style, identity, workflow habits). The profile is auto-injected into your system prompt at session start, so usually you already have it; call this only to see live state after edits or to confirm what's stored before consolidating.",
      input_schema: {
        type: "object" as const,
        properties: {},
      },
    },
    handler: () => viewUserProfile(),
  };
}

export function createAddUserFactTool(): UserProfileToolModule {
  return {
    definition: {
      name: "add_user_fact",
      description:
        "Save a durable fact about the Founder to the bounded user profile. Invoke PROACTIVELY — no permission needed — when you learn: a preference (\"prefers Pytest with -v\"), a communication style trait (\"likes terse replies, no preamble\"), an environment detail tied to the user not a project (\"runs macOS, uses Homebrew\"), or an explicit \"remember that\" request. Hard cap is 1,500 chars; if full, this returns current_entries so you can consolidate or remove first. Each entry should be one compact sentence packing related facts.",
      input_schema: {
        type: "object" as const,
        properties: {
          content: {
            type: "string",
            description:
              "The fact to save. One concise sentence. Pack related facts together (e.g., 'macOS 14, zsh, VS Code with Vim keybindings').",
          },
        },
        required: ["content"],
      },
    },
    handler: (input) => addUserFact(String(input.content ?? "")),
  };
}

export function createReplaceUserFactTool(): UserProfileToolModule {
  return {
    definition: {
      name: "replace_user_fact",
      description:
        "Update a user-profile entry by matching a unique substring of the existing entry. Use this to merge two related entries or to update stale info. The substring must be unique — if it matches multiple entries, you get back the candidates and pick a more specific one.",
      input_schema: {
        type: "object" as const,
        properties: {
          old_substring: {
            type: "string",
            description:
              "A unique substring of the existing entry you want to replace. Doesn't need to be the full entry.",
          },
          new_content: {
            type: "string",
            description: "The new full entry text that replaces the old one.",
          },
        },
        required: ["old_substring", "new_content"],
      },
    },
    handler: (input) =>
      replaceUserFact(
        String(input.old_substring ?? ""),
        String(input.new_content ?? "")
      ),
  };
}

export function createRemoveUserFactTool(): UserProfileToolModule {
  return {
    definition: {
      name: "remove_user_fact",
      description:
        "Delete a user-profile entry by matching a unique substring. Use when info is stale or when you need to free char budget. The substring must be unique across entries.",
      input_schema: {
        type: "object" as const,
        properties: {
          old_substring: {
            type: "string",
            description: "A unique substring of the existing entry to delete.",
          },
        },
        required: ["old_substring"],
      },
    },
    handler: (input) => removeUserFact(String(input.old_substring ?? "")),
  };
}

/** Convenience: all four user-profile tools as one factory. */
export function createUserProfileTools(): UserProfileToolModule[] {
  return [
    createViewUserProfileTool(),
    createAddUserFactTool(),
    createReplaceUserFactTool(),
    createRemoveUserFactTool(),
  ];
}
