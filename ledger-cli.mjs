import { readFileSync } from "node:fs";
import { openDurableLedger } from "./src/sqlite-ledger.mjs";

const commands = `
Usage:
  node ledger-cli.mjs DATABASE state
  node ledger-cli.mjs DATABASE import REQUEST_ID JOURNAL.json
  node ledger-cli.mjs DATABASE edit REQUEST_ID CASE_ID PATCH.json
  node ledger-cli.mjs DATABASE check REQUEST_ID CASE_ID
  node ledger-cli.mjs DATABASE approve REQUEST_ID CASE_ID REVIEWER preparer|controller
  node ledger-cli.mjs DATABASE post REQUEST_ID CASE_ID
`;

function readJson(file) {
  if (!file) throw new Error("A JSON file path is required.");
  return JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

function run([database, action, requestId, ...args]) {
  if (!database || database === "--help" || database === "-h") {
    console.log(commands.trim());
    return;
  }
  const store = openDurableLedger(database);
  try {
    if (action === "state" && !requestId) {
      console.log(JSON.stringify(store.state(), null, 2));
      return;
    }
    if (action === "import" && args.length === 1) args[0] = readJson(args[0]);
    if (action === "edit" && args.length === 2) args[1] = readJson(args[1]);
    console.log(JSON.stringify(store.execute(requestId, action, args), null, 2));
  } finally {
    store.close();
  }
}

try {
  run(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
