import { supabaseRest } from './supabase.js';
import { tashkentYmdOf, addDaysYmd } from './instructor-schedule.js';

/**
 * EXCEL BRON — adminlar o'rgangan Excel jadvalining o'zi, admin panel ichida.
 *
 * Ustunlar — instruktorlar, qatorlar — soatlar (06:00 … 21:00). Admin yoki
 * operator katakka yozadi va «Saqlash»ni bosadi:
 *   · katakda TELEFON RAQAM bo'lsa — shu mijozga haqiqiy bron yaratiladi
 *     (tasdiqlangan, bron kodi bilan). Kassa uni raqam yoki kod bo'yicha
 *     topib chek beradi. Bir instruktor ustunida ketma-ket soatlarga bir xil
 *     raqam yozilsa — bitta uzun bron (masalan 11:00–13:00).
 *   · raqam bo'lmasa («BAND», ism, izoh) — shu soat instruktorda BAND
 *     bo'ladi: Mini App, operator va kassa u vaqtga bron qila olmaydi.
 *
 * Saqlash: admin_settings — `booking_sheet:<YYYY-MM-DD>`:
 *   { cells: { '<instructor_id>|<HH>': { t: 'matn', b?: 'bron id', s?: 'boshlanish', m?: daqiqa, e?: 'xato' } } }
 * Migratsiya kerak emas.
 */

export const SHEET_PREFIX = 'booking_sheet:';
export const SHEET_FIRST_HOUR = 6;
export const SHEET_LAST_HOUR = 21;
export const SHEET_HOURS = Array.from({ length: SHEET_LAST_HOUR - SHEET_FIRST_HOUR + 1 }, (_, i) => SHEET_FIRST_HOUR + i);
export const SHEET_MAX_TEXT = 80;

/** t — matn, b/s/m — bron (id, boshlanish, daqiqa), e — xato, by/at — kim/qachon, bi — instruktor boti orqali yozgan instruktor */
export type SheetCell = { t: string; b?: string; s?: string; m?: number; e?: string; by?: string; at?: string; bi?: string };
export type Sheet = { cells: Record<string, SheetCell>; updated_at?: string | null; updated_by?: string | null };
export type SheetBlock = { start_at: string; end_at: string; sheet: true; text: string };

const q = (v: string) => encodeURIComponent(v);
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const pad = (n: number) => String(n).padStart(2, '0');

export const sheetKeyOf = (day: string) => `${SHEET_PREFIX}${day}`;
export const cellKey = (ins: string, h: number) => `${ins}|${pad(h)}`;

/**
 * Bir soatda ikkinchi yozuv (17.12): '<ins>|<HH>+'. Asosiy katakda soatning bir
 * yarmidagi bron turganda, ikkinchi yarmidagi boshqa bron shu kalitda saqlanadi
 * (masalan 10:00–11:30 bron + 11:30–12:30 bron — 11-soatda ikkalasi).
 */
export const extraKey = (ins: string, h: number) => `${cellKey(ins, h)}+`;

/** '<instructor_id>|<HH>' (yoki '…|<HH>+' — ikkinchi yozuv) → { ins, h, x }. Noto'g'ri kalit — null. */
export function parseKey(key: unknown): { ins: string; h: number; x?: true } | null {
  const m = /^([^|\s]{1,64})\|(\d{2})(\+?)$/.exec(String(key ?? ''));
  if (!m) return null;
  const h = Number(m[2]);
  return SHEET_HOURS.includes(h) ? { ins: m[1], h, ...(m[3] ? { x: true as const } : {}) } : null;
}

/** Toshkent vaqti bilan shu kun, shu soatning boshlanishi (ms). */
export const hourStartMs = (day: string, h: number) => Date.parse(`${day}T${pad(h)}:00:00+05:00`);

/** Katak matni: bitta qator, ortiqcha bo'shliqsiz, 80 belgigacha. */
export function cleanText(v: unknown): string {
  return String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, SHEET_MAX_TEXT);
}

/* ---------------- matndan ma'lumot ajratish ---------------- */

/**
 * Matndan O'zbekiston telefon raqami: «994188549», «99-313-56-26»,
 * «50 150 05 08», «+998 90 123 45 67», «947372906/C», «953905171 3/10».
 * Natija +998XXXXXXXXX. Raqam bo'lmasa — null.
 */
export function parsePhone(text: unknown): string | null {
  const s = String(text ?? '');
  const groups: { d: string; a: number; z: number }[] = [];
  for (const m of s.matchAll(/\d+/g)) groups.push({ d: m[0], a: m.index ?? 0, z: (m.index ?? 0) + m[0].length });
  /* Bir raqamning bo'laklari faqat bo'shliq, chiziqcha, nuqta yoki qavs bilan ajraladi */
  const runs: string[][] = [];
  let cur: string[] = [];
  for (let i = 0; i < groups.length; i++) {
    if (i > 0) {
      const gap = s.slice(groups[i - 1].z, groups[i].a);
      if (!/^[\s\-.()]{1,3}$/.test(gap)) { runs.push(cur); cur = []; }
    }
    cur.push(groups[i].d);
  }
  if (cur.length) runs.push(cur);
  for (const run of runs) {
    for (let i = 0; i < run.length; i++) {
      /* «998 90 123 45 67» — to'liq raqam; «998 651 363» — 99 bilan boshlanuvchi mahalliy raqam */
      let d = '', local: string | null = null;
      for (let j = i; j < run.length; j++) {
        d += run[j];
        if (d.length === 9 && !local) local = d;
        if (d.length === 12 && d.startsWith('998')) return '+' + d;
        if (d.length > 12) break;
      }
      if (local) return '+998' + local;
    }
  }
  return null;
}

const CYR: Record<string, string> = { 'А': 'A', 'В': 'B', 'С': 'C' };
/** «/C», «C toifa», «B» — toifa belgisi (kirill А/В/С ham). Yo'q bo'lsa null. */
export function parseCategory(text: unknown): 'A' | 'B' | 'C' | null {
  const s = String(text ?? '').toUpperCase();
  const m = /(?:^|[^\p{L}\p{N}])([ABCАВС])(?=$|[^\p{L}\p{N}])/u.exec(s);
  if (!m) return null;
  return (CYR[m[1]] || m[1]) as 'A' | 'B' | 'C';
}

/**
 * AVTOMAT MASHINA — avtodromda bitta. Katakda «AVTOMAT», «avtomat», «автомат»,
 * «avtomatda», «avto», «akpp» kabi yozilsa — bron avtomat mashinada bo'ladi va
 * boshqa instruktorlarning avtomat broni bilan bir vaqtga tushmaydi.
 * («avtodrom», «avtobus» — avtomat emas.)
 */
const AUTO_RE = /(?:^|[^\p{L}])(?:avtomat\p{L}*|avtamat\p{L}*|aftomat\p{L}*|aftamat\p{L}*|автомат\p{L}*|афтомат\p{L}*|автамат\p{L}*|automat\p{L}*|akpp|акпп|акп)(?=$|[^\p{L}])/iu;
/* «avtomatsiz», «avtomat emas», «не автомат» — avtomat EMAS */
const AUTO_NOT = /(?:avtomat|автомат|aftomat|automat)\p{L}*(?:siz|сиз)(?=$|[^\p{L}])|(?:avtomat|автомат|aftomat)\p{L}*\s+(?:emas|эмас)(?=$|[^\p{L}])|(?:^|[^\p{L}])(?:не|ne)\s+(?:автомат|avtomat)/iu;
export function parseAuto(text: unknown): boolean {
  const s = String(text ?? '');
  return AUTO_RE.test(s) && !AUTO_NOT.test(s);
}

/** «30 MIN», «30 мин», «30 daq» — yarim soatlik dars. */
export function parseHalf(text: unknown): boolean {
  return /(?:^|\D)30\s*(?:min|мин|daq|дак|дақ)/iu.test(String(text ?? ''));
}
/**
 * Katakda shu soatning yarmi yozilgan bo'lsa («14:30», «2.30» — 14-qatorda) —
 * bron soat yarimidan boshlanadi va 30 daqiqa davom etadi (14:30–15:00).
 * Boshqa soat («15:30» 14-qatorda) hisobga olinmaydi.
 */
export function parseSecondHalf(text: unknown, h: number): boolean {
  const s = String(text ?? '');
  /* faqat «30 MIN» bilan birga: «901234567 30 MIN 14:30» (bot shunday yozadi) */
  if (!parseHalf(s)) return false;
  const hs = [...new Set([h, h > 12 ? h - 12 : h])].join('|');
  for (const m of s.matchAll(new RegExp(`(^|[^\\d:.])0?(?:${hs})[:.]30(?!\\d)`, 'g'))) {
    const at = (m.index ?? 0) + m[1].length;
    const before = s.slice(0, at), after = s.slice(at + m[0].length - m[1].length);
    /* «14:00-14:30», «… dan 14:30 gacha» — bu tugash vaqti, boshlanish emas */
    if (/(?:[-–—]|(?:^|\s)(?:dan|дан|до|gacha))\s*$/iu.test(before)) continue;
    if (/^\s*(?:gacha|гача)(?:\s|$)/iu.test(after)) continue;
    return true;
  }
  return false;
}

const STOP = new Set(['band', 'банд', 'бант', 'min', 'мин', 'daq', 'дак', 'soat', 'соат', 'toifa', 'тоифа', 'avtomat', 'автомат',
  'mexanika', 'механика', 'mijoz', 'мижоз', 'paket', 'пакет', 'bron', 'брон']);
/** Katakdagi ism (raqam, toifa va izohsiz). Ism bo'lmasa — null. */
export function nameFrom(text: unknown): string | null {
  const words = String(text ?? '').split(/[^\p{L}'‘’`ʻ-]+/u).map((w) => w.replace(/^[-'‘’`ʻ]+|[-'‘’`ʻ]+$/g, ''))
    .filter((w) => w.length >= 2 && !STOP.has(w.toLowerCase()) && !parseAuto(w));
  if (!words.length) return null;
  return words.slice(0, 3).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

/** +998901234567 → +998 90 123 45 67 */
export function prettyPhone(p: string): string {
  const m = /^\+998(\d{2})(\d{3})(\d{2})(\d{2})$/.exec(String(p || ''));
  return m ? `+998 ${m[1]} ${m[2]} ${m[3]} ${m[4]}` : String(p || '');
}

/* ---------------- ketma-ket soatlar → bitta bron ---------------- */

export type RunInput = { h: number; key: string; phone: string; cat: 'A' | 'B' | 'C' | null; half: boolean; off?: number; auto?: boolean; text: string };
/** off — soat boshidan necha daqiqa keyin boshlanadi (0 yoki 30); auto — avtomat mashinada */
export type Run = { keys: string[]; h0: number; n: number; phone: string; cat: 'A' | 'B' | 'C' | null; minutes: number; off: number; auto: boolean; text: string };

/**
 * Bir instruktor ustunidagi raqamli kataklar → bronlar. Ketma-ket kataklarda
 * bir xil raqam (va bir xil toifa) — bitta bron, agar oraliq uzilmasa (17.12):
 *  · «… 30 MIN 17:30» — katak 17:30 dan boshlanadi (soat yarimidan);
 *  · «… 30 MIN» — katak soatning birinchi yarmi (…:00–…:30);
 *  · oddiy — butun soat.
 * Misollar: 17:30 «30 MIN 17:30» + 18 «30 MIN» → 17:30–18:30 (1 soat);
 * 17 oddiy + 18 «30 MIN» → 17:00–18:30 (1,5 soat). Oraliq uzilsa — alohida bronlar.
 */
export function buildRuns(cells: RunInput[]): Run[] {
  const st = (c: RunInput) => c.h * 60 + (c.off === 30 ? 30 : 0);
  const list = [...cells].sort((a, b) => st(a) - st(b));
  const runs: Array<Run & { end: number }> = [];
  for (const c of list) {
    const off = c.off === 30 ? 30 : 0;
    const s = c.h * 60 + off, e = c.h * 60 + (c.half && !off ? 30 : 60);
    const last = runs[runs.length - 1];
    /* avtomat va mexanika — alohida bron (yonma-yon soatlarda o'sha mijoz bo'lsa ham) */
    if (last && last.end === s && last.phone === c.phone && last.cat === c.cat && last.auto === !!c.auto) {
      last.keys.push(c.key); last.n++; last.end = e; last.minutes = e - (last.h0 * 60 + last.off);
      continue;
    }
    runs.push({ keys: [c.key], h0: c.h, n: 1, phone: c.phone, cat: c.cat, minutes: e - s, off, auto: !!c.auto, text: c.text, end: e });
  }
  return runs.map(({ end: _end, ...r }) => r);
}

/** Bron (boshlanish soati, 0/30 daqiqa, davomiyligi) qaysi kataklarni egallaydi */
export function sheetSpan(h0: number, off: number, minutes: number): { h1: number; n: number; endHalf: boolean } {
  const e = h0 * 60 + (off === 30 ? 30 : 0) + minutes;
  const h1 = Math.ceil(e / 60);
  return { h1, n: h1 - h0, endHalf: e % 60 === 30 };
}
/** Shu bronning h-soat katagi matni: birinchi katak yarimidan bo'lsa «30 MIN HH:30», oxirgisi yarimda tugasa «30 MIN» */
export function spanCellText(base: string, h: number, h0: number, off: number, minutes: number, tail = ''): string {
  const { h1, endHalf } = sheetSpan(h0, off, minutes);
  const mark = h === h0 && off === 30 ? ` 30 MIN ${h}:30` : h === h1 - 1 && endHalf ? ' 30 MIN' : '';
  return `${base}${mark}${tail}`;
}

/* ---------------- saqlash ---------------- */

export function normSheet(v: any): Sheet {
  const src = v && typeof v === 'object' ? (v.cells && typeof v.cells === 'object' ? v.cells : (v.value?.cells || {})) : {};
  const cells: Record<string, SheetCell> = {};
  for (const [k, raw] of Object.entries<any>(src)) {
    if (!parseKey(k) || !raw || typeof raw !== 'object') continue;
    const t = cleanText(raw.t);
    if (!t) continue;
    const c: SheetCell = { t };
    if (raw.b) c.b = String(raw.b).slice(0, 64);
    if (raw.s && !Number.isNaN(Date.parse(String(raw.s)))) c.s = String(raw.s);
    if (Number(raw.m) > 0) c.m = Math.round(Number(raw.m));
    if (raw.e) c.e = String(raw.e).slice(0, 300);
    if (raw.by) c.by = String(raw.by).slice(0, 60);
    if (raw.bi) c.bi = String(raw.bi).slice(0, 64);
    if (raw.at && !Number.isNaN(Date.parse(String(raw.at)))) c.at = String(raw.at);
    cells[k] = c;
  }
  return { cells, updated_at: v?.updated_at ?? null, updated_by: v?.updated_by ?? null };
}

/** Bir nechta kunning jadvallari (bo'sh kun — bo'sh jadval). */
export async function loadSheets(days: string[]): Promise<Map<string, Sheet>> {
  const out = new Map<string, Sheet>();
  const list = [...new Set(days.filter((d) => YMD.test(d)))];
  for (const d of list) out.set(d, { cells: {} });
  if (!list.length) return out;
  const rows = await supabaseRest<any[]>('admin_settings', {
    query: `?key=in.(${list.map((d) => q(sheetKeyOf(d))).join(',')})&select=key,value&limit=200`,
  });
  for (const r of rows || []) {
    const day = String(r.key || '').slice(SHEET_PREFIX.length);
    if (out.has(day)) out.set(day, normSheet(r.value));
  }
  return out;
}

export async function loadSheet(day: string): Promise<Sheet> {
  return (await loadSheets([day])).get(day) || { cells: {} };
}

export async function writeSheet(day: string, sheet: Sheet): Promise<void> {
  const key = sheetKeyOf(day);
  const value = { cells: sheet.cells, updated_at: sheet.updated_at ?? null, updated_by: sheet.updated_by ?? null };
  const now = new Date().toISOString();
  const rows = await supabaseRest<any[]>('admin_settings', {
    method: 'PATCH', headers: { Prefer: 'return=representation' },
    query: `?key=eq.${q(key)}`, body: JSON.stringify({ value, updated_at: now }),
  });
  if (!rows?.length) {
    await supabaseRest('admin_settings', {
      method: 'POST', headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ key, value, updated_at: now }),
    });
  }
}

/**
 * Bron boshqa instruktorga o'tganda (chekni boshqasi urdi) — Excel bron
 * jadvalida ham katak eski instruktor ustunidan yangisiga ko'chadi.
 * Yangi ustunda o'sha soat band bo'lsa, eski katak shunchaki olib tashlanadi
 * (bron baribir yangi instruktor ustunida «bron» bo'lib ko'rinadi).
 */
export async function moveSheetBooking(day: string, bookingId: string, toIns: string, by: string): Promise<number> {
  const sheet = await loadSheet(day);
  let moved = 0;
  const at = new Date().toISOString();
  for (const [k, c] of Object.entries(sheet.cells)) {
    if (c.b !== String(bookingId)) continue;
    const p = parseKey(k);
    if (!p || p.ins === String(toIns)) continue;
    delete sheet.cells[k];
    const nk = cellKey(String(toIns), p.h);
    if (!sheet.cells[nk]) { const { bi: _bi, ...rest } = c; sheet.cells[nk] = { ...rest, by, at }; }
    moved++;
  }
  if (moved) { sheet.updated_at = at; sheet.updated_by = by; await writeSheet(day, sheet); }
  return moved;
}

/* ---------------- band vaqtlar ---------------- */

/**
 * Bir kunlik jadvaldan instruktorlarning BAND vaqtlari:
 *   · bronsiz katak (izoh, «BAND», raqam bilan bron yaratilmagan) — butun soat;
 *   · bronli katak — soatning bron qoplamagan qismi (masalan «30 MIN»
 *     bronidan keyingi yarim soat). Bronning o'zi baribir band.
 * Bron bekor qilinsa (mijoz yoki admin) — katak vaqtni ushlab turmaydi.
 */
export function sheetDayBlocks(day: string, sheet: Sheet, only?: Set<string>): Map<string, SheetBlock[]> {
  const out = new Map<string, SheetBlock[]>();
  const push = (ins: string, a: number, z: number, text: string) => {
    if (z <= a) return;
    const list = out.get(ins) || [];
    list.push({ start_at: new Date(a).toISOString(), end_at: new Date(z).toISOString(), sheet: true, text });
    out.set(ins, list);
  };
  for (const [k, c] of Object.entries(sheet.cells || {})) {
    const p = parseKey(k);
    if (!p || !c?.t) continue;
    if (only && !only.has(p.ins)) continue;
    const s = hourStartMs(day, p.h), e = s + 3600e3;
    if (!c.b) { push(p.ins, s, e, c.t); continue; }
    const bs = c.s ? Date.parse(c.s) : NaN;
    const be = bs + (Number(c.m) || 0) * 60000;
    if (!Number.isFinite(bs) || !(be > bs)) continue;
    if (bs > s) push(p.ins, s, Math.min(bs, e), c.t);
    if (be < e) push(p.ins, Math.max(be, s), e, c.t);
  }
  for (const list of out.values()) list.sort((a, b) => a.start_at.localeCompare(b.start_at));
  return out;
}

/** [from, to) oralig'idagi Toshkent kunlari (ko'pi bilan 62 kun). */
export function daysBetween(from: Date, to: Date): string[] {
  const a = from.getTime(), z = to.getTime();
  if (!Number.isFinite(a) || !Number.isFinite(z) || z <= a) return [];
  const first = tashkentYmdOf(a), last = tashkentYmdOf(z - 1);
  const out: string[] = [];
  for (let d = first; d <= last && out.length < 62; d = addDaysYmd(d, 1)) out.push(d);
  return out;
}

/** Instruktorlarning [from, to) oralig'idagi Excel bron band vaqtlari. Xato bo'lsa — bo'sh. */
export async function sheetBlocksBetween(ids: string[] | undefined, from: Date, to: Date): Promise<Map<string, SheetBlock[]>> {
  const out = new Map<string, SheetBlock[]>();
  const days = daysBetween(from, to);
  if (!days.length) return out;
  try {
    const sheets = await loadSheets(days);
    const only = ids && ids.length ? new Set(ids.map(String)) : undefined;
    const a = from.getTime(), z = to.getTime();
    for (const [day, sh] of sheets) {
      for (const [ins, list] of sheetDayBlocks(day, sh, only)) {
        const keep = list.filter((b) => Date.parse(b.start_at) < z && Date.parse(b.end_at) > a);
        if (keep.length) out.set(ins, [...(out.get(ins) || []), ...keep]);
      }
    }
  } catch (e) {
    console.warn('booking sheet blocks load failed:', e instanceof Error ? e.message : e);
  }
  return out;
}
