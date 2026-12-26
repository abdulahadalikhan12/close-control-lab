import {
  CloseLab,
  SPECIALISTS,
  estimatePayloadSavings,
  normalizeJournal,
  projectForSpecialist,
} from "./core.mjs";

const STORAGE_KEY = "close-control-lab.v1";
const FIXTURES = {
  "clean-journal": "../fixtures/clean-journal.json",
  "unbalanced-journal": "../fixtures/unbalanced-journal.json",
  "provenance-gap": "../fixtures/provenance-gap.json",
  "replay-journal": "../fixtures/replay-journal.json",
};
const statusLabels = {
  draft: "Draft",
  needs_attention: "Needs attention",
  review: "In review",
  ready_to_post: "Ready to post",
  posted: "Posted",
};
const specialistLabels = Object.fromEntries(SPECIALISTS.map(item => [item.id, item.name]));
const byId = id => document.getElementById(id);
const encoder = new TextEncoder();
let lab = restoreLab();
let selectedId = null;
let pendingPreview = null;
let toastTimer = null;
let measuredRun = null;
let checksRunning = false;
let reviewers = { preparer: "", controller: "" };

if (!lab.exportState().journals.length) {
  for (const fixtureName of ["clean-journal", "unbalanced-journal", "provenance-gap"]) {
    const fixture = await fetchFixture(fixtureName);
    lab.addJournal(fixture);
  }
  persist();
}
selectedId = lab.exportState().journals.find(item => item.status !== "posted")?.id ?? lab.exportState().journals[0]?.id ?? null;
setNewJournalExample();
bindEvents();
render();

function restoreLab() {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return new CloseLab(stored ? JSON.parse(stored) : undefined);
  } catch {
    return new CloseLab();
  }
}

function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(lab.exportState()));
  } catch {
    announce("Browser storage is unavailable or full. This session may not survive a reload.", "error");
  }
}

function state() { return lab.exportState(); }
function selected() { return state().journals.find(item => item.id === selectedId) ?? null; }

function bindEvents() {
  byId("new-journal").addEventListener("click", () => byId("new-dialog").showModal());
  byId("run-checks").addEventListener("click", runParallelChecks);
  byId("edit-button").addEventListener("click", openEdit);
  byId("post-entry").addEventListener("click", postSelected);
  byId("preview-fixture").addEventListener("click", previewSelectedFixture);
  byId("commit-preview").addEventListener("click", commitPreview);
  byId("clear-preview").addEventListener("click", clearPreview);
  byId("search").addEventListener("input", renderQueue);
  byId("filter").addEventListener("change", renderQueue);
  byId("journal-rows").addEventListener("click", event => {
    const button = event.target.closest("[data-open]");
    if (button) setSelected(button.dataset.open);
  });
  byId("journal-file").addEventListener("change", async event => {
    const file = event.target.files?.[0];
    if (file) await previewFile(file);
    event.target.value = "";
  });
  const dropZone = document.querySelector(".file-drop");
  dropZone.addEventListener("dragover", event => { event.preventDefault(); dropZone.classList.add("dragging"); });
  dropZone.addEventListener("dragleave", () => dropZone.classList.remove("dragging"));
  dropZone.addEventListener("drop", async event => {
    event.preventDefault();
    dropZone.classList.remove("dragging");
    const file = event.dataTransfer?.files?.[0];
    if (file) await previewFile(file);
  });
  byId("save-edit").addEventListener("click", saveEdit);
  byId("add-journal").addEventListener("click", addManualJournal);
  byId("reset-demo").addEventListener("click", resetSandbox);
  byId("approval-gates").addEventListener("input", event => {
    const input = event.target.closest("[data-reviewer]");
    if (input) reviewers[input.dataset.reviewer] = input.value;
  });
  byId("approval-gates").addEventListener("click", event => {
    const button = event.target.closest("[data-approve]");
    if (!button) return;
    try {
      lab.approve(selectedId, reviewers[button.dataset.approve], button.dataset.approve);
      persist();
      announce(`${button.dataset.approve === "preparer" ? "Preparer" : "Controller"} signature recorded.`);
      render();
    } catch (error) { showWorkflowMessage(error.message, "error"); }
  });
}

async function fetchFixture(name) {
  const response = await fetch(new URL(FIXTURES[name], import.meta.url));
  if (!response.ok) throw new Error(`Could not load ${name} (${response.status}).`);
  return normalizeJournal(await response.json());
}

async function previewSelectedFixture() {
  const name = byId("fixture-select").value;
  try {
    const journal = await fetchFixture(name);
    setPreview(journal, name.replaceAll("-", " "));
  } catch (error) { announce(error.message, "error"); }
}

async function previewFile(file) {
  if (file.size > 1_000_000) return announce("Choose a JSON file smaller than 1 MB.", "error");
  try {
    const journal = normalizeJournal(JSON.parse(await file.text()));
    setPreview(journal, file.name);
  } catch (error) { announce(`That file could not be previewed: ${error.message}`, "error"); }
}

function setPreview(journal, sourceLabel) {
  pendingPreview = { journal, sourceLabel };
  byId("preview-name").textContent = sourceLabel;
  byId("preview-summary").textContent = `${journal.journalId || "No journal ID"} · ${journal.entity || "No entity"} · ${journal.period || "No period"} · ${journal.lines.length} line(s)`;
  byId("preview-json").textContent = JSON.stringify(journal, null, 2);
  byId("intake-preview").hidden = false;
  byId("intake-preview").scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function clearPreview() {
  pendingPreview = null;
  byId("intake-preview").hidden = true;
}

function commitPreview() {
  if (!pendingPreview) return;
  const { journal } = pendingPreview;
  try {
    const item = lab.addJournal(journal);
    selectedId = item.id;
    reviewers = { preparer: "", controller: "" };
    persist();
    clearPreview();
    render();
    announce(`${journal.journalId || "Journal"} added to the review queue.`);
    byId("selected-workflow").scrollIntoView({ block: "start", behavior: "smooth" });
  } catch (error) { announce(error.message, "error"); }
}

function setSelected(id) {
  selectedId = id;
  reviewers = { preparer: "", controller: "" };
  showWorkflowMessage("");
  render();
  if (window.matchMedia("(max-width: 790px)").matches) byId("selected-workflow").scrollIntoView({ block: "start", behavior: "smooth" });
}

async function runParallelChecks() {
  const item = selected();
  if (!item || item.status === "posted" || checksRunning) return;
  const checkingLab = lab;
  checksRunning = true;
  const button = byId("run-checks");
  button.disabled = true;
  button.textContent = "Checking…";
  showWorkflowMessage("Three local specialist workers are checking narrow typed inputs in parallel.");
  try {
    const ledgerIndex = state().ledger.map(({ journalId, sourceId, entity, period, fingerprint }) => ({ journalId, sourceId, entity, period, fingerprint }));
    const messages = SPECIALISTS.map(({ id }) => ({
      id,
      payload: projectForSpecialist(id, item.data),
      ledgerIndex: id === "identity" ? ledgerIndex : [],
    }));
    const results = await Promise.all(messages.map(runInWorker));
    if (lab !== checkingLab) return;
    const recorded = lab.recordChecks(item.id, item.revision, results);
    persist();
    const packets = messages.reduce((total, message) => total + byteLength(message.payload), 0);
    const identityIndex = messages.find(message => message.id === "identity").ledgerIndex;
    const ledgerBytes = byteLength(identityIndex);
    const estimate = estimatePayloadSavings(item.data);
    const fullBroadcast = estimate.fullBroadcastBytes;
    const savings = fullBroadcast ? Math.max(0, Math.round((1 - packets / fullBroadcast) * 100)) : 0;
    measuredRun = { id: item.id, revision: item.revision };
    byId("cost-summary").innerHTML = `<strong>Measured local input bytes:</strong> ${packets} B of journal fields across 3 workers vs ${fullBroadcast} B if the ${estimate.fullBytes} B full record went to each one (${savings}% fewer journal bytes). The identity check also receives a ${ledgerBytes} B typed ledger index. No tokens or API usage.`;
    const passed = recorded.results.every(result => result.ok);
    const message = passed ? "All three deterministic checks passed." : "Checks complete. Resolve the findings before sign-off.";
    if (selectedId === item.id) showWorkflowMessage(message, passed ? "success" : "error");
    announce(message, passed ? "success" : "error");
    render();
  } catch (error) {
    if (lab === checkingLab && selectedId === item.id) showWorkflowMessage(`Checks could not complete: ${error.message}`, "error");
  } finally {
    checksRunning = false;
    button.disabled = selected()?.status === "posted";
    button.innerHTML = 'Run checks <span aria-hidden="true">→</span>';
  }
}

function runInWorker(message) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./specialist-worker.mjs", import.meta.url), { type: "module" });
    worker.addEventListener("message", event => { worker.terminate(); resolve(event.data); }, { once: true });
    worker.addEventListener("error", event => { worker.terminate(); reject(new Error(event.message || "Specialist worker failed.")); }, { once: true });
    worker.postMessage(message);
  });
}

function openEdit() {
  const item = selected();
  if (!item) return;
  if (item.status === "posted") return showWorkflowMessage("Posted journals are immutable. Add a new journal for a correction.", "error");
  const form = byId("edit-form");
  for (const name of ["journalId", "sourceId", "entity", "period", "currency", "description"]) form.elements.namedItem(name).value = item.data[name];
  byId("edit-dialog").showModal();
}

function saveEdit(event) {
  event.preventDefault();
  const form = byId("edit-form");
  const data = Object.fromEntries(new FormData(form));
  try {
    lab.editJournal(selectedId, data);
    reviewers = { preparer: "", controller: "" };
    persist();
    byId("edit-dialog").close();
    byId("cost-summary").hidden = true;
    showWorkflowMessage("Revision saved. Checks and both approvals have been cleared.");
    render();
  } catch (error) { showWorkflowMessage(error.message, "error"); }
}

function addManualJournal(event) {
  event.preventDefault();
  try {
    const text = new FormData(byId("new-form")).get("journalJson");
    const journal = normalizeJournal(JSON.parse(text));
    const item = lab.addJournal(journal);
    selectedId = item.id;
    reviewers = { preparer: "", controller: "" };
    persist();
    byId("new-dialog").close();
    render();
    announce(`${journal.journalId || "Journal"} added to the review queue.`);
  } catch (error) { announce(`Journal was not added: ${error.message}`, "error"); }
}

function postSelected() {
  const wasPosted = selected()?.status === "posted";
  try {
    const receipt = lab.post(selectedId);
    persist();
    render();
    announce(wasPosted
      ? `Original receipt returned for ${receipt.journalId}. Ledger count unchanged.`
      : `${receipt.journalId} posted to the simulated ledger.`, "success");
  } catch (error) { showWorkflowMessage(error.message, "error"); }
}

function resetSandbox() {
  if (!window.confirm("Reset this browser sandbox, including its ledger and audit trail?")) return;
  localStorage.removeItem(STORAGE_KEY);
  lab = new CloseLab();
  measuredRun = null;
  selectedId = null;
  for (const fixtureName of ["clean-journal", "unbalanced-journal", "provenance-gap"]) {
    fetchFixture(fixtureName).then(journal => {
      const item = lab.addJournal(journal);
      selectedId ??= item.id;
      persist();
      render();
    }).catch(error => announce(error.message, "error"));
  }
  reviewers = { preparer: "", controller: "" };
  render();
}

function render() {
  renderQueue();
  renderMetrics();
  renderWorkflow();
  renderLedger();
  renderAudit();
}

function renderQueue() {
  const q = byId("search").value.trim().toLowerCase();
  const status = byId("filter").value;
  const journals = state().journals.filter(item => {
    const matchesStatus = status === "all" || item.status === status;
    const text = [item.data.journalId, item.data.sourceId, item.data.entity, item.data.period].join(" ").toLowerCase();
    return matchesStatus && (!q || text.includes(q));
  });
  byId("journal-rows").innerHTML = journals.map(item => `
    <tr class="journal-row" aria-selected="${item.id === selectedId}">
      <td class="journal-name">${escapeHtml(item.data.journalId || "Untitled journal")}<small>${escapeHtml(item.data.entity || "No entity")} · ${escapeHtml(item.data.sourceId || "No source")}</small></td>
      <td>${escapeHtml(item.data.period || "—")}</td>
      <td class="amount-cell">${escapeHtml(formatMoney(journalTotal(item.data), item.data.currency))}</td>
      <td><span class="status-pill ${item.status}">${escapeHtml(statusLabels[item.status] ?? item.status)}</span></td>
      <td class="row-chevron"><button class="icon-button" data-open="${escapeHtml(item.id)}" type="button" aria-label="Open ${escapeHtml(item.data.journalId || "journal")}">›</button></td>
    </tr>`).join("");
  byId("empty-queue").hidden = journals.length > 0;
  byId("queue-count").textContent = `${journals.length} ${journals.length === 1 ? "record" : "records"}`;
  byId("nav-count").textContent = String(state().journals.filter(item => item.status !== "posted").length);
}

function renderMetrics() {
  const journals = state().journals;
  const ledger = state().ledger;
  byId("metric-review").textContent = String(journals.filter(item => ["review", "draft", "needs_attention"].includes(item.status)).length);
  byId("metric-ready").textContent = String(journals.filter(item => item.status === "ready_to_post").length);
  byId("metric-posted").textContent = String(ledger.length);
  const total = ledger.reduce((sum, entry) => sum + entry.lines.reduce((lineSum, line) => lineSum + (line.debitCents ?? 0), 0), 0);
  const currency = ledger.at(-1)?.currency ?? "EUR";
  byId("metric-total").textContent = formatMoney(total, currency);
}

function renderWorkflow() {
  const item = selected();
  const section = byId("selected-workflow");
  section.hidden = !item;
  if (!item) return;
  byId("workflow-title").textContent = `${item.data.journalId || "Untitled journal"} · revision ${item.revision}`;
  byId("workflow-status").className = `status-pill ${item.status}`;
  byId("workflow-status").textContent = statusLabels[item.status] ?? item.status;
  byId("detail-id").textContent = item.data.journalId || "—";
  byId("detail-source").textContent = item.data.sourceId || "—";
  byId("detail-entity").textContent = item.data.entity || "—";
  byId("detail-period").textContent = item.data.period || "—";
  byId("detail-currency").textContent = item.data.currency || "—";
  byId("detail-description").textContent = item.data.description || "No description provided.";
  byId("line-items").innerHTML = item.data.lines.map(line => `<tr><td>${escapeHtml(line.account || "—")}</td><td>${escapeHtml(formatMoney(line.debitCents, item.data.currency))}</td><td>${escapeHtml(formatMoney(line.creditCents, item.data.currency))}</td></tr>`).join("");
  const debit = item.data.lines.reduce((sum, line) => sum + (Number.isSafeInteger(line.debitCents) ? line.debitCents : 0), 0);
  const credit = item.data.lines.reduce((sum, line) => sum + (Number.isSafeInteger(line.creditCents) ? line.creditCents : 0), 0);
  byId("debit-total").textContent = formatMoney(debit, item.data.currency);
  byId("credit-total").textContent = formatMoney(credit, item.data.currency);
  byId("edit-button").disabled = item.status === "posted";
  byId("cost-summary").hidden = measuredRun?.id !== item.id || measuredRun.revision !== item.revision;
  byId("run-checks").disabled = checksRunning || item.status === "posted";
  renderChecks(item);
  renderApproval(item);
  byId("post-entry").disabled = !["ready_to_post", "posted"].includes(item.status);
  byId("post-entry").textContent = item.status === "posted" ? "Repeat posting test" : "Post journal ↗";
  if (item.status === "posted") showWorkflowMessage("This journal is posted and locked. Repeating post returns the original ledger receipt.", "success");
}

function renderChecks(item) {
  const checksCurrent = item.checks && item.checks.revision === item.revision;
  if (!checksCurrent) {
    byId("checks-list").innerHTML = '<p class="muted-placeholder">Run checks to verify this revision.</p>';
    return;
  }
  byId("checks-list").innerHTML = item.checks.results.map(result => `
    <div class="check-row ${result.ok ? "pass" : "fail"}">
      <span class="check-icon" aria-hidden="true">${result.ok ? "✓" : "!"}</span>
      <div class="check-copy"><strong>${escapeHtml(specialistLabels[result.id] ?? result.id)}</strong><p>${escapeHtml(result.issues.map(issue => issue.message).join(" ") || result.summary)}</p></div>
      <span class="check-stat">${result.ok ? "PASS" : `${result.issues.length} finding${result.issues.length === 1 ? "" : "s"}`}</span>
    </div>`).join("");
}

function renderApproval(item) {
  const checksCurrent = item.checks && item.checks.revision === item.revision && item.checks.results.every(result => result.ok);
  const gates = ["preparer", "controller"];
  byId("approval-gates").innerHTML = gates.map(role => {
    const approval = item.approvals.find(value => value.role === role && value.revision === item.revision);
    const enabled = checksCurrent && !approval && item.status !== "posted";
    const currentName = approval?.reviewer ?? reviewers[role];
    const label = role === "preparer" ? "Preparer · independent review" : "Controller · final approval";
    return `<div class="approval-card ${approval ? "signed" : ""}">
      <label for="reviewer-${role}">${label}</label>
      <input id="reviewer-${role}" data-reviewer="${role}" autocomplete="name" placeholder="Reviewer full name" value="${escapeHtml(currentName)}" ${approval || !checksCurrent || item.status === "posted" ? "disabled" : ""}>
      <button type="button" data-approve="${role}" ${enabled ? "" : "disabled"}>${approval ? "✓ Signed" : `Sign as ${role}`}</button>
      ${approval ? `<small>${escapeHtml(approval.reviewer)} · ${escapeHtml(formatTime(approval.signedAt))} · rev ${approval.revision}</small>` : ""}
    </div>`;
  }).join("");
}

function renderLedger() {
  const ledger = state().ledger;
  byId("ledger-count").textContent = `${ledger.length} ${ledger.length === 1 ? "entry" : "entries"}`;
  byId("ledger-empty").hidden = ledger.length > 0;
  byId("ledger-list").innerHTML = ledger.slice().reverse().map(entry => `
    <div class="ledger-entry"><div><strong>${escapeHtml(entry.journalId)}</strong><small>${escapeHtml(entry.entity)} · ${escapeHtml(entry.period)} · ${escapeHtml(formatTime(entry.postedAt))}</small></div><span class="ledger-amount">${escapeHtml(formatMoney(entry.lines.reduce((sum, line) => sum + line.debitCents, 0), entry.currency))}</span></div>`).join("");
}

function renderAudit() {
  const audit = state().audit;
  byId("audit-empty").hidden = audit.length > 0;
  byId("audit-list").innerHTML = audit.slice().reverse().map(event => `
    <li class="audit-item"><div><strong>${escapeHtml(auditTitle(event))}</strong><small>#${String(event.sequence).padStart(3, "0")} · ${escapeHtml(formatTime(event.at))} · ${escapeHtml(event.caseId)}${event.details?.revision !== undefined ? ` · rev ${event.details.revision}` : ""}</small></div></li>`).join("");
}

function auditTitle(event) {
  const titles = {
    "journal.imported": "Journal entered the sandbox",
    "journal.edited": "Journal revision changed · signatures cleared",
    "checks.completed": event.details.ok ? "All deterministic checks passed" : "Check findings recorded",
    "approval.signed": `${event.details.role === "preparer" ? "Preparer" : "Controller"} sign-off · ${event.details.reviewer}`,
    "journal.posted": "Journal posted to simulated ledger",
    "posting.blocked_duplicate": "Posting blocked · duplicate or replay",
  };
  return titles[event.type] ?? event.type;
}

function journalTotal(journal) {
  return journal.lines.reduce((sum, line) => sum + (Number.isSafeInteger(line.debitCents) ? line.debitCents : 0), 0);
}

function formatMoney(cents, currency = "EUR") {
  const value = (Number.isSafeInteger(cents) ? cents : 0) / 100;
  try { return new Intl.NumberFormat("en-GB", { style: "currency", currency: /^[A-Z]{3}$/.test(currency) ? currency : "EUR" }).format(value); }
  catch { return `${value.toFixed(2)} ${currency || "EUR"}`; }
}

function formatTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return String(value ?? "");
  return new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(date);
}

function byteLength(value) { return encoder.encode(JSON.stringify(value)).length; }

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}

function showWorkflowMessage(message, kind = "") {
  const element = byId("workflow-message");
  element.textContent = message;
  element.className = `workflow-message ${kind}`;
}

function announce(message, kind = "") {
  const element = byId("toast");
  element.textContent = message;
  element.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.remove("show"), 3500);
}

function setNewJournalExample() {
  byId("new-form").elements.namedItem("journalJson").value = JSON.stringify({
    journalId: "JE-2026-11-0091",
    sourceId: "AP-MAINT-2026-11-0034",
    entity: "DE-OPS",
    period: "2026-11",
    currency: "EUR",
    description: "Synthetic maintenance accrual",
    lines: [
      { account: "Repairs expense", debitCents: 9725, creditCents: 0 },
      { account: "Accrued expenses", debitCents: 0, creditCents: 9725 },
    ],
  }, null, 2);
}
