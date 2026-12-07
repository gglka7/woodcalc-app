import {
  CORE_VERSION,
  CUT_TYPE_LABELS,
  FUEL_PRESETS,
  P_ATM_STD_PA,
  SPECIES_LABELS,
  buildPlannedCurve,
  cToK,
  calculateDryingEconomics,
  calculateShrinkage,
  calculateStagedBatch,
  calibrateKilnFactor,
  dryingGradient,
  emcHailwoodHorrobin,
  evaluateDryingStep,
  evaluateGradientStatus,
  evaluatePilotMetrics,
  findStepForMc,
  kToC,
  listActiveSchedules,
  psychrometricState,
  selectActiveSchedule,
  summarizeProbes,
} from "./core/index.js";

import {
  DB_SCHEMA_VERSION,
  deleteItem,
  ensureSeedProfiles,
  exportUserDatabase,
  getAllStore,
  importUserDatabaseMerge,
  loadSettings,
  makeUuid,
  putItem,
  saveSetting,
} from "./db.js";

// Флаг скрытой карточки: выключить (false) в сборке для показа цеху / руководителю практики
const ENABLE_EASTER_EGG = true;

// Оригинальный пиксельный SVG 16x16 кота-"блеп" (нарисован с нуля по сетке)
const BLEP_CAT_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="20" height="20" style="vertical-align:-4px;margin-left:5px;shape-rendering:crispEdges" aria-hidden="true">' +
  '<rect x="2" y="1" width="2" height="3" fill="#6F675E"/>' +
  '<rect x="12" y="1" width="2" height="3" fill="#6F675E"/>' +
  '<rect x="3" y="2" width="1" height="2" fill="#D99BA0"/>' +
  '<rect x="12" y="2" width="1" height="2" fill="#D99BA0"/>' +
  '<rect x="2" y="4" width="12" height="9" fill="#8C8277"/>' +
  '<rect x="1" y="5" width="14" height="7" fill="#8C8277"/>' +
  '<rect x="3" y="4" width="2" height="2" fill="#5E564E"/>' +
  '<rect x="7" y="4" width="2" height="2" fill="#5E564E"/>' +
  '<rect x="11" y="4" width="2" height="2" fill="#5E564E"/>' +
  '<rect x="4" y="8" width="8" height="5" fill="#E9E2D8"/>' +
  '<rect x="4" y="6" width="3" height="3" fill="#FFFFFF"/>' +
  '<rect x="9" y="6" width="3" height="3" fill="#FFFFFF"/>' +
  '<rect x="5" y="7" width="2" height="2" fill="#1E232A"/>' +
  '<rect x="9" y="7" width="2" height="2" fill="#1E232A"/>' +
  '<rect x="5" y="7" width="1" height="1" fill="#FFFFFF"/>' +
  '<rect x="10" y="7" width="1" height="1" fill="#FFFFFF"/>' +
  '<rect x="7" y="9" width="2" height="1" fill="#C97B84"/>' +
  '<rect x="6" y="10" width="4" height="1" fill="#4A433C"/>' +
  '<rect x="7" y="11" width="2" height="3" fill="#E36C80"/>' +
  '<rect x="7" y="13" width="2" height="1" fill="#C75267"/>' +
  '</svg>';

const EASTER_QUOTES = [
  "Выше 30% (FSP) влагомеру не верь — верь весам и сушильному шкафу.",
  "Лишние градусы на ранних ступенях дают трещины, которые видны только на выгрузке.",
  "Таблица даёт старт, реальный цех даёт k_кам.",
  "Модель считает пар и диффузию, но отвечает всегда технолог.",
];

const VIEW_TITLES = {
  cycle: "Цикл сушки",
  journal: "Журнал партий",
  schedules: "Режимы и психрометрия",
  shrinkage: "Усушка и припуски",
  settings: "Настройки и система",
};

const state = {
  basePack: null,
  packSha256: "—",
  settings: null,
  profiles: [],
  runs: [],
  customSchedules: [],
  selectedRunUuid: null,
  lastCycleResult: null,
  lastCycleInputs: null,
  lastError: "",
  shMode: "allowance_for_target",
  csSteps: [
    { step_order: 1, mc_from_pct: 60, mc_to_pct: 30, td_c: 62, tw_c: 57, v: 2.0 },
    { step_order: 2, mc_from_pct: 30, mc_to_pct: 20, td_c: 68, tw_c: 58, v: 2.0 },
    { step_order: 3, mc_from_pct: 20, mc_to_pct: 8,  td_c: 76, tw_c: 56, v: 1.8 },
  ],
  easterClicks: 0,
  easterTimer: null,
  quoteIdx: 0,
};

const $ = (id) => document.getElementById(id);
const fmt = (n, d = 1) => Number(n).toLocaleString("ru-RU", { minimumFractionDigits: d, maximumFractionDigits: d });
const esc = (s) => String(s || "").replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));

function showToast(msg) {
  const el = $("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove("show"), 2600);
}

function setErr(id, msg) {
  const el = $(id);
  if (!el) return;
  if (msg) {
    state.lastError = msg;
    el.textContent = msg;
    el.classList.add("show");
  } else {
    el.textContent = "";
    el.classList.remove("show");
  }
}

function allSchedules() {
  const base = state.basePack ? (state.basePack.schedules || []) : [];
  return base.concat(state.customSchedules || []);
}

function applyTheme(theme) {
  const t = theme === "dark" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", t);
  const seg = $("set_theme_seg");
  if (seg) {
    seg.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b.dataset.theme === t));
  }
  const btn = $("btn_quick_theme");
  if (btn) btn.textContent = t === "dark" ? "Светлая" : "Тёмная";
}

function switchView(viewName) {
  document.querySelectorAll(".view").forEach((el) => el.classList.remove("active"));
  const target = $("view_" + viewName);
  if (target) target.classList.add("active");
  document.querySelectorAll("[data-view]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === viewName);
  });
  const titleEl = $("topbar_title");
  if (titleEl) titleEl.textContent = VIEW_TITLES[viewName] || "WoodCalc";
  const ws = document.querySelector(".workspace");
  if (ws) ws.scrollTop = 0;
}

function populateSpeciesSelects() {
  const avail = new Set(allSchedules().map((s) => s.species_group));
  const allKeys = Object.keys(SPECIES_LABELS);
  const schedKeys = allKeys.filter((k) => avail.has(k));
  const useSched = schedKeys.length ? schedKeys : allKeys;

  const fill = (id, keys) => {
    const sel = $(id);
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = keys.map((k) => `<option value="${k}">${SPECIES_LABELS[k]}</option>`).join("");
    if (keys.includes(prev)) sel.value = prev;
  };
  fill("cy_species", useSched);
  fill("sc_sp", useSched);
  fill("ps_sp", allKeys);
  fill("cs_sp", allKeys);
  fill("sh_sp", allKeys);
}

function populateFuelSelect() {
  const sel = $("cy_fuel");
  if (!sel) return;
  sel.innerHTML = Object.values(FUEL_PRESETS)
    .map((f) => `<option value="${f.code}">${f.label} (${f.unit})</option>`)
    .join("");
  if (state.settings && FUEL_PRESETS[state.settings.fuel_type]) {
    sel.value = state.settings.fuel_type;
  }
}

function populateProfilesSelect() {
  const sel = $("cy_profile");
  if (!sel) return;
  const prev = sel.value;
  sel.innerHTML =
    '<option value="">Без профиля камеры (базовый расчёт)</option>' +
    state.profiles
      .map((p) => `<option value="${esc(p.profile_uuid)}">${esc(p.name)} · ${p.chamber_volume_m3} м³ · k=${Number(p.calibration_k).toFixed(2)}</option>`)
      .join("");
  if (prev && state.profiles.some((p) => p.profile_uuid === prev)) {
    sel.value = prev;
  } else if (state.profiles.length && !prev) {
    sel.value = state.profiles[0].profile_uuid;
  }
}

function getSelectedProfile() {
  const uuid = $("cy_profile") ? $("cy_profile").value : "";
  return state.profiles.find((p) => p.profile_uuid === uuid) || null;
}

function refreshCycleScheduleOptions() {
  const sp = $("cy_species").value;
  const thM = Number($("cy_thick").value) / 1000.0;
  const sel = $("cy_sched");
  const prev = sel.value;
  const list = listActiveSchedules(allSchedules(), sp, thM, null);
  sel.innerHTML =
    `<option value="">Автовыбор (${list.length ? list[0].code : "нет"})</option>` +
    list.map((s) => {
      const tag = s.verified ? "" : " [польз.]";
      return `<option value="${esc(s.code)}">${esc(s.code)} — ${esc(s.name)}${tag}</option>`;
    }).join("");
  if (prev && list.some((s) => s.code === prev)) sel.value = prev;
}

function renderDryingSvg(plannedCurve, measurements = []) {
  if (!plannedCurve || !plannedCurve.length) return "";
  const W = 680, H = 220, pL = 44, pR = 24, pT = 18, pB = 30;
  let rawMaxT = plannedCurve[plannedCurve.length - 1].t_h || 10;
  let rawMaxW = 0;
  for (let i = 0; i < plannedCurve.length; i += 1) {
    if (plannedCurve[i].t_h > rawMaxT) rawMaxT = plannedCurve[i].t_h;
    if (plannedCurve[i].mc_pct > rawMaxW) rawMaxW = plannedCurve[i].mc_pct;
  }
  for (let i = 0; i < measurements.length; i += 1) {
    if (measurements[i].elapsed_h > rawMaxT) rawMaxT = measurements[i].elapsed_h;
    const mw = measurements[i].max_mc_pct || measurements[i].measured_mc_pct || 0;
    if (mw > rawMaxW) rawMaxW = mw;
  }
  if (rawMaxW <= 0) rawMaxW = 50;

  const stepW = rawMaxW <= 30 ? 5 : rawMaxW <= 70 ? 10 : rawMaxW <= 140 ? 20 : 25;
  const maxW = Math.max(stepW * 2, Math.ceil((rawMaxW + 2) / stepW) * stepW);

  const stepT = rawMaxT <= 24 ? 6 : rawMaxT <= 60 ? 12 : rawMaxT <= 192 ? 24 : rawMaxT <= 384 ? 48 : rawMaxT <= 720 ? 72 : 120;
  const maxT = Math.max(stepT, Math.ceil(rawMaxT / stepT) * stepT);

  const sx = (t) => pL + (t / maxT) * (W - pL - pR);
  const sy = (w) => pT + (1 - w / maxW) * (H - pT - pB);

  let grid = "";
  for (let wVal = 0; wVal <= maxW; wVal += stepW) {
    const y = sy(wVal);
    grid += `<line x1="${pL}" y1="${y.toFixed(1)}" x2="${W - pR}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="3,3"/>`;
    grid += `<text x="${pL - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="10.5" fill="var(--muted)">${wVal}%</text>`;
  }
  for (let tVal = 0; tVal <= maxT; tVal += stepT) {
    const x = sx(tVal);
    grid += `<line x1="${x.toFixed(1)}" y1="${pT}" x2="${x.toFixed(1)}" y2="${H - pB}" stroke="var(--border)" stroke-dasharray="3,3"/>`;
    grid += `<text x="${x.toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="10.5" fill="var(--muted)">${tVal} ч</text>`;
  }

  const pts = plannedCurve.map((p) => `${sx(p.t_h).toFixed(1)},${sy(p.mc_pct).toFixed(1)}`).join(" ");
  let stageDots = "";
  for (let i = 0; i < plannedCurve.length; i += 1) {
    const p = plannedCurve[i];
    stageDots += `<circle cx="${sx(p.t_h).toFixed(1)}" cy="${sy(p.mc_pct).toFixed(1)}" r="3" fill="var(--accent)"/>`;
  }

  let factSvg = "";
  if (measurements.length) {
    const sorted = measurements.slice().sort((a, b) => a.elapsed_h - b.elapsed_h);
    const fPts = sorted.map((m) => `${sx(m.elapsed_h).toFixed(1)},${sy(m.measured_mc_pct).toFixed(1)}`).join(" ");
    factSvg += `<polyline fill="none" stroke="var(--ok)" stroke-width="2.2" points="${fPts}"/>`;
    for (let i = 0; i < sorted.length; i += 1) {
      const m = sorted[i];
      const cx = sx(m.elapsed_h);
      const cy = sy(m.measured_mc_pct);
      if (m.min_mc_pct !== undefined && m.max_mc_pct !== undefined && m.max_mc_pct > m.min_mc_pct) {
        factSvg += `<line x1="${cx.toFixed(1)}" y1="${sy(m.max_mc_pct).toFixed(1)}" x2="${cx.toFixed(1)}" y2="${sy(m.min_mc_pct).toFixed(1)}" stroke="var(--ok)" stroke-width="1.5" opacity="0.65"/>`;
      }
      factSvg += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="4.2" fill="var(--ok)" stroke="var(--surface)" stroke-width="1.5"/>`;
    }
  }

  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="График сушки W(t)">
    ${grid}
    <polyline fill="none" stroke="var(--accent)" stroke-width="2.5" points="${pts}"/>
    ${stageDots}
    ${factSvg}
    <text x="${W - pR}" y="${pT + 10}" text-anchor="end" font-size="11" fill="var(--accent)">— План</text>
    ${measurements.length ? `<text x="${W - pR - 58}" y="${pT + 10}" text-anchor="end" font-size="11" fill="var(--ok)">● Факт (S1–S8)</text>` : ""}
  </svg>`;
}

// ======================================================
// SCREEN 1: ЦИКЛ СУШКИ
// ======================================================
function calcCycle() {
  setErr("cy_err", "");
  const prof = getSelectedProfile();
  $("cy_profile_k_pill").textContent = `k = ${(prof ? prof.calibration_k : 1.0).toFixed(2)}`;
  const curr = state.settings.currency || "BYN";
  $("cy_curr_lbl").textContent = curr;

  const inputs = {
    species: $("cy_species").value,
    volume_m3: Number($("cy_vol").value),
    thickness_m: Number($("cy_thick").value) / 1000.0,
    mc_start_ratio: Number($("cy_w0").value) / 100.0,
    mc_end_ratio: Number($("cy_w1").value) / 100.0,
    init_temp_k: cToK(Number($("cy_tinit").value)),
    ambient_temp_k: cToK(Number($("cy_tamb").value)),
    ambient_rh_ratio: Number($("cy_rhamb").value) / 100.0,
    schedule_code: $("cy_sched").value || null,
    include_conditioning: $("cy_cond").checked,
    kiln_profile: prof,
  };

  try {
    const res = calculateStagedBatch(allSchedules(), inputs);
    const econ = calculateDryingEconomics({
      total_heat_j: res.total_heat_j,
      volume_m3: inputs.volume_m3,
      duration_s: res.total_duration_s,
      fuel_type: $("cy_fuel").value,
      fuel_price_per_unit: Number($("cy_fuel_price").value) || 0,
      boiler_efficiency: (Number($("cy_boiler_eff").value) || 78) / 100.0,
      fan_power_w: prof ? prof.fan_power_w : 6000.0,
      electricity_price_per_kwh: Number($("cy_elec_price").value) || 0,
      water_evaporated_kg: res.water_to_evaporate_kg,
    });
    const fanKwh = prof && res.fan_energy_kwh > 0 ? res.fan_energy_kwh : econ.fan_energy_kwh;
    const fanCost = fanKwh * (Number($("cy_elec_price").value) || 0);
    const totalCost = econ.fuel_cost + fanCost;
    const costPerM3 = totalCost / inputs.volume_m3;

    state.lastCycleResult = { res, econ, fanKwh, fanCost, totalCost, costPerM3 };
    state.lastCycleInputs = inputs;

    const verBadge = res.schedule_verified
      ? '<span class="pill ok">сверено (USDA)</span>'
      : '<span class="pill warn">пользовательский · не сверен</span>';
    $("cy_res_title").innerHTML = `${esc(res.schedule_code)} · ${SPECIES_LABELS[inputs.species] || inputs.species} ${Math.round(inputs.thickness_m * 1000)} мм ${verBadge}`;
    $("cy_res_sub").textContent = `${res.schedule_name}${res.profile_label ? " · " + res.profile_label : ""}`;

    const warnItems = (res.defect_risk_reasons || []).concat(res.warnings || []);
    $("cy_risk_box").innerHTML = `
      <div class="risk-banner ${res.defect_risk_level}">
        <strong>${esc(res.defect_risk_label)}</strong>
        ${warnItems.length ? `<ul>${warnItems.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>` : ""}
      </div>`;

    $("cy_kpis").innerHTML = `
      <div class="kpi"><div class="kpi-k">Полный цикл (прогноз)</div><div class="kpi-v">≈${fmt(res.total_duration_h, 1)} ч</div><div class="kpi-s">Коридор ±15%: ${Math.round(res.total_duration_h * 0.85)}–${Math.round(res.total_duration_h * 1.15)} ч · ${fmt(res.total_duration_h / 24, 1)} сут (сушка ${fmt(res.drying_duration_h, 1)} ч)</div></div>
      <div class="kpi"><div class="kpi-k">Тепло в камеру</div><div class="kpi-v">${fmt(res.total_heat_kwh, 0)} кВт·ч</div><div class="kpi-s">Воды: ${fmt(res.water_to_evaporate_kg, 0)} кг · η≈${fmt(res.effective_efficiency * 100, 0)}%</div></div>
      <div class="kpi"><div class="kpi-k">Пик. мощность</div><div class="kpi-v">${fmt(res.peak_power_kw, 1)} кВт</div><div class="kpi-s">Средняя: ${fmt(res.average_power_kw, 1)} кВт (${esc(res.peak_stage_name)})</div></div>
      <div class="kpi"><div class="kpi-k">Себестоимость</div><div class="kpi-v">${fmt(costPerM3, 1)} ${esc(curr)}/м³</div><div class="kpi-s">Партия: ${fmt(totalCost, 0)} ${esc(curr)}</div></div>`;

    $("cy_chart").innerHTML = renderDryingSvg(buildPlannedCurve(res));

    $("cy_econ_strip").innerHTML =
      `Топливо: <b>${fmt(econ.fuel_amount, 2)} ${esc(econ.fuel_unit)}</b> (${fmt(econ.fuel_cost, 0)} ${esc(curr)}) · ` +
      `Вентиляторы: <b>${fmt(fanKwh, 0)} кВт·ч</b> (${fmt(fanCost, 0)} ${esc(curr)}) · ` +
      `Вентиляция: ${fmt(res.heat_ventilation_j / 3.6e6, 0)} кВт·ч · Ограждения: ${fmt(res.heat_enclosure_j / 3.6e6, 0)} кВт·ч`;

    $("cy_stages_tbl").innerHTML = `<table>
      <thead><tr><th>Стадия</th><th>W (%)</th><th>T сух / T мокр</th><th>EMC</th><th>v</th><th>Время</th><th>Тепло</th><th>Мощн.</th><th>Прим.</th></tr></thead>
      <tbody>${res.stages.map((s) => `
        <tr>
          <td><b>${esc(s.name)}</b></td>
          <td class="num">${fmt(s.mc_from_ratio * 100, 1)} → ${fmt(s.mc_to_ratio * 100, 1)}</td>
          <td class="num">${fmt(kToC(s.dry_bulb_k), 1)} / ${fmt(kToC(s.wet_bulb_k), 1)} °C</td>
          <td class="num">${fmt(s.emc_ratio * 100, 1)}%</td>
          <td class="num">${fmt(s.air_velocity_m_s, 1)} м/с</td>
          <td class="num"><b>${fmt(s.duration_h, 1)} ч</b></td>
          <td class="num">${fmt(s.heat_kwh, 0)} кВт·ч</td>
          <td class="num">${fmt(s.average_power_kw, 1)} кВт</td>
          <td>${esc([s.adaptation_note, (/кондицион/i.test(s.name || "") || (!/прогрев/i.test(s.name || "") && Math.abs(s.mc_from_ratio - s.mc_to_ratio) < 1e-6 && s.emc_ratio > s.mc_to_ratio + 0.005)) ? "увлажнение корки (снятие напряжений)" : ""].filter(Boolean).join("; ") || "—")}</td>
        </tr>`).join("")}
      </tbody></table>`;
  } catch (e) {
    setErr("cy_err", e.message || String(e));
  }
}

async function freezeRunToJournal() {
  if (!state.lastCycleResult || !state.lastCycleInputs) return;
  const { res } = state.lastCycleResult;
  const inp = state.lastCycleInputs;
  const manualCode = ($("cy_batch_code").value || "").trim();
  const now = new Date();

  // Защита от дублей
  if (manualCode && state.runs.some((r) => r.status === "active" && r.batch_code === manualCode)) {
    setErr("cy_err", `Активная партия «${manualCode}» уже есть в журнале.`);
    return;
  }
  const dd = String(now.getMonth() + 1).padStart(2, "0") + String(now.getDate()).padStart(2, "0");
  const batchCode = manualCode || `П-${dd}-${String(state.runs.length + 1).padStart(2, "0")}`;

  const run = {
    run_uuid: makeUuid(),
    batch_code: batchCode,
    status: "active",
    created_at: now.toISOString(),
    updated_at: now.toISOString(),
    species: inp.species,
    species_label: SPECIES_LABELS[inp.species] || inp.species,
    thickness_mm: Math.round(inp.thickness_m * 1000),
    volume_m3: inp.volume_m3,
    mc_start_pct: inp.mc_start_ratio * 100,
    mc_end_pct: inp.mc_end_ratio * 100,
    schedule_code: res.schedule_code,
    schedule_name: res.schedule_name,
    profile_uuid: inp.kiln_profile ? inp.kiln_profile.profile_uuid : null,
    profile_label: res.profile_label || "",
    k_used: inp.kiln_profile ? inp.kiln_profile.calibration_k : 1.0,
    planned_duration_h: res.total_duration_h,
    planned_heat_kwh: res.total_heat_kwh,
    planned_curve: buildPlannedCurve(res),
    frozen_snapshot: {
      frozen_at_utc: now.toISOString(),
      core_version: CORE_VERSION,
      pack_id: state.basePack ? state.basePack.pack_id : "",
      pack_version: state.basePack ? state.basePack.pack_version : 0,
      pack_sha256: state.packSha256,
      inputs: {
        species: inp.species,
        volume_m3: inp.volume_m3,
        thickness_mm: Math.round(inp.thickness_m * 1000),
        mc_start_pct: inp.mc_start_ratio * 100,
        mc_end_pct: inp.mc_end_ratio * 100,
        schedule_code: res.schedule_code,
        k_used: inp.kiln_profile ? inp.kiln_profile.calibration_k : 1.0,
      },
      planned_duration_h: res.total_duration_h,
      planned_heat_kwh: res.total_heat_kwh,
    },
    measurements: [],
    actual_duration_h: null,
    actual_mc_end_pct: null,
    finished_at: null,
  };

  await putItem("runs", run);
  state.runs = await getAllStore("runs");
  state.selectedRunUuid = run.run_uuid;
  $("cy_batch_code").value = "";
  renderJournal();
  switchView("journal");
  showToast(`Партия ${batchCode} заморожена в журнале`);
}

function exportCycleCsv() {
  if (!state.lastCycleResult) return;
  const { res } = state.lastCycleResult;
  const q = (v) => `"${String(v).replace(/"/g, '""')}"`;
  const lines = [
    ["WoodCalc", CORE_VERSION, "Pack SHA256", state.packSha256].map(q).join(";"),
    ["Режим", res.schedule_code, res.schedule_name, "Цикл (ч)", res.total_duration_h.toFixed(1), "Тепло (кВт·ч)", Math.round(res.total_heat_kwh)].map(q).join(";"),
    "",
    ["Стадия", "W нач %", "W кон %", "T сух C", "T мокр C", "EMC %", "v м/с", "Время ч", "Тепло кВтч", "Мощн кВт"].map(q).join(";"),
    ...res.stages.map((s) => [
      s.name, (s.mc_from_ratio * 100).toFixed(1), (s.mc_to_ratio * 100).toFixed(1),
      kToC(s.dry_bulb_k).toFixed(1), kToC(s.wet_bulb_k).toFixed(1), (s.emc_ratio * 100).toFixed(1),
      s.air_velocity_m_s.toFixed(1), s.duration_h.toFixed(1), s.heat_kwh.toFixed(1), s.average_power_kw.toFixed(1),
    ].map(q).join(";")),
  ];
  downloadText(`woodcalc_${res.schedule_code}.csv`, "\uFEFF" + lines.join("\r\n"), "text/csv;charset=utf-8");
}

// ======================================================
// SCREEN 2: ЖУРНАЛ ПАРТИЙ (S1..S8, правка, переоткрытие, метрики)
// ======================================================
function renderJournal() {
  const sorted = state.runs.slice().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  $("nav_runs_badge").textContent = String(sorted.filter((r) => r.status === "active").length);

  if (!sorted.length) {
    $("runs_list").innerHTML = '<div class="panel-sub">Журнал пуст. Создайте партию с экрана «Цикл сушки».</div>';
    $("run_detail_panel").innerHTML = '<div class="panel-sub">Здесь появится карточка партии: график «План vs Факт», ввод 6–8 проб S1…S8 и калибровка k_кам.</div>';
    $("pilot_metrics_box").innerHTML = "";
    return;
  }

  if (!state.selectedRunUuid || !sorted.some((r) => r.run_uuid === state.selectedRunUuid)) {
    state.selectedRunUuid = sorted[0].run_uuid;
  }

  $("runs_list").innerHTML = sorted.map((r) => {
    const act = r.run_uuid === state.selectedRunUuid ? "active" : "";
    const stPill = r.status === "completed" ? '<span class="pill ok">завершена</span>' : '<span class="pill warn">в работе</span>';
    return `<div class="run-item ${act}" data-run-uuid="${esc(r.run_uuid)}">
      <div class="run-item-top"><span>${esc(r.batch_code)}</span>${stPill}</div>
      <div class="run-item-sub">${esc(r.species_label)} ${r.thickness_mm} мм · ${r.volume_m3} м³ · ${esc(r.schedule_code)}</div>
      <div class="run-item-sub">План: ${fmt(r.planned_duration_h, 1)} ч · замеров: ${(r.measurements || []).length}</div>
    </div>`;
  }).join("");

  $("runs_list").querySelectorAll(".run-item").forEach((el) => {
    el.addEventListener("click", () => {
      state.selectedRunUuid = el.dataset.runUuid;
      renderJournal();
    });
  });

  // Сводка метрик пилота по завершённым партиям
  const completed = sorted.filter((r) => r.status === "completed" && r.actual_duration_h > 0);
  if (completed.length) {
    const met = evaluatePilotMetrics(completed);
    $("pilot_metrics_box").innerHTML = `<div class="panel" style="margin:0;background:var(--surface-2)">
      <div class="panel-title" style="margin-bottom:6px">Метрики пилота (${met.count} заверш.)</div>
      <div class="kv-row"><span>Смещение (со знаком)</span><b class="num">${fmt(met.bias_pct, 1)}%</b></div>
      <div class="kv-row"><span>MAPE (ср. |ошибка|)</span><b class="num">${fmt(met.mape_pct, 1)}%</b></div>
    </div>`;
  } else {
    $("pilot_metrics_box").innerHTML = "";
  }

  const run = sorted.find((r) => r.run_uuid === state.selectedRunUuid);
  renderRunDetail(run);
}

function renderRunDetail(run) {
  if (!run) return;
  const meas = (run.measurements || []).slice().sort((a, b) => a.elapsed_h - b.elapsed_h);
  const lastM = meas.length ? meas[meas.length - 1] : null;
  const hintElapsed = lastM ? Math.round(lastM.elapsed_h + 12) : 12;

  let calHtml = "";
  if (run.status === "completed" && run.actual_duration_h > 0) {
    const newK = calibrateKilnFactor(run.planned_duration_h, run.actual_duration_h, run.k_used || 1.0);
    const diffH = run.planned_duration_h - run.actual_duration_h;
    const errPct = (diffH / run.actual_duration_h) * 100;
    calHtml = `<div class="risk-banner low" style="margin-top:10px">
      <strong>Партия завершена:</strong> факт <b>${fmt(run.actual_duration_h, 1)} ч</b> (план ${fmt(run.planned_duration_h, 1)} ч, ошибка ${errPct >= 0 ? "+" : ""}${fmt(errPct, 1)}%).
      Рекомендуемый коэффициент камеры: <b>k_кам = ${newK.toFixed(3)}</b> (было ${(run.k_used || 1.0).toFixed(2)}).
      ${run.profile_uuid ? `<div style="margin-top:8px"><button type="button" class="btn sm" id="btn_apply_cal" data-k="${newK.toFixed(3)}">Применить k=${newK.toFixed(3)} к профилю камеры</button></div>` : ""}
    </div>`;
  }

  const mRows = meas.map((m) => {
    const flags = [];
    if (m.outliers && m.outliers.length) flags.push("выброс");
    if (m.jump_warning) flags.push("скачок >8 п.п.");
    const spreadTxt = m.spread_mc_pct !== undefined ? `${fmt(m.min_mc_pct, 1)}–${fmt(m.max_mc_pct, 1)}% (Δ${fmt(m.spread_mc_pct, 1)})` : "—";
    return `<tr>
      <td class="num">${fmt(m.elapsed_h, 1)} ч</td>
      <td class="num"><b>${fmt(m.measured_mc_pct, 1)}%</b></td>
      <td class="num">${spreadTxt}</td>
      <td>${esc(m.note || "—")} ${flags.length ? `<span class="pill warn">${flags.join(", ")}</span>` : ""}</td>
      <td>
        <button type="button" class="btn sm sec" data-edit-m="${esc(m.measurement_uuid)}">Изм.</button>
        <button type="button" class="btn sm danger" data-del-m="${esc(m.measurement_uuid)}">×</button>
      </td>
    </tr>`;
  }).join("");

  $("run_detail_panel").innerHTML = `
    <div class="panel-head">
      <div>
        <h2 class="panel-title">${esc(run.batch_code)} · ${esc(run.species_label)} ${run.thickness_mm} мм (${run.volume_m3} м³)</h2>
        <div class="panel-sub">Режим ${esc(run.schedule_code)} · k=${(run.k_used || 1).toFixed(2)} · снимок ядра ${esc(run.frozen_snapshot ? run.frozen_snapshot.core_version : "")}</div>
      </div>
      <div class="btn-row">
        <button type="button" class="btn sm sec" id="btn_export_snap">Снимок JSON</button>
        ${run.status === "completed" ? '<button type="button" class="btn sm sec" id="btn_reopen_run">Вернуть в работу</button>' : ""}
        <button type="button" class="btn sm danger" id="btn_del_run">Удалить</button>
      </div>
    </div>

    <div class="chart-box">${renderDryingSvg(run.planned_curve || [], meas)}</div>
    ${calHtml}

    ${run.status === "active" ? `
      <div class="panel" style="background:var(--surface-2);margin-top:10px">
        <div class="panel-title" style="margin-bottom:8px">Новый замер (пробы S1…S8)</div>
        <div class="probes-grid">
          ${[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `
            <div class="field">
              <label for="pr_s${n}">S${n} (%)</label>
              <input id="pr_s${n}" type="number" step="0.1" placeholder="${n <= 2 ? "обяз./проба" : "опц."}">
            </div>`).join("")}
        </div>
        <div class="form-grid cols-3">
          <div class="field">
            <label for="rm_elapsed">Прошло от старта (ч)</label>
            <input id="rm_elapsed" type="number" step="0.5" value="" placeholder="напр. ${hintElapsed}">
          </div>
          <div class="field">
            <label for="rm_note">Ступень / Tсух / заметка</label>
            <input id="rm_note" type="text" placeholder="Ст.2 · 68/58 °C">
          </div>
          <div class="field" style="justify-content:flex-end">
            <button type="button" class="btn" id="btn_add_meas">Записать замер</button>
          </div>
        </div>
        <div id="rm_err" class="err-box"></div>
      </div>

      <div class="panel" style="background:var(--surface-2);margin-top:10px">
        <div class="panel-title" style="margin-bottom:8px">Завершить партию (только по факту выгрузки)</div>
        <div class="form-grid cols-3">
          <div class="field">
            <label for="rc_h">Факт. время цикла (ч)</label>
            <input id="rc_h" type="number" step="0.5" value="" placeholder="факт (план ${Math.round(run.planned_duration_h)} ч)">
          </div>
          <div class="field">
            <label for="rc_mc">Факт. средняя W кон (%)</label>
            <input id="rc_mc" type="number" step="0.1" value="" placeholder="факт (цель ${fmt(run.mc_end_pct, 1)}%)">
          </div>
          <div class="field" style="justify-content:flex-end">
            <button type="button" class="btn sec" id="btn_complete_run">Завершить партию</button>
          </div>
        </div>
        <div id="rc_err" class="err-box"></div>
      </div>
    ` : ""}

    <div class="table-wrap" style="margin-top:10px">
      ${mRows ? `<table><thead><tr><th>Прошло</th><th>W средн.</th><th>Разброс S1–S8</th><th>Заметка</th><th></th></tr></thead><tbody>${mRows}</tbody></table>`
        : '<div class="panel-sub">Замеров пока нет. Введите от 1 до 8 проб S1…S8 выше.</div>'}
    </div>
  `;

  $("btn_export_snap").onclick = () => {
    downloadText(`woodcalc_snapshot_${run.batch_code}.json`, JSON.stringify(run.frozen_snapshot || run, null, 2), "application/json");
  };
  $("btn_del_run").onclick = async () => {
    if (!window.confirm(`Удалить партию ${run.batch_code}?`)) return;
    await deleteItem("runs", run.run_uuid);
    state.runs = await getAllStore("runs");
    state.selectedRunUuid = null;
    renderJournal();
    showToast("Партия удалена");
  };
  if ($("btn_reopen_run")) {
    $("btn_reopen_run").onclick = async () => {
      if (!window.confirm("Вернуть завершённую партию в работу (сбросить факт для исправления)?")) return;
      run.status = "active";
      run.actual_duration_h = null;
      run.actual_mc_end_pct = null;
      run.finished_at = null;
      run.updated_at = new Date().toISOString();
      await putItem("runs", run);
      state.runs = await getAllStore("runs");
      renderJournal();
      showToast("Партия возвращена в работу");
    };
  }
  if ($("btn_apply_cal")) {
    $("btn_apply_cal").onclick = async (ev) => {
      const kVal = Number(ev.currentTarget.dataset.k);
      const prof = state.profiles.find((p) => p.profile_uuid === run.profile_uuid);
      if (!prof) return;
      prof.calibration_k = kVal;
      await putItem("profiles", prof);
      state.profiles = await getAllStore("profiles");
      populateProfilesSelect();
      renderProfilesSettings();
      calcCycle();
      showToast(`Профиль обновлён: k_кам = ${kVal.toFixed(3)}`);
    };
  }
  if ($("btn_add_meas")) {
    $("btn_add_meas").onclick = async () => {
      setErr("rm_err", "");
      const vals = [];
      for (let i = 1; i <= 8; i += 1) {
        const raw = ($("pr_s" + i).value || "").trim();
        if (raw !== "") vals.push(Number(raw));
      }
      const elRaw = ($("rm_elapsed").value || "").trim();
      if (!vals.length) {
        setErr("rm_err", "Введите влажность хотя бы одной пробы (S1…S8).");
        return;
      }
      if (elRaw === "" || Number(elRaw) < 0) {
        setErr("rm_err", "Введите прошедшее время от старта (ч) — поле специально не предзаполнено.");
        return;
      }
      try {
        const prevMean = lastM ? lastM.measured_mc_pct : run.mc_start_pct;
        const summary = summarizeProbes(vals, prevMean);
        run.measurements.push({
          measurement_uuid: makeUuid(),
          measured_at: new Date().toISOString(),
          elapsed_h: Number(elRaw),
          probes: vals,
          measured_mc_pct: summary.mean_mc_pct,
          min_mc_pct: summary.min_mc_pct,
          max_mc_pct: summary.max_mc_pct,
          spread_mc_pct: summary.spread_mc_pct,
          outliers: summary.outliers,
          jump_warning: summary.jump_warning,
          note: ($("rm_note").value || "").trim(),
        });
        run.updated_at = new Date().toISOString();
        await putItem("runs", run);
        state.runs = await getAllStore("runs");
        renderJournal();
        showToast(`Замер записан: W=${fmt(summary.mean_mc_pct, 1)}% (Δ${fmt(summary.spread_mc_pct, 1)}%)`);
      } catch (e) {
        setErr("rm_err", e.message);
      }
    };
  }
  if ($("btn_complete_run")) {
    $("btn_complete_run").onclick = async () => {
      setErr("rc_err", "");
      const hRaw = ($("rc_h").value || "").trim();
      const mcRaw = ($("rc_mc").value || "").trim();
      if (!hRaw || Number(hRaw) <= 0) {
        setErr("rc_err", "Введите фактическую длительность цикла (ч).");
        return;
      }
      const actH = Number(hRaw);
      if (!window.confirm(`Зафиксировать факт ${actH} ч (план ${fmt(run.planned_duration_h, 1)} ч) и завершить партию?`)) return;
      run.status = "completed";
      run.actual_duration_h = actH;
      run.actual_mc_end_pct = mcRaw ? Number(mcRaw) : null;
      run.finished_at = new Date().toISOString();
      run.updated_at = new Date().toISOString();
      await putItem("runs", run);
      state.runs = await getAllStore("runs");
      renderJournal();
      showToast("Партия завершена");
    };
  }

  $("run_detail_panel").querySelectorAll("[data-del-m]").forEach((btn) => {
    btn.onclick = async () => {
      if (!window.confirm("Удалить этот замер?")) return;
      const uid = btn.dataset.delM;
      run.measurements = run.measurements.filter((m) => m.measurement_uuid !== uid);
      run.updated_at = new Date().toISOString();
      await putItem("runs", run);
      state.runs = await getAllStore("runs");
      renderJournal();
      showToast("Замер удалён");
    };
  });
  $("run_detail_panel").querySelectorAll("[data-edit-m]").forEach((btn) => {
    btn.onclick = async () => {
      const uid = btn.dataset.editM;
      const m = run.measurements.find((x) => x.measurement_uuid === uid);
      if (!m) return;
      const probesStr = window.prompt("Пробы через запятую (%):", (m.probes || [m.measured_mc_pct]).join(", "));
      if (probesStr === null) return;
      const hStr = window.prompt("Прошло часов (ч):", String(m.elapsed_h));
      if (hStr === null) return;
      const noteStr = window.prompt("Заметка:", m.note || "");
      if (noteStr === null) return;
      const vals = probesStr.split(/[,\s;]+/).filter(Boolean).map(Number);
      if (!vals.length || vals.some((v) => !Number.isFinite(v))) return;
      const summary = summarizeProbes(vals, null);
      m.probes = vals;
      m.elapsed_h = Number(hStr);
      m.measured_mc_pct = summary.mean_mc_pct;
      m.min_mc_pct = summary.min_mc_pct;
      m.max_mc_pct = summary.max_mc_pct;
      m.spread_mc_pct = summary.spread_mc_pct;
      m.outliers = summary.outliers;
      m.note = noteStr.trim();
      run.updated_at = new Date().toISOString();
      await putItem("runs", run);
      state.runs = await getAllStore("runs");
      renderJournal();
      showToast("Замер исправлен");
    };
  });
}

// ======================================================
// SCREEN 3: ПСИХРОМЕТРИЯ, СПРАВОЧНИК И КОНСТРУКТОР РЕЖИМОВ
// ======================================================
function calcPsychroUi() {
  setErr("ps_err", "");
  try {
    const td = Number($("ps_td").value);
    const tw = Number($("ps_tw").value);
    const mc = Number($("ps_mc").value);
    const sp = $("ps_sp").value;
    const ps = psychrometricState(cToK(td), cToK(tw), P_ATM_STD_PA);
    const emc = emcHailwoodHorrobin(ps.dry_bulb_k, ps.rh_ratio);
    const grad = dryingGradient(mc / 100.0, emc);
    const gs = evaluateGradientStatus(grad, mc / 100.0, { species: sp, verified_schedule: false });
    $("ps_out").innerHTML = `
      <div class="kv-row"><span>Относительная влажность (RH)</span><b class="num">${fmt(ps.rh_ratio * 100, 1)} %</b></div>
      <div class="kv-row"><span>Равновесная влажность (EMC)</span><b class="num">${fmt(emc * 100, 2)} %</b></div>
      <div class="kv-row"><span>Точка росы</span><b class="num">${fmt(kToC(ps.dew_point_k), 1)} °C</b></div>
      <div class="kv-row"><span>Влагосодержание</span><b class="num">${fmt(ps.humidity_ratio_kg_kg * 1000, 1)} г/кг</b></div>
      <div class="kv-row"><span>Энтальпия</span><b class="num">${fmt(ps.enthalpy_j_kg / 1000, 1)} кДж/кг</b></div>
      <div class="kv-row"><span>Градиент сушки (W / EMC)</span><span><b class="num">${fmt(grad, 2)}</b> <span class="pill ${gs.cls}">${esc(gs.text)}</span></span></div>`;
  } catch (e) {
    setErr("ps_err", e.message);
  }
}

function calcScheduleBrowser() {
  setErr("sc_err", "");
  const sp = $("sc_sp").value;
  const thM = Number($("sc_th").value) / 1000.0;
  const mcRatio = Number($("sc_mc").value) / 100.0;
  const sel = $("sc_code");
  const prev = sel.value;
  const list = listActiveSchedules(allSchedules(), sp, thM, null);
  sel.innerHTML = list.map((s) => `<option value="${esc(s.code)}">${esc(s.code)} — ${esc(s.name)}${s.verified ? "" : " [польз.]"}</option>`).join("");
  if (prev && list.some((s) => s.code === prev)) sel.value = prev;

  const sched = selectActiveSchedule(allSchedules(), sp, thM, { schedule_code: sel.value || null });
  if (!sched) {
    setErr("sc_err", "Нет подходящего режима для этой породы и толщины.");
    $("sc_out").innerHTML = "";
    return;
  }
  const activeStep = findStepForMc(sched, mcRatio);
  let activeHtml = '<div class="kv-row"><span>Активная ступень</span><b class="pill ok">Влажность ниже конечной ступени</b></div>';
  if (activeStep) {
    const ev = evaluateDryingStep(activeStep, mcRatio);
    const gs = evaluateGradientStatus(ev.gradient, mcRatio, { species: sp, verified_schedule: Boolean(sched.verified) });
    activeHtml = `<div class="kv-row">
      <span>Активная ступень №${ev.step_order}</span>
      <span><b class="num">${fmt(kToC(ev.psychro.dry_bulb_k), 1)}/${fmt(kToC(ev.psychro.wet_bulb_k), 1)} °C · EMC ${fmt(ev.calc_emc_ratio * 100, 1)}% · G=${fmt(ev.gradient, 2)}</b> <span class="pill ${gs.cls}">${esc(gs.text)}</span></span>
    </div>`;
  }
  const badge = sched.verified ? '<span class="pill ok">сверено (USDA)</span>' : '<span class="pill warn">пользовательский · не сверен</span>';
  $("sc_out").innerHTML = `
    <div style="margin-bottom:8px"><b>${esc(sched.code)}</b> ${badge}</div>
    ${activeHtml}
    <div class="table-wrap" style="margin-top:8px"><table>
      <thead><tr><th>№</th><th>W (%)</th><th>T сух</th><th>T мокр</th><th>EMC</th><th>v</th></tr></thead>
      <tbody>${sched.steps.map((st) => `
        <tr class="${activeStep && st.step_order === activeStep.step_order ? "active-row" : ""}">
          <td>${st.step_order}</td>
          <td class="num">${fmt(st.mc_from_ratio * 100, 0)} → ${fmt(st.mc_to_ratio * 100, 0)}%</td>
          <td class="num">${fmt(kToC(st.dry_bulb_k), 1)} °C</td>
          <td class="num">${fmt(kToC(st.wet_bulb_k), 1)} °C</td>
          <td class="num">${fmt(st.emc_ratio * 100, 1)}%</td>
          <td class="num">${fmt(st.air_velocity_m_s, 1)} м/с</td>
        </tr>`).join("")}
      </tbody></table></div>`;
}

function renderCustomEditor() {
  const sp = $("cs_sp").value || "pine";
  $("cs_steps_body").innerHTML = state.csSteps.map((st, idx) => {
    let emcBadge = "—";
    try {
      const ps = psychrometricState(cToK(st.td_c), cToK(st.tw_c));
      const emc = emcHailwoodHorrobin(ps.dry_bulb_k, ps.rh_ratio);
      const g = dryingGradient(st.mc_from_pct / 100.0, emc);
      const gs = evaluateGradientStatus(g, st.mc_from_pct / 100.0, { species: sp, verified_schedule: false });
      emcBadge = `${fmt(emc * 100, 1)}% · <span class="pill ${gs.cls}">G=${fmt(g, 1)}</span>`;
    } catch (_) {
      emcBadge = '<span class="pill bad">ошибка T</span>';
    }
    return `<tr>
      <td>${idx + 1}</td>
      <td><input type="number" value="${st.mc_from_pct}" data-cs-i="${idx}" data-cs-f="mc_from_pct" style="width:70px"></td>
      <td><input type="number" value="${st.mc_to_pct}" data-cs-i="${idx}" data-cs-f="mc_to_pct" style="width:70px"></td>
      <td><input type="number" value="${st.td_c}" data-cs-i="${idx}" data-cs-f="td_c" style="width:70px"></td>
      <td><input type="number" value="${st.tw_c}" data-cs-i="${idx}" data-cs-f="tw_c" style="width:70px"></td>
      <td><input type="number" step="0.1" value="${st.v}" data-cs-i="${idx}" data-cs-f="v" style="width:64px"></td>
      <td class="num">${emcBadge}</td>
      <td><button type="button" class="btn sm danger" data-cs-del="${idx}">×</button></td>
    </tr>`;
  }).join("");

  $("cs_steps_body").querySelectorAll("input").forEach((inp) => {
    inp.onchange = () => {
      const i = Number(inp.dataset.csI);
      state.csSteps[i][inp.dataset.csF] = Number(inp.value);
      renderCustomEditor();
    };
  });
  $("cs_steps_body").querySelectorAll("[data-cs-del]").forEach((b) => {
    b.onclick = () => {
      if (state.csSteps.length <= 1) return;
      state.csSteps.splice(Number(b.dataset.csDel), 1);
      renderCustomEditor();
    };
  });

  $("cs_saved_list").innerHTML = state.customSchedules.length
    ? `<div class="panel-sub" style="margin-bottom:6px">Сохранённые пользовательские режимы:</div>` +
      state.customSchedules.map((sc) => `
        <div class="kv-row">
          <span><b>${esc(sc.code)}</b> — ${esc(sc.name)} (${SPECIES_LABELS[sc.species_group] || sc.species_group}, до ${Math.round(sc.thickness_max_m * 1000)} мм) <span class="pill warn">не сверен</span></span>
          <button type="button" class="btn sm danger" data-del-csched="${esc(sc.schedule_uuid)}">Удалить</button>
        </div>`).join("")
    : "";
  $("cs_saved_list").querySelectorAll("[data-del-csched]").forEach((b) => {
    b.onclick = async () => {
      await deleteItem("custom_schedules", b.dataset.delCsched);
      state.customSchedules = await getAllStore("custom_schedules");
      populateSpeciesSelects();
      refreshCycleScheduleOptions();
      calcScheduleBrowser();
      renderCustomEditor();
      showToast("Пользовательский режим удалён");
    };
  });
}

// ======================================================
// SCREEN 4: УСУШКА И СХЕМА СЕЧЕНИЯ
// ======================================================
function calcShrinkageUi() {
  setErr("sh_err", "");
  const isAllow = state.shMode === "allowance_for_target";
  $("sh_vol_lbl").textContent = isAllow ? "Объём сухой (вход, м³)" : "Объём сырой (вход, м³)";
  try {
    const d = calculateShrinkage({
      mode: state.shMode,
      species: $("sh_sp").value,
      cut_type: $("sh_cut").value,
      thickness_mm: Number($("sh_thick").value),
      width_mm: Number($("sh_width").value),
      length_m: Number($("sh_len").value),
      mc_green_pct: Number($("sh_w0").value),
      mc_target_pct: Number($("sh_w1").value),
      volume_m3: Number($("sh_vol").value),
    });
    const sign = isAllow ? "+" : "−";
    $("sh_kpis").innerHTML = `
      <div class="kpi"><div class="kpi-k">${isAllow ? "Пильный сырой размер" : "Сухой размер"}</div><div class="kpi-v">${fmt(isAllow ? d.green_thickness_mm : d.dry_thickness_mm, 2)} × ${fmt(isAllow ? d.green_width_mm : d.dry_width_mm, 2)}</div><div class="kpi-s">мм (толщ. × шир.)</div></div>
      <div class="kpi"><div class="kpi-k">${isAllow ? "Припуск на усушку" : "Усушка"}</div><div class="kpi-v">${sign}${fmt(d.delta_thickness_mm, 2)} / ${sign}${fmt(d.delta_width_mm, 2)}</div><div class="kpi-s">мм (толщ. / шир.)</div></div>
      <div class="kpi"><div class="kpi-k">Объёмная усушка</div><div class="kpi-v">${fmt(d.volumetric_shrinkage_pct, 2)}%</div><div class="kpi-s">Потеря: ${fmt(d.volume_loss_m3, 2)} м³</div></div>
      <div class="kpi"><div class="kpi-k">${isAllow ? "Сырой (расч.) → сухой (вход)" : "Сырой (вход) → сухой (расч.)"}</div><div class="kpi-v">${fmt(d.volume_green_m3, 2)} → ${fmt(d.volume_dry_m3, 2)}</div><div class="kpi-s">м³</div></div>`;

    // Наглядная SVG-схема сечения до и после сушки
    const maxW = 240, maxH = 100;
    const scale = Math.min(maxW / d.green_width_mm, maxH / d.green_thickness_mm);
    const gw = d.green_width_mm * scale, gh = d.green_thickness_mm * scale;
    const dw = d.dry_width_mm * scale, dh = d.dry_thickness_mm * scale;
    const x0 = 180 - gw / 2, y0 = 72 - gh / 2;
    $("sh_diagram").innerHTML = `<svg viewBox="0 0 360 144" role="img" aria-label="Схема сечения до и после сушки">
      <rect x="${x0.toFixed(1)}" y="${y0.toFixed(1)}" width="${gw.toFixed(1)}" height="${gh.toFixed(1)}" fill="var(--accent-soft)" stroke="var(--accent)" stroke-width="1.8" stroke-dasharray="5,3" rx="2"/>
      <rect x="${(x0 + (gw - dw) / 2).toFixed(1)}" y="${(y0 + (gh - dh) / 2).toFixed(1)}" width="${dw.toFixed(1)}" height="${dh.toFixed(1)}" fill="var(--surface)" stroke="var(--text)" stroke-width="2" rx="2"/>
      <text x="180" y="${(y0 - 6).toFixed(1)}" text-anchor="middle" font-size="11" fill="var(--accent)">Сырой: ${fmt(d.green_thickness_mm, 2)} × ${fmt(d.green_width_mm, 2)} мм</text>
      <text x="180" y="${(y0 + gh + 15).toFixed(1)}" text-anchor="middle" font-size="11" fill="var(--text)">Сухой (${fmt(d.mc_target_pct, 0)}%): ${fmt(d.dry_thickness_mm, 2)} × ${fmt(d.dry_width_mm, 2)} мм</text>
    </svg>`;

    $("sh_details").innerHTML = `
      <div class="kv-row"><span>Порода и распил</span><b>${esc(d.species_label)} · ${esc(CUT_TYPE_LABELS[d.cut_type])}</b></div>
      <div class="kv-row"><span>Номинальный размер при W=20%</span><b class="num">${fmt(d.size_at_20pct_thickness_mm, 2)} × ${fmt(d.size_at_20pct_width_mm, 2)} мм</b></div>
      <div class="kv-row"><span>Усушка по длине</span><b class="num">${fmt(d.delta_length_mm, 1)} мм</b></div>`;
  } catch (e) {
    setErr("sh_err", e.message);
  }
}

// ======================================================
// SCREEN 5: НАСТРОЙКИ, ПРОФИЛИ, ДИАГНОСТИКА, ПАСХАЛКА
// ======================================================
function renderProfilesSettings() {
  $("profiles_list").innerHTML = state.profiles.map((p) => `
    <div class="kv-row">
      <div>
        <b>${esc(p.name)}</b> <span class="pill">k=${Number(p.calibration_k).toFixed(2)}</span>
        <div class="panel-sub">${p.chamber_volume_m3} м³ · Tmax ${Math.round(kToC(p.max_temp_k))} °C · v=${p.air_velocity_m_s} м/с · котёл ${p.boiler_power_w ? Math.round(p.boiler_power_w / 1000) + " кВт" : "без огр."} · ${p.has_vfd ? "ПЧ" : "без ПЧ"}</div>
      </div>
      <div class="btn-row">
        <button type="button" class="btn sm sec" data-edit-prof="${esc(p.profile_uuid)}">Изм. k</button>
        ${state.profiles.length > 1 ? `<button type="button" class="btn sm danger" data-del-prof="${esc(p.profile_uuid)}">×</button>` : ""}
      </div>
    </div>`).join("");

  $("profiles_list").querySelectorAll("[data-edit-prof]").forEach((b) => {
    b.onclick = async () => {
      const p = state.profiles.find((x) => x.profile_uuid === b.dataset.editProf);
      if (!p) return;
      const val = window.prompt(`Поправочный коэффициент скорости k_кам для «${p.name}» (0.40..2.50):`, String(p.calibration_k));
      if (val === null) return;
      const num = Number(val);
      if (!(num >= 0.4 && num <= 2.5)) {
        showToast("Допустимый диапазон k_кам: 0.40..2.50");
        return;
      }
      p.calibration_k = num;
      await putItem("profiles", p);
      state.profiles = await getAllStore("profiles");
      populateProfilesSelect();
      renderProfilesSettings();
      calcCycle();
      showToast("Коэффициент k_кам сохранён");
    };
  });
  $("profiles_list").querySelectorAll("[data-del-prof]").forEach((b) => {
    b.onclick = async () => {
      if (!window.confirm("Удалить профиль камеры?")) return;
      await deleteItem("profiles", b.dataset.delProf);
      state.profiles = await getAllStore("profiles");
      populateProfilesSelect();
      renderProfilesSettings();
      calcCycle();
    };
  });
}

function downloadText(filename, text, mime) {
  const blob = new Blob([text], { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function showEasterCard() {
  if (!ENABLE_EASTER_EGG) return;
  const q = EASTER_QUOTES[state.quoteIdx % EASTER_QUOTES.length];
  $("easter_quote").innerHTML = `${esc(q)}${BLEP_CAT_SVG}`;
  $("easter_meta").textContent = `WoodCalc ${CORE_VERSION} · local physics core`;
  $("easter_modal").classList.add("open");
}

function bindEasterTrigger(el) {
  if (!el || !ENABLE_EASTER_EGG) return;
  el.addEventListener("click", () => {
    state.easterClicks += 1;
    clearTimeout(state.easterTimer);
    state.easterTimer = setTimeout(() => { state.easterClicks = 0; }, 4000);
    if (state.easterClicks >= 7) {
      state.easterClicks = 0;
      state.quoteIdx = Math.floor(Math.random() * EASTER_QUOTES.length);
      showEasterCard();
    }
  });
}

async function registerSw() {
  if (!("serviceWorker" in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.register("./sw.js");
    const showUpdate = (worker) => {
      $("update_banner").classList.add("show");
      $("btn_apply_update").onclick = () => {
        worker.postMessage({ type: "SKIP_WAITING" });
      };
    };
    if (reg.waiting) showUpdate(reg.waiting);
    reg.addEventListener("updatefound", () => {
      const nw = reg.installing;
      if (!nw) return;
      nw.addEventListener("statechange", () => {
        if (nw.state === "installed" && navigator.serviceWorker.controller) {
          showUpdate(nw);
        }
      });
    });
    navigator.serviceWorker.addEventListener("controllerchange", () => window.location.reload());
  } catch (_) {}
}

async function init() {
  if (!window.indexedDB || !window.Promise || !window.fetch) {
    $("app_shell").style.display = "none";
    $("unsupported_box").style.display = "block";
    return;
  }

  if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persist().catch(() => {});
  }

  // Загружаем read-only пакет USDA и его метаданные подписи
  const [packRes, sigRes] = await Promise.all([
    fetch("./packs/woodcalc_usda_base_v1.json"),
    fetch("./packs/woodcalc_usda_base_v1.sig.json"),
  ]);
  state.basePack = await packRes.json();
  const sigMeta = await sigRes.json();
  state.packSha256 = sigMeta.sha256 || "—";

  state.settings = await loadSettings();
  state.profiles = await ensureSeedProfiles();
  state.runs = await getAllStore("runs");
  state.customSchedules = await getAllStore("custom_schedules");

  applyTheme(state.settings.theme);
  $("set_currency").value = state.settings.currency || "BYN";
  $("cy_fuel_price").value = state.settings.fuel_price;
  $("cy_elec_price").value = state.settings.electricity_price;
  $("cy_boiler_eff").value = Math.round((state.settings.boiler_efficiency || 0.78) * 100);

  const shortHash = String(state.packSha256).slice(0, 12);
  $("sb_ver_trigger").textContent = `WoodCalc v${CORE_VERSION}`;
  $("settings_ver_pill").textContent = `v${CORE_VERSION}`;
  $("sb_pack_hash").textContent = `Пакет: ${state.basePack.pack_id} v${state.basePack.pack_version} (${shortHash})`;
  $("sb_pack_info").textContent = `${state.basePack.pack_id} · ${(state.basePack.schedules || []).length} реж.`;
  $("set_pack_meta").textContent =
    `Ядро: v${CORE_VERSION} · Схема БД: v${DB_SCHEMA_VERSION} · Пакет: ${state.basePack.pack_id} v${state.basePack.pack_version} ` +
    `(${(state.basePack.schedules || []).length} режимов, valid_from ${state.basePack.valid_from}, SHA-256: ${shortHash}…)`;

  populateSpeciesSelects();
  populateFuelSelect();
  populateProfilesSelect();
  refreshCycleScheduleOptions();

  // Навигация
  document.querySelectorAll("[data-view]").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  // Степперы (- / +)
  document.querySelectorAll(".stepper button").forEach((btn) => {
    btn.addEventListener("click", () => {
      const inp = $(btn.dataset.target);
      if (!inp) return;
      const step = Number(btn.dataset.step);
      const min = inp.min !== "" ? Number(inp.min) : -Infinity;
      const max = inp.max !== "" ? Number(inp.max) : Infinity;
      const next = Math.max(min, Math.min(max, (Number(inp.value) || 0) + step));
      inp.value = String(next);
      inp.dispatchEvent(new Event("change"));
    });
  });

  // События экрана 1 (Цикл)
  ["cy_species", "cy_thick"].forEach((id) => {
    $(id).addEventListener("change", () => { refreshCycleScheduleOptions(); calcCycle(); });
  });
  ["cy_profile", "cy_vol", "cy_tinit", "cy_w0", "cy_w1", "cy_tamb", "cy_rhamb", "cy_sched", "cy_cond"].forEach((id) => {
    $(id).addEventListener("change", calcCycle);
  });
  ["cy_fuel", "cy_fuel_price", "cy_elec_price", "cy_boiler_eff"].forEach((id) => {
    $(id).addEventListener("change", async () => {
      state.settings.fuel_type = $("cy_fuel").value;
      state.settings.fuel_price = Number($("cy_fuel_price").value) || 0;
      state.settings.electricity_price = Number($("cy_elec_price").value) || 0;
      state.settings.boiler_efficiency = (Number($("cy_boiler_eff").value) || 78) / 100.0;
      await Promise.all([
        saveSetting("fuel_type", state.settings.fuel_type),
        saveSetting("fuel_price", state.settings.fuel_price),
        saveSetting("electricity_price", state.settings.electricity_price),
        saveSetting("boiler_efficiency", state.settings.boiler_efficiency),
      ]);
      calcCycle();
    });
  });
  $("btn_freeze_run").onclick = freezeRunToJournal;
  $("btn_export_csv").onclick = exportCycleCsv;
  $("btn_new_from_cycle").onclick = () => switchView("cycle");
  $("btn_to_shrinkage").onclick = () => {
    state.shMode = "green_to_dry";
    $("sh_mode_seg").querySelectorAll("button").forEach((b) => b.classList.toggle("active", b.dataset.mode === state.shMode));
    $("sh_sp").value = $("cy_species").value;
    $("sh_thick").value = $("cy_thick").value;
    $("sh_w0").value = $("cy_w0").value;
    $("sh_w1").value = $("cy_w1").value;
    $("sh_vol").value = $("cy_vol").value;
    calcShrinkageUi();
    switchView("shrinkage");
  };

  // События экрана 3 (Психрометрия + Режимы + Конструктор)
  ["ps_td", "ps_tw", "ps_mc", "ps_sp"].forEach((id) => $(id).addEventListener("change", calcPsychroUi));
  ["sc_sp", "sc_th", "sc_mc", "sc_code"].forEach((id) => $(id).addEventListener("change", calcScheduleBrowser));
  $("cs_sp").addEventListener("change", renderCustomEditor);
  $("btn_clone_sched").onclick = () => {
    const sched = selectActiveSchedule(allSchedules(), $("sc_sp").value, Number($("sc_th").value) / 1000.0, { schedule_code: $("sc_code").value || null });
    if (!sched) return;
    $("cs_code").value = `${sched.code}-MY`;
    $("cs_name").value = `${sched.name} (цеховой)`;
    $("cs_sp").value = sched.species_group;
    $("cs_tmax").value = String(Math.round(sched.thickness_max_m * 1000));
    state.csSteps = sched.steps.map((st, i) => ({
      step_order: i + 1,
      mc_from_pct: Math.round(st.mc_from_ratio * 100),
      mc_to_pct: Math.round(st.mc_to_ratio * 100),
      td_c: Number(kToC(st.dry_bulb_k).toFixed(1)),
      tw_c: Number(kToC(st.wet_bulb_k).toFixed(1)),
      v: Number(st.air_velocity_m_s.toFixed(1)),
    }));
    renderCustomEditor();
    showToast("Режим скопирован в конструктор");
  };
  $("btn_cs_add_step").onclick = () => {
    const last = state.csSteps[state.csSteps.length - 1] || { mc_to_pct: 20, td_c: 70, tw_c: 55, v: 2.0 };
    state.csSteps.push({
      step_order: state.csSteps.length + 1,
      mc_from_pct: last.mc_to_pct,
      mc_to_pct: Math.max(6, last.mc_to_pct - 6),
      td_c: last.td_c + 4,
      tw_c: last.tw_c,
      v: last.v,
    });
    renderCustomEditor();
  };
  $("btn_cs_save").onclick = async () => {
    setErr("cs_err", "");
    const code = ($("cs_code").value || "").trim();
    const name = ($("cs_name").value || "").trim();
    if (!code || !name) {
      setErr("cs_err", "Укажите код и название пользовательского режима.");
      return;
    }
    try {
      const steps = state.csSteps.map((st, idx) => {
        const tdK = cToK(Number(st.td_c));
        const twK = cToK(Number(st.tw_c));
        const ps = psychrometricState(tdK, twK);
        const emc = emcHailwoodHorrobin(ps.dry_bulb_k, ps.rh_ratio);
        return {
          step_order: idx + 1,
          mc_from_ratio: Number(st.mc_from_pct) / 100.0,
          mc_to_ratio: Number(st.mc_to_pct) / 100.0,
          dry_bulb_k: tdK,
          wet_bulb_k: twK,
          emc_ratio: emc,
          air_velocity_m_s: Number(st.v) || 2.0,
        };
      });
      const sched = {
        schedule_uuid: makeUuid(),
        code,
        name,
        jurisdiction: "CUSTOM",
        species_group: $("cs_sp").value,
        thickness_min_m: 0.010,
        thickness_max_m: Number($("cs_tmax").value) / 1000.0,
        doc_code: "USER",
        doc_edition: "custom",
        verified: false,
        steps,
      };
      await putItem("custom_schedules", sched);
      state.customSchedules = await getAllStore("custom_schedules");
      populateSpeciesSelects();
      refreshCycleScheduleOptions();
      calcScheduleBrowser();
      renderCustomEditor();
      showToast(`Пользовательский режим ${code} сохранён`);
    } catch (e) {
      setErr("cs_err", e.message);
    }
  };

  // События экрана 4 (Усушка)
  $("sh_mode_seg").querySelectorAll("button").forEach((b) => {
    b.onclick = () => {
      state.shMode = b.dataset.mode;
      $("sh_mode_seg").querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b));
      calcShrinkageUi();
    };
  });
  ["sh_sp", "sh_cut", "sh_thick", "sh_width", "sh_len", "sh_vol", "sh_w0", "sh_w1"].forEach((id) => {
    $(id).addEventListener("change", calcShrinkageUi);
  });

  // События экрана 5 (Настройки)
  const setTheme = async (t) => {
    state.settings.theme = t;
    applyTheme(t);
    await saveSetting("theme", t);
  };
  $("set_theme_seg").querySelectorAll("button").forEach((b) => {
    b.onclick = () => setTheme(b.dataset.theme);
  });
  $("btn_quick_theme").onclick = () => setTheme(state.settings.theme === "dark" ? "light" : "dark");
  $("set_currency").addEventListener("change", async () => {
    const val = ($("set_currency").value || "").trim() || "BYN";
    state.settings.currency = val;
    $("set_currency").value = val;
    await saveSetting("currency", val);
    calcCycle();
    showToast(`Валюта: ${val}`);
  });
  $("btn_add_profile").onclick = async () => {
    const name = window.prompt("Название камеры (например: Камера №2 40 м³):");
    if (!name || !name.trim()) return;
    const vol = Number(window.prompt("Объём загрузки (м³):", "40")) || 40;
    const tmax = Number(window.prompt("Макс. температура Tmax (°C):", "85")) || 85;
    const vel = Number(window.prompt("Скорость воздуха v (м/с):", "2.0")) || 2.0;
    const prof = {
      profile_uuid: makeUuid(),
      vendor: "Цех",
      model_code: `K-${Math.round(vol)}`,
      name: name.trim(),
      chamber_volume_m3: vol,
      max_temp_k: cToK(tmax),
      air_velocity_m_s: vel,
      boiler_power_w: null,
      fan_power_w: 11000,
      has_vfd: false,
      vfd_low_mc_factor: 0.70,
      humidification: "spray",
      enclosure_u_w_m2_k: 0.75,
      calibration_k: 1.0,
      notes: "",
    };
    await putItem("profiles", prof);
    state.profiles = await getAllStore("profiles");
    populateProfilesSelect();
    renderProfilesSettings();
    calcCycle();
    showToast("Профиль камеры добавлен");
  };
  $("btn_export_db").onclick = async () => {
    const dump = await exportUserDatabase({
      core_version: CORE_VERSION,
      pack_id: state.basePack.pack_id,
      pack_sha256: state.packSha256,
    });
    const d = new Date().toISOString().slice(0, 10);
    downloadText(`woodcalc_backup_${d}.json`, JSON.stringify(dump, null, 2), "application/json");
    showToast("Резервная копия сохранена");
  };
  $("inp_import_db").onchange = async (ev) => {
    const f = ev.target.files && ev.target.files[0];
    if (!f) return;
    try {
      const txt = await f.text();
      const res = await importUserDatabaseMerge(txt);
      state.settings = await loadSettings();
      state.profiles = await ensureSeedProfiles();
      state.runs = await getAllStore("runs");
      state.customSchedules = await getAllStore("custom_schedules");
      applyTheme(state.settings.theme);
      $("set_currency").value = state.settings.currency;
      populateSpeciesSelects();
      populateProfilesSelect();
      refreshCycleScheduleOptions();
      renderProfilesSettings();
      renderJournal();
      calcCycle();
      showToast(`Импорт (слияние): партий ${res.mergedRuns}, камер ${res.mergedProfiles}, режимов ${res.mergedSchedules}`);
    } catch (e) {
      showToast("Ошибка импорта: " + e.message);
    } finally {
      ev.target.value = "";
    }
  };
  $("btn_copy_diag").onclick = async () => {
    const diag = {
      app: "WoodCalc",
      core_version: CORE_VERSION,
      db_schema_version: DB_SCHEMA_VERSION,
      pack_id: state.basePack.pack_id,
      pack_version: state.basePack.pack_version,
      pack_sha256: state.packSha256,
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      online: navigator.onLine,
      runs_count: state.runs.length,
      profiles_count: state.profiles.length,
      custom_schedules_count: state.customSchedules.length,
      last_error: state.lastError || null,
      ua: navigator.userAgent,
    };
    const text = JSON.stringify(diag, null, 2);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      showToast("Диагностика скопирована в буфер");
    } else {
      window.prompt("Скопируйте диагностику:", text);
    }
  };

  // Скрытая карточка (7 кликов по версии)
  bindEasterTrigger($("sb_ver_trigger"));
  bindEasterTrigger($("settings_ver_pill"));
  $("btn_close_easter").onclick = () => $("easter_modal").classList.remove("open");
  $("easter_modal").onclick = (ev) => { if (ev.target === $("easter_modal")) $("easter_modal").classList.remove("open"); };
  $("btn_next_quote").onclick = () => {
    state.quoteIdx = (state.quoteIdx + 1) % EASTER_QUOTES.length;
    showEasterCard();
  };

  // Индикатор сети
  const updOnline = () => {
    const p = $("offline_pill");
    if (!p) return;
    const fullTxt = navigator.onLine ? "Работает локально · сеть: есть" : "Работает локально · сеть: нет";
    const shortTxt = navigator.onLine ? "Лок. · онлайн" : "Лок. · офлайн";
    p.innerHTML = `<span class="pill-full">${fullTxt}</span><span class="pill-short">${shortTxt}</span>`;
    p.title = fullTxt;
    p.className = navigator.onLine ? "pill ok" : "pill warn";
  };
  window.addEventListener("online", updOnline);
  window.addEventListener("offline", updOnline);
  updOnline();

  // Первичный рендер всех экранов
  calcCycle();
  renderJournal();
  calcPsychroUi();
  calcScheduleBrowser();
  renderCustomEditor();
  calcShrinkageUi();
  renderProfilesSettings();
  registerSw();
}

init().catch((err) => {
  state.lastError = err && err.message ? err.message : String(err);
  setErr("cy_err", "Ошибка запуска: " + state.lastError);
});
