/**
 * Run with: tsx --test server/shared/delegation/authorization.test.ts
 *
 * Validates the authorization matrix and the allowedTargetsFor() helper
 * used by capability discovery. The fork has three agents: the
 * medical-biller orchestrator and its two sub-agents (prior-auth,
 * denials-appeals).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isAuthorized,
  allowedTargetsFor,
  chainWouldLoop,
  MAX_DELEGATION_DEPTH,
} from "../../agents/authorization.ts";

test("founder can call every agent", () => {
  for (const target of [
    "medical-biller",
    "payment-reconciliation",
    "pre-submission",
    "prior-auth",
    "denials-appeals",
    "eligibility-verification",
    "revenue-intelligence",
  ]) {
    assert.ok(isAuthorized(target, "founder"), `founder should reach ${target}`);
  }
});

test("medical-biller can ask its sub-agents", () => {
  assert.ok(isAuthorized("prior-auth", "agent:medical-biller"));
  assert.ok(isAuthorized("denials-appeals", "agent:medical-biller"));
  assert.ok(isAuthorized("revenue-intelligence", "agent:medical-biller"));
});

test("sub-agents cannot call each other or back up to medical-biller", () => {
  assert.equal(isAuthorized("denials-appeals", "agent:prior-auth"), false);
  assert.equal(isAuthorized("prior-auth", "agent:denials-appeals"), false);
  assert.equal(isAuthorized("medical-biller", "agent:prior-auth"), false);
  assert.equal(isAuthorized("medical-biller", "agent:denials-appeals"), false);
});

test("cron and eval can reach every agent (scheduled runs + golden-set)", () => {
  for (const caller of ["cron", "eval"]) {
    for (const target of ["medical-biller", "prior-auth", "denials-appeals"]) {
      assert.ok(isAuthorized(target, caller), `${caller} should reach ${target}`);
    }
  }
});

test("unknown caller is denied", () => {
  assert.equal(isAuthorized("medical-biller", "agent:nobody"), false);
  assert.equal(isAuthorized("medical-biller", "founder-impersonator"), false);
});

test("unknown target is denied (no policy = closed)", () => {
  assert.equal(isAuthorized("phantom", "founder"), false);
});

test("allowedTargetsFor: medical-biller can reach its sub-agents", () => {
  const targets = allowedTargetsFor("agent:medical-biller").sort();
  assert.deepEqual(targets, [
    "denials-appeals",
    "eligibility-verification",
    "payment-reconciliation",
    "pre-submission",
    "prior-auth",
    "revenue-intelligence",
  ]);
});

test("allowedTargetsFor: founder can reach every agent", () => {
  const targets = allowedTargetsFor("founder").sort();
  assert.deepEqual(targets, [
    "denials-appeals",
    "eligibility-verification",
    "medical-biller",
    "payment-reconciliation",
    "pre-submission",
    "prior-auth",
    "revenue-intelligence",
  ]);
});

test("allowedTargetsFor: a sub-agent reaches nothing (leaf)", () => {
  assert.deepEqual(allowedTargetsFor("agent:prior-auth"), []);
  assert.deepEqual(allowedTargetsFor("agent:denials-appeals"), []);
});

test("chainWouldLoop catches a self-call", () => {
  assert.ok(chainWouldLoop(["agent:medical-biller"], "medical-biller"));
});

test("chainWouldLoop catches a multi-hop loop", () => {
  // founder → medical-biller → prior-auth → medical-biller would loop
  assert.ok(
    chainWouldLoop(
      ["founder", "agent:medical-biller", "agent:prior-auth"],
      "medical-biller"
    )
  );
});

test("chainWouldLoop accepts a fresh hop", () => {
  assert.equal(
    chainWouldLoop(["founder", "agent:medical-biller"], "prior-auth"),
    false
  );
});

test("MAX_DELEGATION_DEPTH is sane", () => {
  assert.ok(MAX_DELEGATION_DEPTH >= 2 && MAX_DELEGATION_DEPTH <= 5);
});
