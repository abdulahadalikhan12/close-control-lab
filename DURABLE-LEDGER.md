# Durable journal workflow

The browser workbench runs in one tab. The Node.js CLI uses the same checks and sign-off rules with a local SQLite file that survives a process restart. Each command requires a client-generated request ID. An identical retry returns the recorded response. Reusing a request ID with a different operation fails.

## Walk through a posting

Run these commands with Node.js 24 or newer from the repository root. Use a new database file for the walkthrough.

```sh
node ledger-cli.mjs close.sqlite import import-001 fixtures/clean-journal.json
node ledger-cli.mjs close.sqlite check check-001 case-1
node ledger-cli.mjs close.sqlite approve prepare-001 case-1 "Maya Chen" preparer
node ledger-cli.mjs close.sqlite approve control-001 case-1 "Luis Flores" controller
node ledger-cli.mjs close.sqlite post post-001 case-1
node ledger-cli.mjs close.sqlite post post-001 case-1
node ledger-cli.mjs close.sqlite state
```

The second post attempt returns the original receipt with `replay: true`. The state contains one posting and one `journal.posted` audit event. Each command above starts a fresh Node process. To exercise an interruption, stop after either approval and resume with the same database path.

An edit with `node ledger-cli.mjs close.sqlite edit REQUEST_ID CASE_ID PATCH.json` resets checks and approvals for the new revision. The CLI reports rejected commands as errors. A database transaction keeps rejected commands from partially writing the ledger or consuming their request ID.

The SQLite transaction includes the current case revision, approvals, journal and event inserts, and the response receipt. Unique constraints block duplicates by journal ID and by entity, period, and source ID. The tests run two concurrent CLI processes with the same posting request and verify that one posts while the other reads its stored response. Triggers protect posted journals and audit rows from updates or deletes in this demo database.

This is a local, synthetic accounting workflow. The reviewer names are demonstrations of separate sign-off roles. Authentication, deployment permissions, backups, and any integration with an accounting system are outside this lab.
