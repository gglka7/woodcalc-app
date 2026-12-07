import { kToC } from "./psychrometrics.js";

export function emcHailwoodHorrobin(tempK, rhRatio) {
  if (!(tempK >= 273.15 && tempK <= 413.15)) {
    throw new Error("Модель Хейлвуда–Хорробина применима в диапазоне 273.15..413.15 K (0..140 °C)");
  }
  if (!(rhRatio >= 0.0 && rhRatio <= 1.0)) {
    throw new Error("rh_ratio должен быть в пределах 0.0..1.0");
  }
  if (rhRatio === 0.0) {
    return 0.0;
  }

  const t = Math.min(kToC(tempK), 120.0);
  const h = rhRatio;
  const t2 = t * t;

  const w = 349.0 + 1.29 * t + 0.0135 * t2;
  const k = 0.805 + 0.000736 * t - 0.00000273 * t2;
  const k1 = 6.27 - 0.00938 * t - 0.000303 * t2;
  const k2 = 1.91 + 0.0407 * t - 0.000293 * t2;

  const kh = k * h;
  const term1 = kh / (1.0 - kh);
  const term2 = (k1 * kh + 2.0 * k1 * k2 * kh * kh) / (1.0 + k1 * kh + k1 * k2 * kh * kh);
  const emcPercent = (1800.0 / w) * (term1 + term2);
  return emcPercent / 100.0;
}

export function rhFromEmcHailwoodHorrobin(tempK, emcRatio) {
  if (emcRatio < 0.0) {
    throw new Error("emc_ratio не может быть отрицательным");
  }
  const maxEmc = emcHailwoodHorrobin(tempK, 1.0);
  if (emcRatio > maxEmc) {
    throw new Error(`emc_ratio=${emcRatio.toFixed(4)} превышает предел гигроскопичности (${maxEmc.toFixed(4)}) при этой T`);
  }
  if (emcRatio === 0.0) {
    return 0.0;
  }

  let lo = 0.0;
  let hi = 1.0;
  for (let i = 0; i < 60; i += 1) {
    const mid = 0.5 * (lo + hi);
    if (emcHailwoodHorrobin(tempK, mid) < emcRatio) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return 0.5 * (lo + hi);
}

export function dryingGradient(woodMcRatio, emcRatio) {
  if (woodMcRatio < 0.0) {
    throw new Error("wood_mc_ratio не может быть отрицательным");
  }
  if (emcRatio <= 0.0) {
    throw new Error("emc_ratio должен быть > 0 для расчёта градиента");
  }
  return woodMcRatio / emcRatio;
}
