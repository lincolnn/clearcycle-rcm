/**
 * Thin wrapper around pdf-parse v2's PDFParse for extracting plain
 * text from a PDF buffer. Used by the denials-appeals inbound flow
 * to read payer denial letters dropped into Slack.
 *
 * Defensive limits:
 *   - MAX_BYTES (10 MB by default, override via PDF_EXTRACT_MAX_BYTES)
 *     so a malicious or malformed huge PDF can't OOM the server.
 *   - MAX_CHARS (200k) on returned text so downstream LLM calls have
 *     a bounded prompt size. Truncated text is flagged.
 *   - try/catch around PDFParse — corrupt PDFs reject as
 *     `{ ok: false, error }` rather than throwing into the caller.
 */

import { PDFParse } from "pdf-parse";

const MAX_BYTES = Math.max(
  64 * 1024,
  Number(process.env.PDF_EXTRACT_MAX_BYTES) || 10 * 1024 * 1024
);
const MAX_CHARS = 200_000;

export interface ExtractedPdf {
  ok: true;
  text: string;
  num_pages?: number;
  byte_size: number;
  truncated: boolean;
}

export interface ExtractError {
  ok: false;
  error: string;
}

export async function extractPdfText(
  buffer: Buffer
): Promise<ExtractedPdf | ExtractError> {
  if (!Buffer.isBuffer(buffer)) {
    return { ok: false, error: "input is not a Buffer" };
  }
  if (buffer.byteLength === 0) {
    return { ok: false, error: "empty buffer" };
  }
  if (buffer.byteLength > MAX_BYTES) {
    return {
      ok: false,
      error: `PDF too large: ${buffer.byteLength.toLocaleString()} bytes (max ${MAX_BYTES.toLocaleString()})`,
    };
  }

  let parser: PDFParse | undefined;
  try {
    parser = new PDFParse({ data: new Uint8Array(buffer) });
    const result = await parser.getText({ first: 100 });
    const raw = String(result?.text ?? "");
    const truncated = raw.length > MAX_CHARS || result.total > 100;
    const text = truncated ? raw.slice(0, MAX_CHARS) : raw;
    // Some PDFs have weird line-feed patterns from the layout
    // engine; normalize aggressively for the LLM extractor.
    const normalized = text
      .replace(/\r\n?/g, "\n")
      .replace(/[\u00a0\u202f\u200b]/g, " ")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    return {
      ok: true,
      text: normalized,
      num_pages: result?.total ?? result?.pages?.length,
      byte_size: buffer.byteLength,
      truncated,
    };
  } catch (err) {
    return { ok: false, error: `PDF parse failed: ${(err as Error).message}` };
  } finally {
    await parser?.destroy().catch(() => {});
  }
}
