import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CloseLab,
  SPECIALISTS,
  estimatePayloadSavings,
  journalFingerprint,
  projectForSpecialist,
  runChecks,
  runProjectedCheck,
} from "../src/core.mjs";

const clean = JSON.parse(readFileSync(new URL("../fixtures/clean-journal.json", import.meta.url), "utf8"));
const unbalanced = JSON.parse(readFileSync(new URL("../fixtures/unbalanced-journal.json", import.meta.url), "utf8"));
const gap = JSON.parse(readFileSync(new URL("../fixtures/provenance-gap.json", import.meta.url), "utf8"));

function tickingClock() {
  let second = 0;
  return () => new Date(Date.UTC(2026, 10, 30, 12, 0, second++)).toISOString();
}

function labWithClean() {
  const lab = new CloseLab(undefined, tickingClock());
  const cleanCase = lab.addJournal(clean);
  return { lab, cleanCase };
}

function signBoth(lab, caseId) {
  lab.approve(caseId, "Maya Chen", "preparer");
  lab.approve(caseId, "Luis Flores", "controller");
}

test("worker results obtained before an edit cannot authorize the next revision", () => {
  const { lab, cleanCase } = labWithClean();
  const results = runChecks(cleanCase.data);
  lab.editJournal(cleanCase.id, { sourceId: "" });
  assert.throws(() => lab.recordChecks(cleanCase.id, cleanCase.revision, results), /edited while checks ran/);
  assert.equal(lab.exportState().journals[0].checks, null);
  assert.equal(lab.runChecks(cleanCase.id).results.every(result => result.ok), false);
});

test("clean journal passes all deterministic checks; failure fixtures are specific", () => {
  assert.equal(runChecks(clean).every(result => result.ok), true);
  const balance = runChecks(unbalanced).find(result => result.id === "integrity");
  assert.equal(balance.ok, false);
  assert.ok(balance.issues.some(item => item.code === "unbalanced" && item.message.includes("18¢")));
  const provenance = runChecks(gap).find(result => result.id === "provenance");
  assert.equal(provenance.ok, false);
  assert.deepEqual(provenance.issues.map(item => item.code), ["required_field", "invalid_period"]);
});

test("integer cents validation rejects fractions, negative values, two-sided lines, and zero total", () => {
  const invalid = structuredClone(clean);
  invalid.lines[0].debitCents = 1.25;
  invalid.lines[1].creditCents = -1;
  const issues = runChecks(invalid).find(result => result.id === "integrity").issues;
  assert.ok(issues.some(item => item.code === "invalid_cents"));
  const twoSided = structuredClone(clean);
  twoSided.lines[0].creditCents = 1;
  assert.ok(runChecks(twoSided).find(result => result.id === "integrity").issues.some(item => item.code === "two_sided_line"));
  const zero = structuredClone(clean);
  zero.lines.forEach(line => { line.debitCents = 0; line.creditCents = 0; });
  assert.ok(runChecks(zero).find(result => result.id === "integrity").issues.some(item => item.code === "zero_total"));
});

test("specialists receive narrow projections; measured journal input is smaller than full-packet fanout", () => {
  const integrity = projectForSpecialist("integrity", clean);
  const provenance = projectForSpecialist("provenance", clean);
  const identity = projectForSpecialist("identity", clean);
  assert.deepEqual(Object.keys(integrity).sort(), ["journalId", "lines"]);
  assert.equal(provenance.currency, "EUR");
  assert.ok(identity.identityDigest);
  assert.equal("description" in identity, false);
  assert.equal("lines" in identity, false);
  const estimate = estimatePayloadSavings(clean);
  assert.equal(estimate.specialists.length, 3);
  assert.equal(estimate.fullBroadcastBytes, estimate.fullBytes * SPECIALISTS.length);
  assert.ok(estimate.totalSpecialistBytes < estimate.fullBroadcastBytes);
  assert.ok(estimate.avoidedBytes > 0);
});

test("parallel-worker check contract detects ledger replay using only the identity projection", () => {
  const posted = { journalId: clean.journalId, sourceId: clean.sourceId, entity: clean.entity, period: clean.period, fingerprint: journalFingerprint(clean) };
  const result = runProjectedCheck("identity", projectForSpecialist("identity", clean), [posted]);
  assert.equal(result.ok, false);
  assert.ok(result.issues.some(item => item.code === "journal_id_used"));
  assert.ok(result.issues.some(item => item.code === "replay_detected"));
});

test("two distinct signatures are required and posting is idempotent", () => {
  const { lab, cleanCase } = labWithClean();
  lab.runChecks(cleanCase.id);
  assert.throws(() => lab.post(cleanCase.id), /Both named sign-off gates/);
  lab.approve(cleanCase.id, "Maya Chen", "preparer");
  assert.throws(() => lab.approve(cleanCase.id, "Maya Chen", "controller"), /different named reviewer/);
  lab.approve(cleanCase.id, "Luis Flores", "controller");
  const firstReceipt = lab.post(cleanCase.id);
  const stateAfterFirst = lab.exportState();
  const retryReceipt = lab.post(cleanCase.id);
  const stateAfterRetry = lab.exportState();
  assert.deepEqual(retryReceipt, firstReceipt);
  assert.equal(stateAfterFirst.ledger.length, 1);
  assert.equal(stateAfterRetry.ledger.length, 1);
  assert.equal(stateAfterRetry.audit.filter(event => event.type === "journal.posted").length, 1);
  assert.throws(() => lab.editJournal(cleanCase.id, { description: "Changed after post" }), /immutable/);
  assert.throws(() => lab.runChecks(cleanCase.id), /immutable/);
  assert.throws(() => lab.approve(cleanCase.id, "Tess", "preparer"), /immutable/);
});

test("editing a checked or approved journal invalidates its checks and both signatures", () => {
  const { lab, cleanCase } = labWithClean();
  lab.runChecks(cleanCase.id);
  lab.approve(cleanCase.id, "Maya Chen", "preparer");
  lab.approve(cleanCase.id, "Luis Flores", "controller");
  const edited = lab.editJournal(cleanCase.id, { description: "Updated synthetic description" });
  assert.equal(edited.revision, 1);
  assert.equal(edited.checks, null);
  assert.deepEqual(edited.approvals, []);
  assert.equal(edited.status, "draft");
  assert.throws(() => lab.approve(cleanCase.id, "Ravi Singh", "preparer"), /Run checks/);
  assert.throws(() => lab.post(cleanCase.id), /Run checks/);
});

test("source/entity/period duplicates and posting-time races are rejected", () => {
  const { lab, cleanCase } = labWithClean();
  const twin = structuredClone(clean);
  twin.journalId = "JE-2026-11-OTHER";
  const twinCase = lab.addJournal(twin);
  lab.runChecks(cleanCase.id);
  lab.runChecks(twinCase.id);
  signBoth(lab, cleanCase.id);
  signBoth(lab, twinCase.id);
  lab.post(cleanCase.id);
  assert.throws(() => lab.post(twinCase.id), /Duplicate or replay blocked/);
  const state = lab.exportState();
  assert.equal(state.ledger.length, 1);
  assert.ok(state.audit.some(event => event.type === "posting.blocked_duplicate"));
  const newTwin = lab.addJournal(twin);
  const identity = lab.runChecks(newTwin.id).results.find(result => result.id === "identity");
  assert.ok(identity.issues.some(item => item.code === "journal_id_used" || item.code === "source_period_used"));
});

test("snapshot export is detached from live state and audit entries keep their sequence", () => {
  const { lab, cleanCase } = labWithClean();
  const snapshot = lab.exportState();
  snapshot.journals[0].data.lines[0].debitCents = 0;
  assert.equal(lab.exportState().journals[0].data.lines[0].debitCents, clean.lines[0].debitCents);
  lab.runChecks(cleanCase.id);
  const events = lab.exportState().audit;
  assert.deepEqual(events.map(event => event.sequence), events.map((_, index) => index + 1));
});
