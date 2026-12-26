/**
 * AVTOMAKTAB darslari — jonli tablo uchun tashqi API (26.12).
 *
 *   GET INSTRUKTOR_API_URL            — hozir davom etayotgan darslar
 *   GET INSTRUKTOR_API_URL?date=KUN   — shu kunning hammasi
 *   sarlavha: X-Api-Key: INSTRUKTOR_API_KEY
 *
 * Kalit FAQAT serverda: brauzerga faqat quyidagi oq ro'yxatdagi maydonlar boradi.
 * Bu funksiya hech qachon xato tashlamaydi — API ishlamasa ham tablo ishlayveradi.
 */
const TIMEOUT_MS = 4000;
const CACHE_MS = 10_000;

export type SchoolLesson = {
  id: string; school: string | null; instructor: string | null; car_plate: string | null;
  student: string | null; group: string | null; check_number: string | null;
  minutes: number; started_at: string | null; ends_at: string | null; left_sec: number; active: boolean;
};
export type SchoolBoard = { on: boolean; ok: boolean; lessons: SchoolLesson[]; done: SchoolLesson[] };

const text = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v).slice(0, 80));
const isoOf = (v: unknown) => { const t = Date.parse(String(v ?? '')); return Number.isFinite(t) ? new Date(t).toISOString() : null; };

function clean(x: any, nowMs: number): SchoolLesson {
  const started = isoOf(x?.started_at);
  const minutes = Number(x?.minutes) > 0 ? Number(x.minutes) : 60;
  const ends = isoOf(x?.ends_at)
    || (Number.isFinite(Number(x?.left_sec)) && x?.left_sec !== null ? new Date(nowMs + Number(x.left_sec) * 1000).toISOString() : null)
    || (started ? new Date(Date.parse(started) + minutes * 60000).toISOString() : null);
  return {
    id: String(x?.id ?? ''), school: text(x?.school), instructor: text(x?.instructor), car_plate: text(x?.car_plate),
    student: text(x?.student), group: text(x?.group), check_number: text(x?.check_number),
    minutes, started_at: started, ends_at: ends,
    left_sec: ends ? Math.round((Date.parse(ends) - nowMs) / 1000) : 0,
    active: x?.active !== false,
  };
}

async function get(url: string, key: string): Promise<any[]> {
  const r = await fetch(url, {
    headers: { 'X-Api-Key': key, Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const d: any = await r.json();
  if (!r.ok || d?.ok !== true || !Array.isArray(d.lessons)) throw new Error(`HTTP ${r.status}`);
  return d.lessons;
}

let cache: { at: number; key: string; value: Promise<SchoolBoard> } | null = null;

async function load(base: string, key: string, day: string, nowMs: number): Promise<SchoolBoard> {
  try {
    const dayUrl = new URL(base); dayUrl.searchParams.set('date', day);
    const [cur, all] = await Promise.all([
      get(base, key),
      get(dayUrl.toString(), key).catch(() => [] as any[]),   // kunlik ro'yxat — ixtiyoriy
    ]);
    const lessons = cur.map((x) => clean(x, nowMs)).filter((l) => l.active).sort((a, b) => a.left_sec - b.left_sec);
    const live = new Set(lessons.map((l) => l.id));
    const done = all.map((x) => clean(x, nowMs)).filter((l) => !l.active && !live.has(l.id))
      .sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)));
    return { on: true, ok: true, lessons, done };
  } catch (e: any) {
    console.error('Avtomaktab API javob bermadi:', e?.message || e);
    return { on: true, ok: false, lessons: [], done: [] };
  }
}

export function schoolLessons(day: string, nowMs = Date.now()): Promise<SchoolBoard> {
  const base = String(process.env.INSTRUKTOR_API_URL || '').trim();
  const key = String(process.env.INSTRUKTOR_API_KEY || '').trim();
  if (!base || !key) return Promise.resolve({ on: false, ok: false, lessons: [], done: [] });
  const id = `${base}|${day}`;
  if (!cache || cache.key !== id || nowMs - cache.at >= CACHE_MS || nowMs < cache.at) {
    cache = { at: nowMs, key: id, value: load(base, key, day, nowMs) };
  }
  return cache.value;
}
export const resetSchoolCache = () => { cache = null; };
