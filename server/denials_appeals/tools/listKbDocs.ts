import type { Tool } from "@anthropic-ai/sdk/resources/messages.js";
import { listDocs } from "../kb/store.ts";

export const definition: Tool = {
  name: "list_kb_docs",
  description:
    "List documents in the appeals knowledge base. Each entry is a guideline, payer policy bulletin, peer-reviewed RCT, or internal clinical-evidence summary the founder uploaded. Returns doc_id, title, content_type, tags, summary, source_url, and byte_size — but not the body. Use this first to find relevant docs by tag (e.g. 'sample-policy', 'co-50', 'therapy'), then call read_kb_doc for the bodies you want to cite. Always cite with the doc's title + source_url in your appeal letter.",
  input_schema: {
    type: "object" as const,
    properties: {
      tags: {
        type: "array",
        items: { type: "string" },
        description:
          "Optional tag filter (lowercase). Returns docs that match ANY of the provided tags. Omit to list everything.",
      },
    },
  },
};

export async function handler(input: { tags?: string[] }) {
  try {
    const docs = listDocs(
      Array.isArray(input.tags) && input.tags.length > 0
        ? input.tags.map((t) => String(t).toLowerCase())
        : undefined
    );
    return {
      count: docs.length,
      docs,
    };
  } catch (err) {
    return { error: `Failed to list KB docs: ${(err as Error).message}` };
  }
}
