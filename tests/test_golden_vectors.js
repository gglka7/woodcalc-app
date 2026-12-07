import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  cToK,
  calculateDryingEconomics,
  calculateKilnBatch,
  calculateShrinkage,
  calculateStagedBatch,
  calibrateKilnFactor,
  dryingGradient,
  emcHailwoodHorrobin,
  evaluateGradientStatus,
  evaluatePilotMetrics,
  psychrometricState,
  saturationVaporPressurePa,
  summarizeProbes,
} from "../core/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..", "..");
const vectors = JSON.parse(fs.readFileSync(path.join(rootDir, "tests", "golden_vectors.json"), "utf8"));

function assertDictClose(actual, expected, ctx) {
  for (const [k, expV] of Object.entries(expected)) {
    assert.ok(Object.prototype.hasOwnProperty.call(actual, k), `${ctx}: missing key ${k}`);
    const actV = actual[k];
    if (typeof expV === "number") {
      const tol = Math.max(1e-4, Math.abs(expV) * 1e-4);
      assert.ok(
        Math.abs(Number(actV) - expV) <= tol,
        `${ctx}.${k}: actual=${actV} != expected=${expV} (tol=${tol})`
      );
    } else {
      assert.equal(actV, expV, `${ctx}.${k}: actual=${actV} != expected=${expV}`);
    }
  }
}

// 1. Психрометрия
for (const c of vectors.psychrometrics) {
  const st = psychrometricState(cToK(c.input.td_c), cToK(c.input.tw_c), c.input.pressure_pa);
  const out = { ...st, psat_td_pa: saturationVaporPressurePa(cToK(c.input.td_c)) };
  assertDictClose(out, c.expected, `psychro:${c.input.name}`);
}

// 2. EMC + градиент
for (const c of vectors.emc) {
  const e = emcHailwoodHorrobin(cToK(c.input.t_c), c.input.rh);
  const g = dryingGradient(c.input.wood_mc, e);
  assertDictClose({ emc_ratio: e, gradient: g }, c.expected, `emc:${c.input.name}`);
}

// 3. Упрощённый баланс
assertDictClose(calculateKilnBatch(vectors.kiln_batch.input), vectors.kiln_batch.expected, "kiln_batch");

// 4. Усушка (оба режима)
assertDictClose(calculateShrinkage(vectors.shrinkage.input), vectors.shrinkage.expected, "shrinkage");
assertDictClose(
  calculateShrinkage(vectors.shrinkage_green_to_dry.input),
  vectors.shrinkage_green_to_dry.expected,
  "shrinkage_green_to_dry"
);

// 5. Экономика
assertDictClose(calculateDryingEconomics(vectors.economics.input), vectors.economics.expected, "economics");

// 6. Независимые физические проверки (USDA Wood Handbook Table 4-2 EMC)
const usdaRef = [
  { tC: 21.1, rh: 0.65, expPct: 12.0, tol: 0.25 },
  { tC: 71.1, rh: 0.50, expPct: 7.1,  tol: 0.25 },
  { tC: 93.3, rh: 0.30, expPct: 3.5,  tol: 0.30 },
];
for (const ref of usdaRef) {
  const emcPct = emcHailwoodHorrobin(cToK(ref.tC), ref.rh) * 100.0;
  assert.ok(
    Math.abs(emcPct - ref.expPct) <= ref.tol,
    `USDA Table 4-2 EMC @ ${ref.tC}C/${ref.rh * 100}%: got ${emcPct.toFixed(2)}%, expected ${ref.expPct}%`
  );
}

// 7. Проверка функций пилота (6-8 проб S1..S8, выбросы, калибровка, метрики)
const pr = summarizeProbes([34.0, 31.5, 36.2, 33.0, 32.8, 35.1, 33.4, 34.0], 38.0);
assert.equal(pr.count, 8);
assert.ok(Math.abs(pr.mean_mc_pct - 33.75) < 1e-9);
assert.ok(Math.abs(pr.spread_mc_pct - 4.7) < 1e-9);
assert.equal(pr.outliers.length, 0);
assert.equal(pr.jump_warning, false);

const prBad = summarizeProbes([3.0, 65.0], 20.0);
assert.equal(prBad.outliers.length, 2);
assert.equal(prBad.jump_warning, true);

assert.ok(Math.abs(calibrateKilnFactor(100, 125, 1.0) - 0.8) < 1e-9);
const met = evaluatePilotMetrics([
  { batch_code: "P1", planned_duration_h: 90, actual_duration_h: 100 },
  { batch_code: "P2", planned_duration_h: 105, actual_duration_h: 100 },
]);
assert.equal(met.count, 2);
assert.ok(Math.abs(met.bias_pct - (-2.5)) < 1e-9);
assert.ok(Math.abs(met.mape_pct - 7.5) < 1e-9);

// 8. Единый статус градиента
assert.equal(evaluateGradientStatus(5.2, 0.25, { species: "pine", verified_schedule: true }).cls, "ok");
assert.equal(evaluateGradientStatus(5.2, 0.25, { species: "oak", verified_schedule: true }).cls, "bad");

console.log("JS golden vectors + USDA reference + pilot math: ALL OK");
