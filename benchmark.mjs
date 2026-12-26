import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { estimatePayloadSavings, runChecks } from "./src/core.mjs";

const iterations = Math.max(1, Math.min(100_000, Number(process.argv[2] || 500)));
const fixtures = ["clean-journal.json", "unbalanced-journal.json", "provenance-gap.json"].map(file => ({
  name: file,
  journal: JSON.parse(readFileSync(new URL(`./fixtures/${file}`, import.meta.url), "utf8")),
}));
const timings = [];
let checks = 0;
let passed = 0;
const start = performance.now();

for (let iteration = 0; iteration < iterations; iteration++) {
  const iterationStart = performance.now();
  for (const fixture of fixtures) {
    for (const result of runChecks(fixture.journal)) {
      checks++;
      if (result.ok) passed++;
    }
  }
  timings.push(performance.now() - iterationStart);
}

const elapsedMs = performance.now() - start;
const ordered = [...timings].sort((a, b) => a - b);
const percentile = p => ordered[Math.min(ordered.length - 1, Math.ceil(ordered.length * p) - 1)];
const byteDesign = fixtures.map(({ name, journal }) => ({ fixture: name, ...estimatePayloadSavings(journal) }));
const projectedBytes = byteDesign.reduce((sum, item) => sum + item.totalSpecialistBytes, 0);
const broadcastBytes = byteDesign.reduce((sum, item) => sum + item.fullBroadcastBytes, 0);

console.log(JSON.stringify({
  benchmark: "synthetic deterministic specialist checks",
  node: process.version,
  mode: "serial in this Node process; browser path uses three parallel Web Workers",
  iterationsPerFixtureSet: iterations,
  fixtureCount: fixtures.length,
  checks,
  passed,
  elapsedMs: Number(elapsedMs.toFixed(2)),
  checksPerSecond: Math.round(checks / (elapsedMs / 1000)),
  medianIterationMs: Number(percentile(0.5).toFixed(4)),
  p95IterationMs: Number(percentile(0.95).toFixed(4)),
  measuredJournalInputBytesAcrossFixtures: projectedBytes,
  fullPacketBytesIfBroadcastToEachWorker: broadcastBytes,
  journalInputBytesAvoided: broadcastBytes - projectedBytes,
  providerCalls: 0,
}, null, 2));
