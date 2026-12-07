export const SPECIES_LABELS = {
  pine: "Сосна",
  spruce: "Ель",
  larch: "Лиственница",
  fir: "Пихта",
  cedar: "Кедр",
  birch: "Берёза",
  aspen: "Осина",
  alder: "Ольха",
  linden: "Липа",
  oak: "Дуб",
  beech: "Бук",
  ash: "Ясень",
  maple: "Клён",
};

export const SPECIES_SHRINKAGE = {
  pine:   { k_radial_pct: 0.14, k_tangential_pct: 0.28, k_longitudinal_pct: 0.010, fsp_pct: 30.0 },
  spruce: { k_radial_pct: 0.14, k_tangential_pct: 0.27, k_longitudinal_pct: 0.010, fsp_pct: 30.0 },
  larch:  { k_radial_pct: 0.18, k_tangential_pct: 0.35, k_longitudinal_pct: 0.010, fsp_pct: 30.0 },
  fir:    { k_radial_pct: 0.13, k_tangential_pct: 0.27, k_longitudinal_pct: 0.010, fsp_pct: 30.0 },
  cedar:  { k_radial_pct: 0.12, k_tangential_pct: 0.24, k_longitudinal_pct: 0.010, fsp_pct: 30.0 },
  birch:  { k_radial_pct: 0.22, k_tangential_pct: 0.31, k_longitudinal_pct: 0.012, fsp_pct: 30.0 },
  aspen:  { k_radial_pct: 0.14, k_tangential_pct: 0.26, k_longitudinal_pct: 0.010, fsp_pct: 30.0 },
  alder:  { k_radial_pct: 0.16, k_tangential_pct: 0.27, k_longitudinal_pct: 0.010, fsp_pct: 30.0 },
  linden: { k_radial_pct: 0.18, k_tangential_pct: 0.29, k_longitudinal_pct: 0.010, fsp_pct: 30.0 },
  oak:    { k_radial_pct: 0.16, k_tangential_pct: 0.30, k_longitudinal_pct: 0.012, fsp_pct: 30.0 },
  beech:  { k_radial_pct: 0.19, k_tangential_pct: 0.39, k_longitudinal_pct: 0.012, fsp_pct: 30.0 },
  ash:    { k_radial_pct: 0.17, k_tangential_pct: 0.29, k_longitudinal_pct: 0.011, fsp_pct: 30.0 },
  maple:  { k_radial_pct: 0.17, k_tangential_pct: 0.30, k_longitudinal_pct: 0.011, fsp_pct: 30.0 },
};

export const CUT_TYPE_LABELS = {
  mixed: "Смешанный распил (средний радиально-тангенциальный)",
  tangential: "Тангенциальный (ширина по тангенсу, толщина по радиусу)",
  radial: "Радиальный (ширина по радиусу, толщина по тангенсу)",
};

export function shrinkageFractionFromGreen(mcPct, kPerPct, fspPct = 30.0) {
  if (!(mcPct >= 0.0 && mcPct <= 220.0)) {
    throw new Error(`Влажность вне диапазона 0..220%: ${mcPct}`);
  }
  const effMc = Math.min(mcPct, fspPct);
  return (kPerPct / 100.0) * (fspPct - effMc);
}

export function sizeAtMc(size, mcFromPct, mcToPct, kPerPct, fspPct = 30.0) {
  if (!(size > 0.0)) {
    throw new Error("Размер должен быть > 0");
  }
  const sFrom = shrinkageFractionFromGreen(mcFromPct, kPerPct, fspPct);
  const sTo = shrinkageFractionFromGreen(mcToPct, kPerPct, fspPct);
  return size * (1.0 - sTo) / (1.0 - sFrom);
}

function directionCoeffs(sp, cutType) {
  if (cutType === "mixed") {
    const km = 0.5 * (sp.k_radial_pct + sp.k_tangential_pct);
    return [km, km, sp.k_longitudinal_pct];
  }
  if (cutType === "tangential") {
    return [sp.k_radial_pct, sp.k_tangential_pct, sp.k_longitudinal_pct];
  }
  if (cutType === "radial") {
    return [sp.k_tangential_pct, sp.k_radial_pct, sp.k_longitudinal_pct];
  }
  throw new Error(`Неизвестный тип распила '${cutType}', допустимы: mixed, tangential, radial`);
}

export function calculateShrinkage(opts) {
  const {
    species,
    thickness_mm,
    width_mm,
    length_m = 6.0,
    mc_green_pct = 60.0,
    mc_target_pct = 12.0,
    cut_type = "mixed",
    mode = "allowance_for_target",
    volume_m3 = 30.0,
  } = opts;

  const sp = SPECIES_SHRINKAGE[species];
  if (!sp) throw new Error(`Неизвестная порода '${species}'`);
  if (!(thickness_mm > 0.0 && width_mm > 0.0 && length_m > 0.0)) {
    throw new Error("Толщина, ширина и длина должны быть > 0");
  }
  if (volume_m3 < 0.0) throw new Error("Объём партии не может быть отрицательным");
  if (mode !== "allowance_for_target" && mode !== "green_to_dry") {
    throw new Error("mode должен быть 'allowance_for_target' или 'green_to_dry'");
  }

  const [kt, kw, kl] = directionCoeffs(sp, cut_type);

  let green_t, green_w, green_l, dry_t, dry_w, dry_l, vol_green, vol_dry, vol_factor;
  if (mode === "allowance_for_target") {
    dry_t = thickness_mm;
    dry_w = width_mm;
    dry_l = length_m;
    green_t = sizeAtMc(dry_t, mc_target_pct, mc_green_pct, kt, sp.fsp_pct);
    green_w = sizeAtMc(dry_w, mc_target_pct, mc_green_pct, kw, sp.fsp_pct);
    green_l = sizeAtMc(dry_l, mc_target_pct, mc_green_pct, kl, sp.fsp_pct);
    vol_factor = (dry_t / green_t) * (dry_w / green_w) * (dry_l / green_l);
    vol_dry = volume_m3;
    vol_green = vol_factor > 0.0 ? (volume_m3 / vol_factor) : volume_m3;
  } else {
    green_t = thickness_mm;
    green_w = width_mm;
    green_l = length_m;
    dry_t = sizeAtMc(green_t, mc_green_pct, mc_target_pct, kt, sp.fsp_pct);
    dry_w = sizeAtMc(green_w, mc_green_pct, mc_target_pct, kw, sp.fsp_pct);
    dry_l = sizeAtMc(green_l, mc_green_pct, mc_target_pct, kl, sp.fsp_pct);
    vol_factor = (dry_t / green_t) * (dry_w / green_w) * (dry_l / green_l);
    vol_green = volume_m3;
    vol_dry = volume_m3 * vol_factor;
  }

  const t_20 = sizeAtMc(green_t, mc_green_pct, 20.0, kt, sp.fsp_pct);
  const w_20 = sizeAtMc(green_w, mc_green_pct, 20.0, kw, sp.fsp_pct);

  return {
    mode,
    species,
    species_label: SPECIES_LABELS[species] || species,
    cut_type,
    cut_type_label: CUT_TYPE_LABELS[cut_type],
    fsp_pct: sp.fsp_pct,
    mc_green_pct,
    mc_target_pct,
    green_thickness_mm: green_t,
    green_width_mm: green_w,
    green_length_m: green_l,
    dry_thickness_mm: dry_t,
    dry_width_mm: dry_w,
    dry_length_m: dry_l,
    delta_thickness_mm: green_t - dry_t,
    delta_width_mm: green_w - dry_w,
    delta_length_mm: (green_l - dry_l) * 1000.0,
    shrinkage_thickness_pct: (green_t - dry_t) / green_t * 100.0,
    shrinkage_width_pct: (green_w - dry_w) / green_w * 100.0,
    volumetric_shrinkage_pct: (1.0 - vol_factor) * 100.0,
    volume_green_m3: vol_green,
    volume_dry_m3: vol_dry,
    volume_loss_m3: vol_green - vol_dry,
    size_at_20pct_thickness_mm: t_20,
    size_at_20pct_width_mm: w_20,
  };
}
