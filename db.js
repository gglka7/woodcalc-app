import { cToK } from "./core/psychrometrics.js";

export const DB_NAME = "woodcalc_local_db";
export const DB_SCHEMA_VERSION = 1;

export function makeUuid() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const tpl = "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx";
  return tpl.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : ((r & 0x3) | 0x8);
    return v.toString(16);
  });
}

export function fnv1aHex(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export const DEFAULT_SETTINGS = {
  theme: "light",
  currency: "BYN",
  fuel_type: "chips_wet",
  fuel_price: 45,
  electricity_price: 0.32,
  boiler_efficiency: 0.78,
};

export const DEFAULT_PROFILES = [
  {
    profile_uuid: "builtin-kiln-30-std",
    vendor: "Цеховая",
    model_code: "СК-30",
    name: "Пример: стандартная камера 30 м³ (пар)",
    chamber_volume_m3: 30,
    max_temp_k: cToK(90),
    air_velocity_m_s: 2.0,
    boiler_power_w: 180000,
    fan_power_w: 9000,
    has_vfd: false,
    vfd_low_mc_factor: 0.70,
    humidification: "steam",
    enclosure_u_w_m2_k: 0.75,
    calibration_k: 1.0,
    notes: "Пример профиля (k=1,00) — перед пилотом создайте профиль реальной камеры",
  },
  {
    profile_uuid: "builtin-kiln-50-vfd",
    vendor: "Евро-класс",
    model_code: "K-50 VFD",
    name: "Пример: камера 50 м³ с ПЧ (форсунки)",
    chamber_volume_m3: 50,
    max_temp_k: cToK(85),
    air_velocity_m_s: 2.5,
    boiler_power_w: 260000,
    fan_power_w: 15000,
    has_vfd: true,
    vfd_low_mc_factor: 0.70,
    humidification: "spray",
    enclosure_u_w_m2_k: 0.60,
    calibration_k: 1.0,
    notes: "Пример профиля с ПЧ (k=1,00) — перед пилотом создайте профиль реальной камеры",
  },
];

let dbPromise = null;

export function openLocalDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_SCHEMA_VERSION);
    req.onupgradeneeded = (ev) => {
      const db = ev.target.result;
      if (!db.objectStoreNames.contains("runs")) {
        db.createObjectStore("runs", { keyPath: "run_uuid" });
      }
      if (!db.objectStoreNames.contains("profiles")) {
        db.createObjectStore("profiles", { keyPath: "profile_uuid" });
      }
      if (!db.objectStoreNames.contains("custom_schedules")) {
        db.createObjectStore("custom_schedules", { keyPath: "schedule_uuid" });
      }
      if (!db.objectStoreNames.contains("settings")) {
        db.createObjectStore("settings", { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Не удалось открыть IndexedDB"));
  });
  return dbPromise;
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("Ошибка транзакции IndexedDB"));
    tx.onabort = () => reject(tx.error || new Error("Транзакция IndexedDB отменена"));
  });
}

function reqPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getAllStore(storeName) {
  const db = await openLocalDb();
  const tx = db.transaction(storeName, "readonly");
  return reqPromise(tx.objectStore(storeName).getAll());
}

export async function putItem(storeName, item) {
  const db = await openLocalDb();
  const tx = db.transaction(storeName, "readwrite");
  tx.objectStore(storeName).put(item);
  await txDone(tx);
  return item;
}

export async function deleteItem(storeName, key) {
  const db = await openLocalDb();
  const tx = db.transaction(storeName, "readwrite");
  tx.objectStore(storeName).delete(key);
  await txDone(tx);
}

export async function loadSettings() {
  const rows = await getAllStore("settings");
  const out = { ...DEFAULT_SETTINGS };
  for (let i = 0; i < rows.length; i += 1) {
    out[rows[i].key] = rows[i].value;
  }
  return out;
}

export async function saveSetting(key, value) {
  await putItem("settings", { key, value });
}

const LEGACY_PROFILE_NAMES = {
  "builtin-kiln-30-std": "Стандартная камера 30 м³ (пар)",
  "builtin-kiln-50-vfd": "Камера 50 м³ с ПЧ (форсунки)",
};

export async function ensureSeedProfiles() {
  const existing = await getAllStore("profiles");
  if (existing.length > 0) {
    for (let i = 0; i < existing.length; i += 1) {
      const cur = existing[i];
      const legacyName = LEGACY_PROFILE_NAMES[cur.profile_uuid];
      if (legacyName && cur.name === legacyName) {
        const def = DEFAULT_PROFILES.find((d) => d.profile_uuid === cur.profile_uuid);
        if (def) {
          cur.name = def.name;
          if (!cur.notes || cur.notes.indexOf("Пример") === -1) cur.notes = def.notes;
          await putItem("profiles", cur);
        }
      }
    }
    return existing;
  }
  for (let i = 0; i < DEFAULT_PROFILES.length; i += 1) {
    await putItem("profiles", DEFAULT_PROFILES[i]);
  }
  return DEFAULT_PROFILES.slice();
}

export async function exportUserDatabase(meta) {
  const [runs, profiles, custom_schedules, settings] = await Promise.all([
    getAllStore("runs"),
    getAllStore("profiles"),
    getAllStore("custom_schedules"),
    loadSettings(),
  ]);
  const data = { runs, profiles, custom_schedules, settings };
  const canonicalData = JSON.stringify(data);
  return {
    app: "WoodCalc",
    schema_version: DB_SCHEMA_VERSION,
    exported_at_utc: new Date().toISOString(),
    core_version: meta.core_version || "",
    pack_id: meta.pack_id || "",
    pack_sha256: meta.pack_sha256 || "",
    checksum_fnv1a: fnv1aHex(canonicalData),
    data,
  };
}

export async function importUserDatabaseMerge(rawText) {
  const parsed = JSON.parse(rawText);
  if (!parsed || parsed.app !== "WoodCalc" || !parsed.data) {
    throw new Error("Файл не является резервной копией WoodCalc");
  }
  if (Number(parsed.schema_version) > DB_SCHEMA_VERSION) {
    throw new Error(`Версия схемы файла (${parsed.schema_version}) новее поддерживаемой (${DB_SCHEMA_VERSION})`);
  }
  const expected = fnv1aHex(JSON.stringify(parsed.data));
  if (parsed.checksum_fnv1a && parsed.checksum_fnv1a !== expected) {
    throw new Error("Контрольная сумма файла нарушена (данные повреждены или изменены вручную)");
  }

  let mergedRuns = 0;
  let mergedProfiles = 0;
  let mergedSchedules = 0;

  const existingRuns = await getAllStore("runs");
  const runMap = new Map(existingRuns.map((r) => [r.run_uuid, r]));
  for (const r of (parsed.data.runs || [])) {
    if (!r || !r.run_uuid) continue;
    const prev = runMap.get(r.run_uuid);
    if (!prev || String(r.updated_at || "") >= String(prev.updated_at || "")) {
      await putItem("runs", r);
      mergedRuns += 1;
    }
  }
  for (const p of (parsed.data.profiles || [])) {
    if (!p || !p.profile_uuid) continue;
    await putItem("profiles", p);
    mergedProfiles += 1;
  }
  for (const sc of (parsed.data.custom_schedules || [])) {
    if (!sc || !sc.schedule_uuid) continue;
    await putItem("custom_schedules", sc);
    mergedSchedules += 1;
  }
  if (parsed.data.settings && typeof parsed.data.settings === "object") {
    for (const [k, v] of Object.entries(parsed.data.settings)) {
      await saveSetting(k, v);
    }
  }
  return { mergedRuns, mergedProfiles, mergedSchedules };
}
