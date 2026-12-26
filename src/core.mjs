const REQUIRED_JOURNAL_FIELDS = ["journalId", "sourceId", "entity", "period"];

export const SPECIALISTS = [
  { id: "integrity", name: "Balance & cents", description: "Integer cents, populated lines, and debit/credit equality." },
  { id: "provenance", name: "Source & period", description: "Declared source, entity, and month-end period." },
  { id: "identity", name: "Duplicate & identity", description: "Journal identity and replay checks against the ledger." },
];

export function normalizeJournal(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("Journal must be an object");
  const lines = Array.isArray(input.lines) ? input.lines.map(line => ({
    account: String(line?.account ?? "").trim(),
    debitCents: line?.debitCents,
    creditCents: line?.creditCents,
  })) : [];
  return {
    journalId: String(input.journalId ?? "").trim(),
    sourceId: String(input.sourceId ?? "").trim(),
    entity: String(input.entity ?? "").trim(),
    period: String(input.period ?? "").trim(),
    currency: String(input.currency ?? "USD").trim().toUpperCase(),
    description: String(input.description ?? "").trim(),
    lines,
  };
}

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function stableDigest(value) {
  // Deterministic non-cryptographic digest for demo identity only.
  const text = canonicalJson(value);
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b + code, 0x85ebca6b) >>> 0;
  }
  return `${a.toString(16).padStart(8, "0")}${b.toString(16).padStart(8, "0")}`;
}

export function journalFingerprint(input) {
  const journal = normalizeJournal(input);
  return stableDigest({ ...journal, description: journal.description });
}

export function projectForSpecialist(id, journal) {
  const j = normalizeJournal(journal);
  if (id === "integrity") return { journalId: j.journalId, lines: j.lines };
  if (id === "provenance") return { sourceId: j.sourceId, entity: j.entity, period: j.period, currency: j.currency };
  if (id === "identity") return { journalId: j.journalId, sourceId: j.sourceId, entity: j.entity, period: j.period, identityDigest: journalFingerprint(j) };
  throw new RangeError(`Unknown specialist: ${id}`);
}

function issue(code, message) { return { code, message }; }

export function runProjectedCheck(id, payload, ledgerIndex = []) {
  const issues = [];
  if (id === "integrity") {
    if (!Array.isArray(payload.lines) || payload.lines.length < 2) issues.push(issue("line_count", "Add at least two journal lines."));
    let debits = 0, credits = 0;
    for (const [index, line] of (payload.lines ?? []).entries()) {
      if (!line.account) issues.push(issue("account_missing", `Line ${index + 1} needs an account label.`));
      for (const side of ["debitCents", "creditCents"]) {
        if (!Number.isSafeInteger(line[side]) || line[side] < 0) issues.push(issue("invalid_cents", `Line ${index + 1} ${side} must be a non-negative integer.`));
      }
      if (Number.isSafeInteger(line.debitCents) && line.debitCents >= 0) debits += line.debitCents;
      if (Number.isSafeInteger(line.creditCents) && line.creditCents >= 0) credits += line.creditCents;
      if (Number.isSafeInteger(line.debitCents) && Number.isSafeInteger(line.creditCents) && line.debitCents > 0 && line.creditCents > 0) {
        issues.push(issue("two_sided_line", `Line ${index + 1} cannot carry both a debit and credit.`));
      }
    }
    if (!Number.isSafeInteger(debits) || !Number.isSafeInteger(credits)) issues.push(issue("total_overflow", "Journal totals exceed the safe integer range."));
    else if (debits !== credits) issues.push(issue("unbalanced", `Debits ${debits}¢ and credits ${credits}¢ differ by ${Math.abs(debits - credits)}¢.`));
    if (debits === 0 && credits === 0) issues.push(issue("zero_total", "A zero-value journal cannot be reviewed."));
    return { id, ok: issues.length === 0, issues, summary: `${debits}¢ debit / ${credits}¢ credit`, inputBytes: byteLength(payload) };
  }
  if (id === "provenance") {
    for (const field of ["sourceId", "entity", "period"]) if (!payload[field]) issues.push(issue("required_field", `${field} is required.`));
    if (payload.period && !/^\d{4}-(0[1-9]|1[0-2])$/.test(payload.period)) issues.push(issue("invalid_period", "Period must use YYYY-MM format."));
    if (!payload.currency || !/^[A-Z]{3}$/.test(payload.currency)) issues.push(issue("invalid_currency", "Currency must be a three-letter code."));
    return { id, ok: issues.length === 0, issues, summary: `${payload.entity || "No entity"} · ${payload.period || "No period"}`, inputBytes: byteLength(payload) };
  }
  if (id === "identity") {
    for (const field of REQUIRED_JOURNAL_FIELDS) if (!payload[field]) issues.push(issue("required_field", `${field} is required.`));
    const sameId = ledgerIndex.find(entry => entry.journalId === payload.journalId);
    if (sameId) issues.push(issue("journal_id_used", `Journal ID ${payload.journalId} already exists in the simulated ledger.`));
    const replay = ledgerIndex.find(entry => entry.fingerprint === payload.identityDigest);
    if (replay) issues.push(issue("replay_detected", `This payload matches an existing journal (${replay.journalId}).`));
    const duplicateSource = ledgerIndex.find(entry => entry.sourceId === payload.sourceId && entry.entity === payload.entity && entry.period === payload.period);
    if (duplicateSource && !sameId && !replay) issues.push(issue("source_period_used", `Source ${payload.sourceId} for ${payload.entity} ${payload.period} is already posted as ${duplicateSource.journalId}.`));
    return { id, ok: issues.length === 0, issues, summary: `${payload.journalId || "Missing ID"} · ${(payload.identityDigest ?? "").slice(0, 8)}`, inputBytes: byteLength(payload) };
  }
  throw new RangeError(`Unknown specialist: ${id}`);
}

export function runSpecialist(id, input, { ledger = [] } = {}) {
  const payload = projectForSpecialist(id, input);
  return runProjectedCheck(id, payload, ledger.map(({ journalId, sourceId, entity, period, fingerprint }) => ({ journalId, sourceId, entity, period, fingerprint })));
}

function byteLength(value) {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

export function runChecks(journal, ledger = []) {
  return SPECIALISTS.map(({ id }) => runSpecialist(id, journal, { ledger }));
}

export function createLabState({ journals = [], ledger = [], audit = [], sequence = 0 } = {}) {
  return {
    version: 1,
    journals: journals.map(item => ({
      id: item.id,
      revision: item.revision ?? 0,
      data: normalizeJournal(item.data),
      checks: item.checks ?? null,
      approvals: item.approvals ?? [],
      status: item.status ?? "draft",
      importedAt: item.importedAt ?? null,
    })),
    ledger: ledger.map(entry => ({ ...entry })),
    audit: audit.map(event => ({ ...event })),
    sequence,
  };
}

export class CloseLab {
  constructor(state = createLabState(), now = () => new Date().toISOString()) {
    this.state = createLabState(state);
    this.now = now;
  }
  exportState() { return structuredClone(this.state); }
  addJournal(input) {
    const data = normalizeJournal(input);
    const id = `case-${++this.state.sequence}`;
    const item = { id, revision: 0, data, checks: null, approvals: [], status: "draft", importedAt: this.now() };
    this.state.journals.push(item);
    this.#event("journal.imported", id, { journalId: data.journalId, revision: 0 });
    return structuredClone(item);
  }
  editJournal(id, patch) {
    const item = this.#get(id);
    if (item.status === "posted") throw new Error("Posted journals are immutable. Add a new journal for a correction.");
    item.data = normalizeJournal({ ...item.data, ...patch });
    item.revision++;
    item.checks = null;
    item.approvals = [];
    item.status = "draft";
    this.#event("journal.edited", id, { revision: item.revision, approvalsInvalidated: true });
    return structuredClone(item);
  }
  runChecks(id) {
    const item = this.#get(id);
    if (item.status === "posted") throw new Error("Posted journals are immutable and cannot be rechecked.");
    const results = runChecks(item.data, this.state.ledger);
    return this.recordChecks(id, item.revision, results);
  }
  recordChecks(id, revision, results) {
    const item = this.#get(id);
    if (item.status === "posted") throw new Error("Posted journals are immutable and cannot be rechecked.");
    if (item.revision !== revision) throw new Error("This journal was edited while checks ran. Check the current revision.");
    if (!Array.isArray(results) || results.length !== SPECIALISTS.length || SPECIALISTS.some(({ id: specialistId }) => !results.some(result => result.id === specialistId && typeof result.ok === "boolean" && Array.isArray(result.issues)))) {
      throw new TypeError("Checks must include one result for each known specialist.");
    }
    item.checks = { revision: item.revision, results, ranAt: this.now() };
    item.approvals = [];
    item.status = results.every(result => result.ok) ? "review" : "needs_attention";
    this.#event("checks.completed", id, { revision: item.revision, ok: item.status === "review", results: results.map(r => ({ id: r.id, ok: r.ok, issueCodes: r.issues.map(i => i.code) })) });
    return structuredClone(item.checks);
  }
  approve(id, reviewer, role) {
    const item = this.#get(id);
    if (item.status === "posted") throw new Error("Posted journals are immutable and their sign-offs are locked.");
    this.#assertCurrentChecks(item);
    if (!item.checks.results.every(result => result.ok)) throw new Error("Resolve every failed check before approval.");
    if (!String(reviewer ?? "").trim()) throw new Error("Reviewer name is required.");
    if (!new Set(["preparer", "controller"]).has(role)) throw new Error("Approval role must be preparer or controller.");
    if (item.approvals.some(approval => approval.role === role && approval.revision === item.revision)) throw new Error(`The ${role} gate is already signed for this revision.`);
    if (item.approvals.some(approval => approval.reviewer.toLowerCase() === reviewer.trim().toLowerCase() && approval.revision === item.revision)) throw new Error("Each approval must have a different named reviewer.");
    item.approvals.push({ reviewer: reviewer.trim(), role, revision: item.revision, signedAt: this.now() });
    item.status = item.approvals.length === 2 ? "ready_to_post" : "review";
    this.#event("approval.signed", id, { reviewer: reviewer.trim(), role, revision: item.revision });
    return structuredClone(item);
  }
  post(id) {
    const item = this.#get(id);
    if (item.status === "posted") {
      const existingReceipt = this.state.ledger.find(entry => entry.journalId === item.data.journalId && entry.fingerprint === journalFingerprint(item.data));
      if (existingReceipt) return structuredClone(existingReceipt);
      throw new Error("Posted journal has no matching ledger receipt.");
    }
    this.#assertCurrentChecks(item);
    if (!item.checks.results.every(result => result.ok)) throw new Error("Failed checks block posting.");
    if (item.approvals.length !== 2 || !["preparer", "controller"].every(role => item.approvals.some(a => a.role === role && a.revision === item.revision))) throw new Error("Both named sign-off gates are required.");
    const fingerprint = journalFingerprint(item.data);
    const existing = this.state.ledger.find(entry => entry.journalId === item.data.journalId || entry.fingerprint === fingerprint || (entry.sourceId === item.data.sourceId && entry.entity === item.data.entity && entry.period === item.data.period));
    if (existing) {
      item.status = "needs_attention";
      this.#event("posting.blocked_duplicate", id, { journalId: item.data.journalId, existingJournalId: existing.journalId });
      throw new Error(`Duplicate or replay blocked: ${existing.journalId} is already posted.`);
    }
    const entry = { journalId: item.data.journalId, sourceId: item.data.sourceId, entity: item.data.entity, period: item.data.period, currency: item.data.currency, description: item.data.description, lines: structuredClone(item.data.lines), fingerprint, postedAt: this.now(), approvals: structuredClone(item.approvals) };
    this.state.ledger.push(entry);
    item.status = "posted";
    this.#event("journal.posted", id, { journalId: entry.journalId, fingerprint, ledgerIndex: this.state.ledger.length - 1 });
    return structuredClone(entry);
  }
  #get(id) {
    const item = this.state.journals.find(journal => journal.id === id);
    if (!item) throw new Error(`Unknown journal ${id}`);
    return item;
  }
  #assertCurrentChecks(item) {
    if (!item.checks || item.checks.revision !== item.revision) throw new Error("Run checks for the current revision before approval or posting.");
  }
  #event(type, caseId, details) {
    this.state.audit.push({ sequence: this.state.audit.length + 1, eventId: stableDigest({ sequence: this.state.audit.length + 1, type, caseId, details, at: this.now() }), type, caseId, at: this.now(), details: structuredClone(details) });
  }
}

export function estimatePayloadSavings(journal) {
  const full = new TextEncoder().encode(JSON.stringify(normalizeJournal(journal))).length;
  const specialist = SPECIALISTS.map(({ id }) => ({ id, bytes: byteLength(projectForSpecialist(id, journal)) }));
  const totalSpecialistBytes = specialist.reduce((sum, item) => sum + item.bytes, 0);
  const fullBroadcastBytes = full * SPECIALISTS.length;
  return { fullBytes: full, fullBroadcastBytes, totalSpecialistBytes, avoidedBytes: fullBroadcastBytes - totalSpecialistBytes, avoidedPercent: fullBroadcastBytes ? Math.max(0, Math.round((1 - totalSpecialistBytes / fullBroadcastBytes) * 100)) : 0, specialists: specialist };
}
