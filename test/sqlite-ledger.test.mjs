import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { openDurableLedger } from "../src/sqlite-ledger.mjs";

const fixture = JSON.parse(readFileSync(new URL("../fixtures/clean-journal.json", import.meta.url), "utf8"));
const cli = fileURLToPath(new URL("../ledger-cli.mjs", import.meta.url));

function databaseFixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "close-control-"));
  const path = join(directory, "journal.sqlite");
  t.after(() => {
    rmSync(path, { force: true });
    rmdirSync(directory);
  });
  return path;
}

function execute(path, request, action, ...args) {
  const store = openDurableLedger(path);
  try {
    return store.execute(request, action, args);
  } finally {
    store.close();
  }
}

function readState(path) {
  const store = openDurableLedger(path);
  try {
    return store.state();
  } finally {
    store.close();
  }
}

function prepare(path, tag, journal = fixture) {
  const { id } = execute(path, tag + "-import", "import", journal).result;
  execute(path, tag + "-check", "check", id);
  execute(path, tag + "-prepare", "approve", id, "Reviewer A", "preparer");
  execute(path, tag + "-control", "approve", id, "Reviewer B", "controller");
  return id;
}

function postFromProcess(path, id) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, path, "post", "lost-response-42", id], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(stderr));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch (error) {
        reject(error);
      }
    });
  });
}

test("a commit survives process restart and two concurrent retries make one posting", async (t) => {
  const path = databaseFixture(t);
  const id = prepare(path, "persisted");
  assert.equal(readState(path).journals[0].approvals.length, 2);

  const receipts = await Promise.all([postFromProcess(path, id), postFromProcess(path, id)]);
  assert.deepEqual(receipts.map(({ replay }) => replay).sort(), [false, true]);
  assert.deepEqual(receipts[0].result, receipts[1].result);
  const state = readState(path);
  assert.equal(state.ledger.length, 1);
  assert.equal(state.audit.filter(({ type }) => type === "journal.posted").length, 1);
});

test("reusing a request ID with different data rejects the change", (t) => {
  const path = databaseFixture(t);
  const first = execute(path, "import-42", "import", fixture);
  assert.deepEqual(execute(path, "import-42", "import", { ...fixture }), { ...first, replay: true });
  assert.throws(() => execute(path, "import-42", "import", { ...fixture, sourceId: "different" }), /different operation/);
  assert.equal(readState(path).journals.length, 1);
});

test("editing after approval and competing eligible drafts cannot post", (t) => {
  const path = databaseFixture(t);
  const original = prepare(path, "first");
  const competitor = prepare(path, "second", { ...fixture, journalId: "another-journal" });
  execute(path, "first-edit", "edit", original, { description: "new source explanation" });
  assert.throws(() => execute(path, "stale-post", "post", original), /check|revision|approval/i);
  execute(path, "first-recheck", "check", original);
  execute(path, "first-reapprove", "approve", original, "Reviewer A", "preparer");
  execute(path, "first-control-new", "approve", original, "Reviewer B", "controller");
  execute(path, "first-post", "post", original);
  assert.throws(() => execute(path, "second-post", "post", competitor), /duplicate|source|posted/i);
  const state = readState(path);
  assert.equal(state.ledger.length, 1);
  assert.equal(state.audit.filter(({ type }) => type === "journal.posted").length, 1);
});

test("SQLite rejects changes to recorded postings and audit events", (t) => {
  const path = databaseFixture(t);
  execute(path, "post-1", "post", prepare(path, "locked"));
  const direct = new DatabaseSync(path);
  try {
    assert.throws(() => direct.exec("DELETE FROM posted_journal"), /append-only/);
    assert.throws(() => direct.exec("UPDATE audit_event SET document = '{}'"), /append-only/);
  } finally {
    direct.close();
  }
});
