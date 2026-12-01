/**
 * Knowledge-base store for the Denials & Appeals specialist.
 *
 * Each entry is one document the agent can cite when drafting an
 * appeal: a payer policy bulletin, a sample policy clause, a peer-reviewed
 * RCT, an internal clinical-evidence summary, etc. Entries live on
 * disk under server/denials_appeals/knowledge_base/ with a JSON
 * sidecar for metadata.
 *
 * Filename convention:
 *   <doc_id>.json        — metadata sidecar (always present)
 *   <doc_id>.<ext>       — content blob (text or pdf)
 *
 * doc_id is a slug derived from title at upload time; collisions get
 * a numeric suffix.
 */

import { isFileId } from "../../shared/fileId.ts";
import {
  readdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  unlinkSync,
  mkdirSync,
} from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const KB_DIR = join(__dirname, "..", "knowledge_base");

export type KbContentType = "markdown" | "text" | "pdf";

export interface KbDocMetadata {
  doc_id: string;
  title: string;
  content_type: KbContentType;
  /** Original filename as uploaded — preserved for display. */
  filename: string;
  /** Source URL (optional) — e.g. https://example.org/sample-policy */
  source_url?: string;
  /** Free-text tags for retrieval — e.g. "sample-policy", "co-50", "therapy". */
  tags: string[];
  /**
   * Short human-written summary (1–3 sentences). REQUIRED for PDFs so
   * the agent has something to cite without text extraction. Optional
   * but recommended for markdown/text.
   */
  summary: string;
  byte_size: number;
  uploaded_at: string;
}

export interface KbDocFull extends KbDocMetadata {
  /** UTF-8 string for markdown/text. base64-encoded bytes for pdf. */
  content: string;
  /** "utf8" for markdown/text; "base64" for pdf. */
  encoding: "utf8" | "base64";
}

function ensureDir() {
  if (!existsSync(KB_DIR)) mkdirSync(KB_DIR, { recursive: true });
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "doc";
}

function extForType(t: KbContentType): string {
  return t === "pdf" ? "pdf" : t === "markdown" ? "md" : "txt";
}

function metaPath(doc_id: string) {
  return join(KB_DIR, `${doc_id}.json`);
}

function uniqueDocId(base: string): string {
  ensureDir();
  let id = base;
  let n = 1;
  while (existsSync(metaPath(id))) {
    n++;
    id = `${base}-${n}`;
  }
  return id;
}

export function listDocs(filterTags?: string[]): KbDocMetadata[] {
  ensureDir();
  const out: KbDocMetadata[] = [];
  for (const f of readdirSync(KB_DIR)) {
    if (!f.endsWith(".json")) continue;
    try {
      const meta = JSON.parse(readFileSync(join(KB_DIR, f), "utf-8")) as KbDocMetadata;
      if (
        filterTags &&
        filterTags.length > 0 &&
        !filterTags.some((t) => meta.tags.includes(t))
      ) {
        continue;
      }
      out.push(meta);
    } catch {
      // skip malformed
    }
  }
  out.sort((a, b) => b.uploaded_at.localeCompare(a.uploaded_at));
  return out;
}

export function getDoc(doc_id: string): KbDocFull | null {
  if (!isFileId(doc_id)) return null;
  ensureDir();
  if (!existsSync(metaPath(doc_id))) return null;
  let meta: KbDocMetadata;
  try {
    meta = JSON.parse(readFileSync(metaPath(doc_id), "utf-8")) as KbDocMetadata;
  } catch {
    return null;
  }
  const blobPath = join(KB_DIR, `${doc_id}.${extForType(meta.content_type)}`);
  if (!existsSync(blobPath)) {
    return { ...meta, content: "", encoding: meta.content_type === "pdf" ? "base64" : "utf8" };
  }
  if (meta.content_type === "pdf") {
    const bytes = readFileSync(blobPath);
    return { ...meta, content: bytes.toString("base64"), encoding: "base64" };
  }
  return {
    ...meta,
    content: readFileSync(blobPath, "utf-8"),
    encoding: "utf8",
  };
}

export interface UploadInput {
  title: string;
  content_type: KbContentType;
  filename: string;
  source_url?: string;
  tags?: string[];
  summary?: string;
  /** utf-8 string for markdown/text, base64 for pdf */
  content: string;
  encoding: "utf8" | "base64";
}

export function uploadDoc(input: UploadInput): KbDocMetadata {
  ensureDir();
  if (!input.title?.trim()) throw new Error("title is required");
  if (!input.content) throw new Error("content is required");
  if (input.content_type === "pdf" && input.encoding !== "base64") {
    throw new Error("pdf uploads must use base64 encoding");
  }
  if (input.content_type !== "pdf" && input.encoding !== "utf8") {
    throw new Error("text/markdown uploads must use utf8 encoding");
  }

  if (input.source_url?.trim()) {
    const url = URL.parse(input.source_url);
    if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw new Error("Source URL must be an HTTP or HTTPS link without credentials");
    }
  }
  const bytes = Buffer.from(input.content, input.encoding);
  if (input.content_type === "pdf" && !bytes.subarray(0, 1024).includes(Buffer.from("%PDF-"))) {
    throw new Error("Expected a PDF document");
  }
  const doc_id = uniqueDocId(slugify(input.title));
  const ext = extForType(input.content_type);
  const blobPath = join(KB_DIR, `${doc_id}.${ext}`);
  const byte_size = bytes.length;
  const meta: KbDocMetadata = {
    doc_id,
    title: input.title.trim(),
    content_type: input.content_type,
    filename: input.filename || `${doc_id}.${ext}`,
    source_url: input.source_url?.trim() || undefined,
    tags: (input.tags ?? [])
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean),
    summary: input.summary?.trim() || "",
    byte_size,
    uploaded_at: new Date().toISOString(),
  };
  writeFileSync(blobPath, bytes, { flag: "wx", mode: 0o600 });
  try {
    writeFileSync(metaPath(doc_id), JSON.stringify(meta, null, 2), { flag: "wx", mode: 0o600 });
  } catch (err) {
    unlinkSync(blobPath);
    throw err;
  }
  return meta;
}

export function deleteDoc(doc_id: string): boolean {
  if (!isFileId(doc_id)) return false;
  ensureDir();
  if (!existsSync(metaPath(doc_id))) return false;
  let meta: KbDocMetadata | null = null;
  try {
    meta = JSON.parse(readFileSync(metaPath(doc_id), "utf-8")) as KbDocMetadata;
  } catch {
    /* fall through and remove sidecar anyway */
  }
  unlinkSync(metaPath(doc_id));
  if (meta) {
    const blobPath = join(KB_DIR, `${doc_id}.${extForType(meta.content_type)}`);
    if (existsSync(blobPath)) unlinkSync(blobPath);
  }
  return true;
}
