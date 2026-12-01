export function fmtTime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

export function fmtBytes(n: number): string {
  const u = ["Б", "КБ", "МБ", "ГБ", "ТБ"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(n >= 10 || i === 0 ? 0 : 1)} ${u[i]}`;
}

export function fmtAgo(ms: number | null | undefined): string {
  if (!ms) return "ещё не было";
  const m = Math.round((Date.now() - ms) / 60_000);
  if (m < 1) return "только что";
  if (m < 60) return `${m} мин назад`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} ч назад`;
  return new Date(ms).toLocaleDateString("ru", { day: "numeric", month: "short" });
}

export function fmtTotal(ms: number): string {
  const min = Math.round(ms / 60000);
  if (min < 60) return `${min} мин`;
  return `${Math.floor(min / 60)} ч ${min % 60} мин`;
}

export function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
}

export function qualityLabel(t: { format: string | null; bitrate: number | null; lossless: boolean; sample_rate: number | null }) {
  if (t.lossless) return `${(t.format ?? "").toUpperCase()} ${t.sample_rate ? (t.sample_rate / 1000).toFixed(1) + " кГц" : ""}`.trim();
  return `${(t.format ?? "").toUpperCase()} ${t.bitrate ? Math.round(t.bitrate / 1000) + " кбит/с" : ""}`.trim();
}

/** Same as Core `dedup.name_key`: "Lxner" == "LXNER", "Superior.Cat.Proteus" == "SUPERIOR CAT PROTEUS". */
export function nameKey(name: string): string {
  return name.normalize("NFKC").toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N}]/gu, "") || name;
}
