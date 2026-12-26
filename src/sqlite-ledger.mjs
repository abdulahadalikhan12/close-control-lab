import { DatabaseSync } from "node:sqlite";
import { canonicalJson, CloseLab } from "./core.mjs";

const schema = `
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS workspace (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    case_sequence INTEGER NOT NULL
  ) STRICT;
  INSERT OR IGNORE INTO workspace (id, case_sequence) VALUES (1, 0);

  CREATE TABLE IF NOT EXISTS close_case (
    id TEXT PRIMARY KEY,
    position INTEGER NOT NULL UNIQUE,
    document TEXT NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS posted_journal (
    position INTEGER PRIMARY KEY,
    journal_id TEXT NOT NULL UNIQUE,
    entity TEXT NOT NULL,
    period TEXT NOT NULL,
    source_id TEXT NOT NULL,
    document TEXT NOT NULL,
    UNIQUE (entity, period, source_id)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS audit_event (
    position INTEGER PRIMARY KEY,
    document TEXT NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS command_receipt (
    request_id TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    result TEXT NOT NULL
  ) STRICT;

  CREATE TRIGGER IF NOT EXISTS posted_journal_no_update
    BEFORE UPDATE ON posted_journal BEGIN SELECT RAISE(ABORT, 'Posted journals are append-only'); END;
  CREATE TRIGGER IF NOT EXISTS posted_journal_no_delete
    BEFORE DELETE ON posted_journal BEGIN SELECT RAISE(ABORT, 'Posted journals are append-only'); END;
  CREATE TRIGGER IF NOT EXISTS audit_event_no_update
    BEFORE UPDATE ON audit_event BEGIN SELECT RAISE(ABORT, 'Audit events are append-only'); END;
  CREATE TRIGGER IF NOT EXISTS audit_event_no_delete
    BEFORE DELETE ON audit_event BEGIN SELECT RAISE(ABORT, 'Audit events are append-only'); END;
`;

const commands = new Map([
  ["import", { operation: "addJournal", arguments: 1 }],
  ["edit", { operation: "editJournal", arguments: 2 }],
  ["check", { operation: "runChecks", arguments: 1 }],
  ["approve", { operation: "approve", arguments: 3 }],
  ["post", { operation: "post", arguments: 1 }],
]);

export function openDurableLedger(path) {
  const db = new DatabaseSync(path);
  try {
    db.exec(schema);
  } catch (error) {
    db.close();
    throw error;
  }

  const cases = db.prepare("SELECT document FROM close_case ORDER BY position");
  const entries = db.prepare("SELECT document FROM posted_journal ORDER BY position");
  const audit = db.prepare("SELECT document FROM audit_event ORDER BY position");
  const sequence = db.prepare("SELECT case_sequence FROM workspace WHERE id = 1");
  const setSequence = db.prepare("UPDATE workspace SET case_sequence = ? WHERE id = 1");
  const putCase = db.prepare(`
    INSERT INTO close_case (id, position, document) VALUES (?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET document = excluded.document
  `);
  const addJournal = db.prepare(`
    INSERT INTO posted_journal (position, journal_id, entity, period, source_id, document)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const addAudit = db.prepare("INSERT INTO audit_event (position, document) VALUES (?, ?)");
  const getReceipt = db.prepare("SELECT payload, result FROM command_receipt WHERE request_id = ?");
  const addReceipt = db.prepare("INSERT INTO command_receipt (request_id, payload, result) VALUES (?, ?, ?)");

  function readState() {
    const readDocuments = (query) => query.all().map(({ document }) => JSON.parse(document));
    return {
      journals: readDocuments(cases),
      ledger: readDocuments(entries),
      audit: readDocuments(audit),
      sequence: sequence.get().case_sequence,
    };
  }

  function transaction(begin, perform) {
    db.exec(begin);
    try {
      const result = perform();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }

  function saveChanges(before, after) {
    const previousCases = new Map(before.journals.map((item) => [item.id, JSON.stringify(item)]));
    for (const [index, item] of after.journals.entries()) {
      const encoded = JSON.stringify(item);
      if (previousCases.get(item.id) !== encoded) putCase.run(item.id, index + 1, encoded);
    }
    after.ledger.slice(before.ledger.length).forEach((entry, index) => {
      addJournal.run(before.ledger.length + index + 1, entry.journalId, entry.entity, entry.period,
        entry.sourceId, JSON.stringify(entry));
    });
    after.audit.slice(before.audit.length).forEach((event, index) => {
      addAudit.run(before.audit.length + index + 1, JSON.stringify(event));
    });
    if (before.sequence !== after.sequence) setSequence.run(after.sequence);
  }

  return {
    state() {
      return transaction("BEGIN", readState);
    },
    execute(requestId, action, args) {
      const command = commands.get(action);
      if (!command || !Array.isArray(args) || args.length !== command.arguments) {
        throw new Error("Invalid operation or wrong number of arguments.");
      }
      if (typeof requestId !== "string" || !requestId.trim() || requestId.length > 128) {
        throw new Error("A request ID of 1 to 128 characters is required.");
      }
      const payload = canonicalJson([action, args]);
      return transaction("BEGIN IMMEDIATE", () => {
        const previous = getReceipt.get(requestId);
        if (previous) {
          if (previous.payload !== payload) throw new Error("Request ID already used with a different operation.");
          return { replay: true, result: JSON.parse(previous.result) };
        }
        const before = readState();
        const lab = new CloseLab(structuredClone(before));
        const result = lab[command.operation](...args);
        saveChanges(before, lab.exportState());
        addReceipt.run(requestId, payload, JSON.stringify(result));
        return { replay: false, result };
      });
    },
    close() {
      db.close();
    },
  };
}
