import { dryingGradient, emcHailwoodHorrobin } from "./emc.js";
import { P_ATM_STD_PA, psychrometricState } from "./psychrometrics.js";

function categoryRank(sched) {
  const code = String(sched.code || "");
  const nameL = String(sched.name || "").toLowerCase();
  if (code.startsWith("ВТ-") || nameL.includes("высокотемпературн")) return 3;
  if (code.endsWith("-Ф") || nameL.includes("форсированн")) return 2;
  if (code.endsWith("-М") || nameL.includes("мягк")) return 1;
  return 0;
}

function maxStepTempK(sched) {
  const steps = sched.steps || [];
  let maxT = 0.0;
  for (let i = 0; i < steps.length; i += 1) {
    if (steps[i].dry_bulb_k > maxT) maxT = steps[i].dry_bulb_k;
  }
  return maxT;
}

function matchesThickness(sched, t) {
  const tMin = Number(sched.thickness_min_m);
  const tMax = Number(sched.thickness_max_m);
  return (
    (t > tMin && t <= tMax)
    || (tMin <= 0.0051 && t >= tMin && t <= tMax)
    || (Math.abs(tMin - tMax) < 1e-6 && Math.abs(t - tMin) < 1e-6)
  );
}

export function listActiveSchedules(schedules, speciesGroup, thicknessM, jurisdiction = null) {
  const matched = [];
  for (let i = 0; i < schedules.length; i += 1) {
    const s = schedules[i];
    if (s.species_group !== speciesGroup) continue;
    if (!matchesThickness(s, thicknessM)) continue;
    if (jurisdiction !== null && jurisdiction !== undefined && jurisdiction !== "ANY" && s.jurisdiction !== jurisdiction) {
      continue;
    }
    matched.push({ s, idx: i });
  }
  matched.sort((a, b) => {
    const va = a.s.verified ? 0 : 1;
    const vb = b.s.verified ? 0 : 1;
    if (va !== vb) return va - vb;
    const ca = categoryRank(a.s);
    const cb = categoryRank(b.s);
    if (ca !== cb) return ca - cb;
    return a.idx - b.idx;
  });
  return matched.map((x) => x.s);
}

export function selectActiveSchedule(schedules, speciesGroup, thicknessM, opts = {}) {
  const { jurisdiction = null, schedule_code = null, max_temp_k = null } = opts;
  const explicit = schedule_code ? String(schedule_code).trim() : "";

  const matched = [];
  for (let i = 0; i < schedules.length; i += 1) {
    const s = schedules[i];
    if (s.species_group !== speciesGroup) continue;
    if (!matchesThickness(s, thicknessM)) continue;
    if (jurisdiction !== null && jurisdiction !== undefined && jurisdiction !== "ANY" && s.jurisdiction !== jurisdiction) {
      continue;
    }
    if (explicit && s.code !== explicit) continue;
    matched.push({ s, idx: i, maxT: maxStepTempK(s) });
  }
  if (!matched.length) return null;

  if (explicit) {
    matched.sort((a, b) => {
      const va = a.s.verified ? 0 : 1;
      const vb = b.s.verified ? 0 : 1;
      if (va !== vb) return va - vb;
      return b.idx - a.idx;
    });
    return matched[0].s;
  }

  if (max_temp_k !== null && max_temp_k !== undefined) {
    const lim = max_temp_k + 0.05;
    matched.sort((a, b) => {
      const va = a.s.verified ? 0 : 1;
      const vb = b.s.verified ? 0 : 1;
      if (va !== vb) return va - vb;
      const fa = a.maxT <= lim ? 0 : 1;
      const fb = b.maxT <= lim ? 0 : 1;
      if (fa !== fb) return fa - fb;
      const ca = categoryRank(a.s);
      const cb = categoryRank(b.s);
      if (ca !== cb) return ca - cb;
      const da = Math.abs(a.maxT - lim);
      const db = Math.abs(b.maxT - lim);
      if (da !== db) return da - db;
      return a.idx - b.idx;
    });
    return matched[0].s;
  }

  matched.sort((a, b) => {
    const va = a.s.verified ? 0 : 1;
    const vb = b.s.verified ? 0 : 1;
    if (va !== vb) return va - vb;
    const ca = categoryRank(a.s);
    const cb = categoryRank(b.s);
    if (ca !== cb) return ca - cb;
    return a.idx - b.idx;
  });
  return matched[0].s;
}

export function findStepForMc(schedule, currentMcRatio) {
  const steps = (schedule.steps || []).slice().sort((a, b) => a.step_order - b.step_order);
  if (!steps.length) return null;
  for (let i = 0; i < steps.length; i += 1) {
    const st = steps[i];
    if (currentMcRatio <= st.mc_from_ratio + 1e-9 && currentMcRatio > st.mc_to_ratio - 1e-9) {
      return st;
    }
  }
  if (currentMcRatio > steps[0].mc_from_ratio) {
    return steps[0];
  }
  return null;
}

export function evaluateDryingStep(step, currentMcRatio, pressurePa = P_ATM_STD_PA) {
  const psychro = psychrometricState(step.dry_bulb_k, step.wet_bulb_k, pressurePa);
  const calcEmc = emcHailwoodHorrobin(psychro.dry_bulb_k, psychro.rh_ratio);
  const grad = dryingGradient(currentMcRatio, calcEmc);
  return {
    step_order: step.step_order,
    current_mc_ratio: currentMcRatio,
    psychro,
    table_emc_ratio: step.emc_ratio,
    calc_emc_ratio: calcEmc,
    emc_delta_ratio: calcEmc - step.emc_ratio,
    gradient: grad,
    is_safe: grad <= 3.0,
  };
}
