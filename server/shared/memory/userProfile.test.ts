/**
 * Run with: tsx server/shared/memory/userProfile.test.ts
 *
 * The userProfile store is a SHARED singleton at
 * server/shared/memory/USER.md. Tests rewrite it during the run, so
 * each test starts by clearing it. We restore the original contents
 * (if any) at the end so the developer's real profile isn't blown
 * away by running tests.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, unlinkSync } from "fs";
import {
  addUserFact,
  removeUserFact,
  replaceUserFact,
  viewUserProfile,
  renderUserProfileBlock,
  userProfilePath,
  USER_PROFILE_LIMIT,
} from "./userProfile.ts";

const path = userProfilePath();
let savedOriginal: string | null = null;

before(() => {
  if (existsSync(path)) {
    savedOriginal = readFileSync(path, "utf-8");
  }
  // Start each test run from empty.
  if (existsSync(path)) unlinkSync(path);
});

after(() => {
  if (savedOriginal !== null) {
    writeFileSync(path, savedOriginal);
  } else if (existsSync(path)) {
    unlinkSync(path);
  }
});

function reset() {
  if (existsSync(path)) unlinkSync(path);
}

test("viewUserProfile on empty store returns 0 entries / 0% used", () => {
  reset();
  const r = viewUserProfile();
  assert.equal(r.success, true);
  assert.deepEqual(r.entries, []);
  assert.equal(r.used, 0);
  assert.equal(r.percent, 0);
});

test("addUserFact appends + updates the on-disk header", () => {
  reset();
  const r = addUserFact("Prefers terse replies, no preamble.");
  assert.equal(r.success, true);
  assert.match(r.message ?? "", /Added/);
  // Verify on-disk content has the header + entry
  const text = readFileSync(path, "utf-8");
  assert.match(text, /USER PROFILE \[\d+%/);
  assert.match(text, /Prefers terse replies/);
});

test("addUserFact rejects empty content", () => {
  reset();
  const r = addUserFact("   ");
  assert.equal(r.success, false);
  assert.match(r.error ?? "", /Empty/);
});

test("duplicate addUserFact is silent no-op", () => {
  reset();
  addUserFact("Uses macOS 14, Homebrew, Docker Desktop.");
  const dup = addUserFact("Uses macOS 14, Homebrew, Docker Desktop.");
  assert.equal(dup.success, true);
  assert.match(dup.message ?? "", /Duplicate/);
  assert.equal(viewUserProfile().entries?.length, 1);
});

test("addUserFact returns budget error + current_entries when over cap", () => {
  reset();
  // Fill close to the limit with one big entry
  const filler = "x".repeat(USER_PROFILE_LIMIT - 100);
  addUserFact(filler);
  // Adding one more 200-char entry should bust the budget
  const big = "y".repeat(200);
  const r = addUserFact(big);
  assert.equal(r.success, false);
  assert.match(r.error ?? "", /exceed the limit/);
  assert.ok(Array.isArray(r.current_entries));
  assert.equal(r.current_entries?.length, 1);
});

test("replaceUserFact swaps an entry by unique substring", () => {
  reset();
  addUserFact("Project foo on Go 1.22");
  addUserFact("Prefers Pytest with -v");
  const r = replaceUserFact("Go 1.22", "Project foo on Go 1.23, sqlc + chi");
  assert.equal(r.success, true);
  const v = viewUserProfile();
  assert.ok(v.entries?.some((e) => e.includes("Go 1.23")));
  assert.ok(!v.entries?.some((e) => e.includes("Go 1.22")));
});

test("replaceUserFact errors on no match with current_entries", () => {
  reset();
  addUserFact("Existing entry.");
  const r = replaceUserFact("nothing matches this", "new");
  assert.equal(r.success, false);
  assert.match(r.error ?? "", /No entry contains/);
  assert.deepEqual(r.current_entries, ["Existing entry."]);
});

test("replaceUserFact errors on ambiguous match with matching_entries", () => {
  reset();
  addUserFact("Likes Python.");
  addUserFact("Python is the team default.");
  const r = replaceUserFact("Python", "new");
  assert.equal(r.success, false);
  assert.match(r.error ?? "", /entries match/);
  assert.equal(r.matching_entries?.length, 2);
});

test("removeUserFact deletes an entry by unique substring", () => {
  reset();
  addUserFact("Keep this.");
  addUserFact("Drop this old workaround.");
  const r = removeUserFact("old workaround");
  assert.equal(r.success, true);
  assert.match(r.removed ?? "", /old workaround/);
  const v = viewUserProfile();
  assert.equal(v.entries?.length, 1);
  assert.ok(v.entries?.[0].includes("Keep"));
});

test("removeUserFact errors when ambiguous", () => {
  reset();
  addUserFact("python alpha");
  addUserFact("python beta");
  const r = removeUserFact("python");
  assert.equal(r.success, false);
  assert.equal(r.matching_entries?.length, 2);
});

test("renderUserProfileBlock returns undefined on empty store", () => {
  reset();
  assert.equal(renderUserProfileBlock(), undefined);
});

test("renderUserProfileBlock renders entries with budget header", () => {
  reset();
  addUserFact("First fact.");
  addUserFact("Second fact.");
  const block = renderUserProfileBlock() ?? "";
  assert.match(block, /## User Profile \[\d+% — \d+\/\d+ chars\]/);
  assert.match(block, /- First fact\./);
  assert.match(block, /- Second fact\./);
});

test("char accounting: used reflects entry chars only (separators excluded)", () => {
  reset();
  addUserFact("abc"); // 3 chars
  addUserFact("defgh"); // 5 chars
  const r = viewUserProfile();
  assert.equal(r.used, 8);
});

test("replaceUserFact rejects when replacement would bust the budget", () => {
  reset();
  addUserFact("x".repeat(USER_PROFILE_LIMIT - 100));
  addUserFact("short");
  const huge = "y".repeat(USER_PROFILE_LIMIT);
  const r = replaceUserFact("short", huge);
  assert.equal(r.success, false);
  assert.match(r.error ?? "", /push profile to/);
});
