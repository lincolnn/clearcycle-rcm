import { Router } from "express";
import { loadAll, getOne } from "../canon/index.ts";
import { writeCanonFile } from "../canon/editor.ts";

const router = Router();

function idFromPath(path: string): string {
  // path is e.g. "/mission" or "/people/internal"; strip leading /.
  return path.replace(/^\/+/, "");
}

// GET /api/canon — list all files with metadata (no body).
router.get("/", (_req, res) => {
  const files = loadAll();
  res.json({
    count: files.length,
    files: files.map((f) => ({
      id: f.id,
      title: f.title,
      frontmatter: f.frontmatter,
      preview: f.body.slice(0, 160),
    })),
  });
});

// GET /api/canon/<id> where id may contain slashes.
// Using a middleware-style handler instead of a path pattern to sidestep
// Express 5 / path-to-regexp nested-wildcard quirks.
router.get(/^\/.+/, (req, res) => {
  const id = idFromPath(req.path);
  const f = getOne(id);
  if (!f) {
    res.status(404).json({ error: "not found", id });
    return;
  }
  res.json(f);
});

// PUT /api/canon/<id> — replace a canon file's raw content.
// Body: { raw: string }.
router.put(/^\/.+/, (req, res) => {
  const id = idFromPath(req.path);
  const { raw } = req.body ?? {};
  if (typeof raw !== "string" || raw.length === 0) {
    res.status(400).json({ error: "raw is required" });
    return;
  }
  try {
    writeCanonFile(id, raw);
    res.json({ ok: true, id });
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

export default router;
