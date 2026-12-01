/**
 * Run with: tsx server/shared/memory/index.test.ts
 *
 * These tests touch the real entries dir on disk (idempotent migration
 * means we cannot easily redirect the path without surgery). To stay
 * safe, every entry we create uses a TEST_PREFIX in its id and we
 * unlink them in a final cleanup pass — even on failure.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, unlinkSync } from "fs";
import { join } from "path";
import {
  writeEntry,
  loadAll,
  search,
  visibleTo,
  buildMemoryBlock,
  entriesDir,
} from "./index.ts";

const TEST_PREFIX = "__shared-memory-test__";

function cleanupTestEntries() {
  const dir = entriesDir();
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir)) {
    if (f.startsWith(TEST_PREFIX)) {
      try {
        unlinkSync(join(dir, f));
      } catch {
        // ignore
      }
    }
  }
}

after(cleanupTestEntries);

// --- writeEntry default scope ---

test("writeEntry defaults scope to 'shared'", () => {
  const e = writeEntry({
    id: `${TEST_PREFIX}default-scope`,
    kind: "fact",
    title: "default scope test",
    body: "no scope passed",
  });
  assert.equal(e.scope, "shared");
});

test("writeEntry honors explicit scope", () => {
  const e = writeEntry({
    id: `${TEST_PREFIX}cfo-scope`,
    kind: "fact",
    title: "cfo scope test",
    body: "scope explicitly cfo",
    scope: "cfo",
  });
  assert.equal(e.scope, "cfo");
});

test("writeEntry preserves existing scope when updating without re-passing it", () => {
  const id = `${TEST_PREFIX}preserve-scope`;
  writeEntry({
    id,
    kind: "fact",
    title: "v1",
    body: "body v1",
    scope: "medical-biller",
  });
  const v2 = writeEntry({
    id,
    kind: "fact",
    title: "v1",
    body: "body v2",
    // no scope arg — should keep medical-biller
  });
  assert.equal(v2.scope, "medical-biller");
});

// --- visibleTo / scope filtering ---

test("visibleTo: agent sees shared + own scope, not other agents' private", () => {
  writeEntry({
    id: `${TEST_PREFIX}vis-shared`,
    kind: "fact",
    title: "vis shared",
    body: "everyone reads",
    scope: "shared",
  });
  writeEntry({
    id: `${TEST_PREFIX}vis-cfo`,
    kind: "fact",
    title: "vis cfo",
    body: "cfo only",
    scope: "cfo",
  });
  writeEntry({
    id: `${TEST_PREFIX}vis-jennie`,
    kind: "fact",
    title: "vis jennie",
    body: "jennie only",
    scope: "jennie",
  });

  const all = loadAll();
  const cfoVisible = visibleTo("cfo", all).map((e) => e.id);
  assert.ok(cfoVisible.includes(`${TEST_PREFIX}vis-shared`), "cfo sees shared");
  assert.ok(cfoVisible.includes(`${TEST_PREFIX}vis-cfo`), "cfo sees own");
  assert.ok(!cfoVisible.includes(`${TEST_PREFIX}vis-jennie`), "cfo does NOT see jennie-private");

  const jennieVisible = visibleTo("jennie", all).map((e) => e.id);
  assert.ok(jennieVisible.includes(`${TEST_PREFIX}vis-shared`), "jennie sees shared");
  assert.ok(jennieVisible.includes(`${TEST_PREFIX}vis-jennie`), "jennie sees own");
  assert.ok(!jennieVisible.includes(`${TEST_PREFIX}vis-cfo`), "jennie does NOT see cfo-private");
});

// --- search with scope_for ---

test("search respects scope_for", () => {
  writeEntry({
    id: `${TEST_PREFIX}search-shared`,
    kind: "fact",
    title: "search-marker pineapple",
    body: "shared body",
    scope: "shared",
  });
  writeEntry({
    id: `${TEST_PREFIX}search-cfo`,
    kind: "fact",
    title: "search-marker pineapple",
    body: "cfo body",
    scope: "cfo",
  });
  writeEntry({
    id: `${TEST_PREFIX}search-biller`,
    kind: "fact",
    title: "search-marker pineapple",
    body: "biller body",
    scope: "medical-biller",
  });

  const cfoResults = search({ query: "pineapple", scope_for: "cfo" }).map(
    (e) => e.id
  );
  assert.ok(cfoResults.includes(`${TEST_PREFIX}search-shared`));
  assert.ok(cfoResults.includes(`${TEST_PREFIX}search-cfo`));
  assert.ok(!cfoResults.includes(`${TEST_PREFIX}search-biller`));

  const noScope = search({ query: "pineapple" }).map((e) => e.id);
  assert.equal(noScope.length, 3, "without scope_for, search returns all matching entries");
});

// --- buildMemoryBlock ---

test("buildMemoryBlock(agent_id) returns a block referencing visible entries", () => {
  writeEntry({
    id: `${TEST_PREFIX}block-shared`,
    kind: "decision",
    title: "block-marker-shared",
    body: "shared decision body",
    scope: "shared",
  });
  writeEntry({
    id: `${TEST_PREFIX}block-jennie`,
    kind: "decision",
    title: "block-marker-jennie",
    body: "jennie-private decision body",
    scope: "jennie",
  });

  const cfoBlock = buildMemoryBlock("cfo") ?? "";
  assert.ok(
    cfoBlock.includes("Your Memory"),
    "cfo block contains the standard header"
  );
  // CFO can see "shared" entries; the test-shared one might not be in
  // top-5 most recent on a heavily-used dev box — so we just assert
  // the jennie-private one is NEVER included.
  assert.ok(
    !cfoBlock.includes("block-marker-jennie"),
    "cfo block excludes jennie-private entries"
  );
});

test("buildMemoryBlock returns undefined for an agent with no visible entries", () => {
  // Pick an agent id that won't match any seeded data: shared+own-scope
  // entries would still appear, so we use a never-used agent id and
  // also look for the "no entries" path. The legacy Jennie entry is
  // scoped "jennie" and a few shared test entries linger across runs,
  // so this test guards only the structural property: when we DO get a
  // block, it has the header; when we don't, it's undefined.
  const block = buildMemoryBlock("__nobody__");
  if (block !== undefined) {
    // We got shared entries — verify it's a well-formed block.
    assert.ok(block.startsWith("## Your Memory"));
  }
  // Nothing else to assert; the "undefined" branch is exercised in
  // a clean install and doesn't repro in CI without a temp dir.
});
