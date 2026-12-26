# Close Control Lab

[Open the interactive demo](https://abdulahadalikhan12.github.io/close-control-lab/)

Close Control Lab is a standalone portfolio project for a synthetic month-end journal review. It demonstrates a controlled intake-to-post workflow with parallel deterministic checks, explicit human sign-off, edit invalidation, duplicate protection, and an append-only activity record.

The project is an independent technical exercise aligned with the public responsibilities in [Agent F's Full Stack Engineer role](https://agent-f.ai/pages/careers/full-stack-engineer.html) and its [public commitment to human sign-off](https://agent-f.ai/pages/newsroom/agent-f-raises-4m.html). It is not an Agent F product or integration.

## Run locally

Requires Node.js 24 or newer. There are no install steps or third-party runtime dependencies.

```sh
npm run dev
```

Open the local address printed by the server (defaults to `http://127.0.0.1:4173`). The browser flow uses ES modules and module Web Workers, so open it through the local server instead of double-clicking `index.html`.

## Try the workflow

The browser starts with a clean journal, an 18-cent imbalance, and a missing source/malformed period. Select a row to inspect it. Pick another scenario or upload a JSON file to see its intake preview; it joins the queue only when you choose **Add to review queue**.

For the clean case:

1. Run the three checks. They execute in parallel as separate local Web Workers.
2. Enter one name for the preparer signature and a different name for the controller signature.
3. Post the approved revision into the simulated ledger.
4. Post it again to receive the original receipt without another ledger row.
5. Load the replay fixture to see the duplicate and replay checks reject it.

Editing a journal creates a new revision and clears its checks and signatures. Posted journals are locked. Reset clears the browser sandbox and reseeds the examples.

### Browser data boundary

The browser saves its synthetic state in `localStorage` for this site origin. Journal JSON, specialist inputs, approvals, and audit events stay in the browser; the app makes no network or model calls. The visible checks are deterministic validation code, not AI. They validate integer cents, balance, required source/entity/period fields, month format, and journal identity against the simulated ledger.

Specialists receive typed subsets. The page measures UTF-8 JSON bytes sent as journal fields to the three workers, compares that with broadcasting the full normalized journal to each worker, and separately reports the ledger identity index. It reports bytes rather than token estimates; it does not estimate inference cost.

## Node CLI with durable local storage

The separate Node 24 CLI persists its workflow in a local SQLite file using the built-in `node:sqlite` module. Node currently labels that module experimental. See [DURABLE-LEDGER.md](./DURABLE-LEDGER.md) for the command syntax, restart/resume walkthrough, and storage boundaries.

Example:

```sh
node ledger-cli.mjs close.sqlite import import-001 fixtures/clean-journal.json
node ledger-cli.mjs close.sqlite check check-001 case-1
node ledger-cli.mjs close.sqlite approve prepare-001 case-1 "Maya Chen" preparer
node ledger-cli.mjs close.sqlite approve control-001 case-1 "Luis Flores" controller
node ledger-cli.mjs close.sqlite post post-001 case-1
node ledger-cli.mjs close.sqlite state
```

The browser uses `localStorage`; the CLI uses SQLite. They are independent demos and do not sync with one another.

## Tests and benchmark

```sh
npm test
npm run benchmark
```

The Node built-in tests cover balance and integer-cent failures, field projections, distinct signatures, edit invalidation, duplicate races, idempotent posting, immutable posted cases, detached snapshots, and SQLite restart/concurrency behavior. The benchmark runs synthetic deterministic checks serially in Node and prints measured timings and payload bytes. The browser itself runs the three specialists in parallel Web Workers. Neither path calls an AI model or external accounting provider.

## Demo files

The browser, benchmark, and CLI walkthrough all use the same fictional journals in [fixtures/](./fixtures/).

## Scope

This is a local workflow demonstration, not financial advice, payment processing, an accounting integration, or a production ledger. Reviewer names are typed labels for showing sign-off gates; the app does not authenticate people. The checks and SQLite constraints show engineering controls, but they do not provide deployment permissions, backups, recovery guarantees, or an operational accounting system.

Released under the MIT License; see [LICENSE](./LICENSE).
