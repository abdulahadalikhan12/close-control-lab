import { runProjectedCheck } from "./core.mjs";

self.addEventListener("message", event => {
  const { id, payload, ledgerIndex = [] } = event.data;
  try {
    self.postMessage(runProjectedCheck(id, payload, ledgerIndex));
  } catch (error) {
    self.postMessage({ id, ok: false, issues: [{ code: "worker_error", message: error.message }], summary: "Worker failed", inputBytes: new TextEncoder().encode(JSON.stringify(payload)).length });
  }
});
