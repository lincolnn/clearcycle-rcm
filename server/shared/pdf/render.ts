/**
 * Markdown → PDF renderer for appeals packets.
 *
 * Uses `marked` to lex the markdown into a token tree, then walks the
 * tokens emitting `pdfkit` drawing primitives. Pure JS, no headless
 * Chromium, no system pandoc — produces a clean letter-format PDF
 * that's good enough to mail/fax to a payer.
 *
 * Supported markdown features (covers everything the
 * assemble_appeals_packet output uses):
 *   - h1 / h2 / h3 (sized + bold)
 *   - paragraphs with bold/italic/code inline
 *   - blockquotes (left-rule + italic)
 *   - bullet + ordered lists
 *   - simple tables (header row + body rows, single-line cells)
 *   - fenced code blocks (monospace, light grey background)
 *   - horizontal rules
 *
 * Page geometry: US Letter (612 × 792 pt), 1-inch margins.
 * Default font: Helvetica 11pt body. Auto page-break.
 */

import PDFDocument from "pdfkit";
import { marked, type Tokens } from "marked";

export interface PdfRenderOptions {
  /** Title used as the running page header (top-right of every page). */
  page_header?: string;
  /** Footer text on every page; page numbers append automatically. */
  page_footer?: string;
}

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 72; // 1 inch
const BODY_X = MARGIN;
const BODY_W = PAGE_W - MARGIN * 2;

const F_BODY = 11;
const F_H1 = 18;
const F_H2 = 14;
const F_H3 = 12;
const F_CODE = 9;
const F_TABLE = 10;

/**
 * Walk an inline-token array (the contents of a paragraph / heading /
 * list item / blockquote) and emit pdfkit text runs with appropriate
 * styling. Each run flows inline; pdfkit's `continued: true` keeps the
 * cursor on the same line.
 */
function writeInline(
  doc: InstanceType<typeof PDFDocument>,
  tokens: Tokens.Generic[]
) {
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const isLast = i === tokens.length - 1;
    const opts = isLast ? {} : { continued: true };
    if (t.type === "text") {
      // Plain text token may have nested inline tokens (e.g. bold inside
      // a list item is wrapped in a `text` token whose `tokens` array
      // contains the strong run). Recurse if so.
      const tt = t as Tokens.Text;
      if (tt.tokens && tt.tokens.length > 0) {
        writeInline(doc, tt.tokens);
      } else {
        doc.font("Helvetica").fontSize(F_BODY).fillColor("black").text(tt.text, opts);
      }
    } else if (t.type === "strong") {
      doc
        .font("Helvetica-Bold")
        .fontSize(F_BODY)
        .fillColor("black")
        .text((t as Tokens.Strong).text, opts);
    } else if (t.type === "em") {
      doc
        .font("Helvetica-Oblique")
        .fontSize(F_BODY)
        .fillColor("black")
        .text((t as Tokens.Em).text, opts);
    } else if (t.type === "codespan") {
      doc
        .font("Courier")
        .fontSize(F_BODY - 1)
        .fillColor("#444")
        .text((t as Tokens.Codespan).text, opts);
    } else if (t.type === "link") {
      const link = t as Tokens.Link;
      doc
        .font("Helvetica")
        .fontSize(F_BODY)
        .fillColor("#1F4A78")
        .text(link.text, { ...opts, link: link.href, underline: true });
      doc.fillColor("black");
    } else if (t.type === "br") {
      doc.moveDown(0.4);
    } else if (t.type === "del") {
      const del = t as Tokens.Del;
      doc
        .font("Helvetica")
        .fontSize(F_BODY)
        .fillColor("#888")
        .text(del.text, { ...opts, strike: true });
    } else {
      // html / unknown: render the raw text to avoid losing content.
      const raw =
        typeof (t as Tokens.Generic & { text?: string }).text === "string"
          ? (t as Tokens.Generic & { text?: string }).text
          : (t as Tokens.Generic & { raw?: string }).raw ?? "";
      doc
        .font("Helvetica")
        .fontSize(F_BODY)
        .fillColor("black")
        .text(String(raw ?? ""), opts);
    }
  }
}

function renderHeading(
  doc: InstanceType<typeof PDFDocument>,
  t: Tokens.Heading
) {
  const sizes: Record<number, number> = {
    1: F_H1,
    2: F_H2,
    3: F_H3,
    4: F_BODY + 1,
    5: F_BODY,
    6: F_BODY,
  };
  const size = sizes[t.depth] ?? F_BODY;
  doc.moveDown(t.depth === 1 ? 0.4 : 0.6);
  doc.font("Helvetica-Bold").fontSize(size).fillColor("black");
  if (t.tokens && t.tokens.length > 0) {
    writeInline(doc, t.tokens);
    doc.moveDown(0.2);
  } else {
    doc.text(t.text);
  }
  doc.moveDown(0.2);
}

function renderParagraph(
  doc: InstanceType<typeof PDFDocument>,
  t: Tokens.Paragraph
) {
  doc.font("Helvetica").fontSize(F_BODY).fillColor("black");
  if (t.tokens && t.tokens.length > 0) writeInline(doc, t.tokens);
  else doc.text(t.text);
  doc.moveDown(0.5);
}

function renderBlockquote(
  doc: InstanceType<typeof PDFDocument>,
  t: Tokens.Blockquote
) {
  // Left-rule blockquote: indent body, draw a thin grey line on the
  // left edge of the indent.
  const indent = 14;
  const startY = doc.y;
  doc.font("Helvetica-Oblique").fontSize(F_BODY).fillColor("#444");
  const x = BODY_X + indent;
  // Walk inner block tokens with a tighter style.
  for (const child of t.tokens ?? []) {
    if (child.type === "paragraph") {
      doc.text("", x, doc.y, { width: BODY_W - indent });
      if ((child as Tokens.Paragraph).tokens?.length) {
        writeInline(doc, (child as Tokens.Paragraph).tokens!);
      } else {
        doc.text((child as Tokens.Paragraph).text, x, doc.y, {
          width: BODY_W - indent,
        });
      }
      doc.moveDown(0.3);
    } else {
      // Best-effort: drop into the dispatcher.
      renderToken(doc, child as Tokens.Generic);
    }
  }
  const endY = doc.y;
  doc
    .save()
    .strokeColor("#bbb")
    .lineWidth(2)
    .moveTo(BODY_X + 4, startY)
    .lineTo(BODY_X + 4, endY)
    .stroke()
    .restore();
  doc.fillColor("black");
  doc.moveDown(0.3);
}

function renderList(doc: InstanceType<typeof PDFDocument>, t: Tokens.List) {
  doc.font("Helvetica").fontSize(F_BODY).fillColor("black");
  let n = t.start && typeof t.start === "number" ? t.start : 1;
  for (const item of t.items) {
    const bullet = t.ordered ? `${n}. ` : "• ";
    const startX = BODY_X;
    const indentX = BODY_X + 18;
    doc.text(bullet, startX, doc.y, { continued: true, width: BODY_W });
    if (item.tokens && item.tokens.length > 0) {
      // Walk just the first paragraph-ish token inline; fall back to
      // text otherwise.
      const first = item.tokens[0] as Tokens.Generic;
      if (first.type === "text") {
        const tt = first as Tokens.Text;
        if (tt.tokens && tt.tokens.length > 0) writeInline(doc, tt.tokens);
        else doc.text(tt.text);
      } else if (first.type === "paragraph") {
        const p = first as Tokens.Paragraph;
        if (p.tokens && p.tokens.length > 0) writeInline(doc, p.tokens);
        else doc.text(p.text);
      } else {
        doc.text(item.text);
      }
      // Render any remaining block tokens inside the list item with
      // the same indent.
      for (let i = 1; i < item.tokens.length; i++) {
        const inner = item.tokens[i] as Tokens.Generic;
        doc.x = indentX;
        renderToken(doc, inner);
      }
    } else {
      doc.text(item.text);
    }
    doc.moveDown(0.2);
    if (t.ordered) n++;
  }
  doc.x = BODY_X;
  doc.moveDown(0.4);
}

function renderTable(doc: InstanceType<typeof PDFDocument>, t: Tokens.Table) {
  const cols = t.header.length;
  if (cols === 0) return;
  const colW = BODY_W / cols;
  const padding = 4;
  const lineH = F_TABLE * 1.4;

  function row(cells: string[], bold: boolean, fill?: string) {
    const startY = doc.y;
    let cellHeight = lineH; // single-line minimum
    // Pre-measure each cell's height with text wrapping.
    for (let i = 0; i < cols; i++) {
      const txt = cells[i] ?? "";
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(F_TABLE);
      const h = doc.heightOfString(txt, { width: colW - padding * 2 });
      if (h + padding * 2 > cellHeight) cellHeight = h + padding * 2;
    }
    // Draw cells.
    for (let i = 0; i < cols; i++) {
      const x = BODY_X + i * colW;
      if (fill) {
        doc
          .save()
          .fillColor(fill)
          .rect(x, startY, colW, cellHeight)
          .fill()
          .restore();
      }
      doc
        .save()
        .strokeColor("#ccc")
        .lineWidth(0.5)
        .rect(x, startY, colW, cellHeight)
        .stroke()
        .restore();
      doc
        .font(bold ? "Helvetica-Bold" : "Helvetica")
        .fontSize(F_TABLE)
        .fillColor("black")
        .text(cells[i] ?? "", x + padding, startY + padding, {
          width: colW - padding * 2,
        });
    }
    doc.y = startY + cellHeight;
  }

  row(
    t.header.map((c) => c.text ?? ""),
    true,
    "#f2eee5"
  );
  for (const r of t.rows) {
    row(
      r.map((c) => c.text ?? ""),
      false
    );
  }
  doc.x = BODY_X;
  doc.moveDown(0.5);
}

function renderCode(doc: InstanceType<typeof PDFDocument>, t: Tokens.Code) {
  // Light grey background, monospace, smaller font. Wraps long lines.
  const padding = 6;
  const text = t.text ?? "";
  doc.font("Courier").fontSize(F_CODE);
  const h = doc.heightOfString(text, { width: BODY_W - padding * 2 });
  const startY = doc.y;
  doc
    .save()
    .fillColor("#f4f1ea")
    .rect(BODY_X, startY, BODY_W, h + padding * 2)
    .fill()
    .restore();
  doc
    .font("Courier")
    .fontSize(F_CODE)
    .fillColor("#333")
    .text(text, BODY_X + padding, startY + padding, {
      width: BODY_W - padding * 2,
    });
  doc.y = startY + h + padding * 2;
  doc.x = BODY_X;
  doc.fillColor("black");
  doc.moveDown(0.3);
}

function renderHr(doc: InstanceType<typeof PDFDocument>) {
  doc.moveDown(0.3);
  const y = doc.y;
  doc
    .save()
    .strokeColor("#ccc")
    .lineWidth(0.5)
    .moveTo(BODY_X, y)
    .lineTo(BODY_X + BODY_W, y)
    .stroke()
    .restore();
  doc.moveDown(0.5);
}

function renderToken(
  doc: InstanceType<typeof PDFDocument>,
  t: Tokens.Generic
) {
  switch (t.type) {
    case "heading":
      renderHeading(doc, t as Tokens.Heading);
      return;
    case "paragraph":
      renderParagraph(doc, t as Tokens.Paragraph);
      return;
    case "blockquote":
      renderBlockquote(doc, t as Tokens.Blockquote);
      return;
    case "list":
      renderList(doc, t as Tokens.List);
      return;
    case "table":
      renderTable(doc, t as Tokens.Table);
      return;
    case "code":
      renderCode(doc, t as Tokens.Code);
      return;
    case "hr":
      renderHr(doc);
      return;
    case "space":
      doc.moveDown(0.3);
      return;
    case "html": {
      const html = (t as Tokens.HTML).text ?? "";
      // Skip HTML-only blocks that are pure tags; render any text content.
      const stripped = html.replace(/<[^>]+>/g, "").trim();
      if (stripped) {
        doc.font("Helvetica").fontSize(F_BODY).fillColor("black").text(stripped);
        doc.moveDown(0.4);
      }
      return;
    }
    default: {
      // Unknown / inline-at-block-level — emit text if present.
      const text =
        (t as Tokens.Generic & { text?: string }).text ??
        (t as Tokens.Generic & { raw?: string }).raw ??
        "";
      if (text) {
        doc.font("Helvetica").fontSize(F_BODY).fillColor("black").text(String(text));
        doc.moveDown(0.3);
      }
    }
  }
}

function decoratePage(
  doc: InstanceType<typeof PDFDocument>,
  pageNum: number,
  opts: PdfRenderOptions
) {
  // Decorations sit in the margin. Let PDFKit draw there without flowing
  // the footer onto an extra page.
  const previousBottom = doc.page.margins.bottom;
  doc.page.margins.bottom = 0;
  const top = MARGIN - 36;
  const bottom = PAGE_H - MARGIN + 18;
  doc.save().font("Helvetica").fontSize(8).fillColor("#888");
  if (opts.page_header) {
    doc.text(opts.page_header, BODY_X, top, {
      width: BODY_W,
      align: "right",
    });
  }
  const footerLeft = opts.page_footer ?? "";
  const pageLabel = `Page ${pageNum}`;
  doc.text(footerLeft, BODY_X, bottom, {
    width: BODY_W / 2,
    align: "left",
    lineBreak: false,
  });
  doc.text(pageLabel, BODY_X + BODY_W / 2, bottom, {
    width: BODY_W / 2,
    align: "right",
    lineBreak: false,
  });
  doc.restore();
  doc.page.margins.bottom = previousBottom;
}

export async function renderMarkdownToPdf(
  markdown: string,
  options: PdfRenderOptions = {}
): Promise<Buffer> {
  const tokens = marked.lexer(markdown);

  const doc = new PDFDocument({
    size: "LETTER",
    margins: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN },
    info: {
      Title: options.page_header ?? "Appeals Packet",
      Author: "the practice Denials & Appeals",
      Producer: "rcm-agents",
      Creator: "rcm-agents",
    },
    bufferPages: true,
  });

  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done: Promise<Buffer> = new Promise((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  // Render body.
  doc.font("Helvetica").fontSize(F_BODY).fillColor("black");
  for (const t of tokens) renderToken(doc, t as Tokens.Generic);

  // After all content is laid out, paint page header/footer on every
  // page. bufferPages mode lets us go back and decorate.
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    decoratePage(doc, range.start + i + 1, options);
  }

  doc.end();
  return done;
}
