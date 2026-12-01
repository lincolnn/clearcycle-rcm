import type { Tool } from "@anthropic-ai/sdk/resources/messages.js";
import { getDoc } from "../kb/store.ts";

const MAX_TEXT_CHARS = 40_000;

export const definition: Tool = {
  name: "read_kb_doc",
  description:
    "Read the full content of one knowledge-base document by doc_id. Markdown and plain-text docs are returned inline (truncated to ~40k characters with a note if longer). PDFs do NOT have text extracted server-side — you receive the human-written summary plus the doc metadata so you can cite the source by title and URL. Always quote sparingly and cite the doc's title and source_url in your appeal letter.",
  input_schema: {
    type: "object" as const,
    properties: {
      doc_id: {
        type: "string",
        description:
          "doc_id from list_kb_docs (e.g. 'sample-therapy-policy').",
      },
    },
    required: ["doc_id"],
  },
};

export async function handler(input: { doc_id: string }) {
  try {
    if (!input.doc_id) return { error: "doc_id is required" };
    const doc = getDoc(String(input.doc_id));
    if (!doc) return { error: `Doc not found: ${input.doc_id}` };

    if (doc.content_type === "pdf") {
      return {
        doc_id: doc.doc_id,
        title: doc.title,
        content_type: doc.content_type,
        filename: doc.filename,
        source_url: doc.source_url,
        tags: doc.tags,
        byte_size: doc.byte_size,
        summary: doc.summary,
        text_available: false,
        note: "PDF — server-side text extraction is not available. Cite the title and source_url; quote from the summary only.",
      };
    }

    const text = doc.content ?? "";
    const truncated = text.length > MAX_TEXT_CHARS;
    return {
      doc_id: doc.doc_id,
      title: doc.title,
      content_type: doc.content_type,
      filename: doc.filename,
      source_url: doc.source_url,
      tags: doc.tags,
      byte_size: doc.byte_size,
      summary: doc.summary,
      text_available: true,
      text: truncated ? text.slice(0, MAX_TEXT_CHARS) : text,
      truncated,
      truncated_note: truncated
        ? `Truncated at ${MAX_TEXT_CHARS} chars (full size ${text.length}). Original is on disk.`
        : undefined,
    };
  } catch (err) {
    return { error: `Failed to read KB doc: ${(err as Error).message}` };
  }
}
