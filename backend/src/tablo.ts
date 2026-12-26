import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { supabaseRest } from './supabase.js';
import { selectIn } from './rest-chunks.js';
import { controlData, checkControlToken } from './control-view.js';
import { tashkentYmdOf } from './instructor-schedule.js';
import { lessonMinutes } from './lesson-math.js';
import { schoolLessons } from './school-lessons.js';

/**
 * JONLI TABLO — /tablo?k=<kalit> (rahbar so'rovi, 21.12)
 *
 * Bitta katta ekran: instruktor chekni urgan zahoti vaqti boshlanadi va
 *   · DARSDA — instruktor ismi, katta taymer (necha daqiqa qoldi), o'quvchi,
 *     chek raqami, chek qachon chiqqan, qachon urilgan, qachon tugaydi;
 *   · BRONI BOSHLANGAN, CHEK URILMAGAN — vaqti kelgan, lekin chek yo'q;
 *   · URILMAGAN CHEKLAR — bugun kassadan chiqqan, hali hech kim urmagan;
 *   · INSTRUKTORLAR — kim darsda, kim bo'sh, bugun nechta chek urgan (0 — urmagan).
 *
 * Faqat ko'rish. Telefon raqamlari va summalar chiqmaydi — televizorda turishi mumkin.
 * Kirish: tablo havolasi YOKI nazorat paneli havolasi (u kengroq huquqli)
 * YOKI admin/operator sessiyasi (admin panelga kirgan kompyuterda havolasiz).
 *
 *   GET  /api/tablo?k=               — ma'lumot
 *   GET  /api/admin/tablo-link       — administrator va kassa: havola (yo'q bo'lsa yaratiladi)
 *   POST /api/admin/tablo-link {reset: true} — faqat administrator: yangi havola, eskisi yopiladi
 *
 * AVTOMAKTAB darslari (26.12) tashqi API'dan alohida bo'lim bo'lib chiqadi
 * (school-lessons.ts); API ishlamasa qolgan tablo o'zgarmaydi.
 *
 * Token: admin_settings → `tablo_link` = { token, at, by }.
 */

export const TABLO_KEY = 'tablo_link';
const q = (v: string) => encodeURIComponent(v);
const BASE = () => String(process.env.PUBLIC_BASE_URL || 'https://avtodrom.vercel.app').replace(/\/+$/, '');
const iso = (ms: number) => new Date(ms).toISOString();
/** Ochiq chek (kun va instruktorsiz) uzoq kelajakka «qo'yilgan» bo'ladi */
const PARKED_YEAR = 2090;

/* ------------------------------------------------------------------ */
/* Havola                                                               */
/* ------------------------------------------------------------------ */
async function readToken(): Promise<{ token: string; at: string | null; by: string | null } | null> {
  const rows = await supabaseRest<any[]>('admin_settings', { query: `?key=eq.${TABLO_KEY}&select=value&limit=1` });
  const v = rows?.[0]?.value;
  const x = v?.token ? v : v?.value?.token ? v.value : null;
  return x && typeof x.token === 'string' && x.token.length >= 20 ? { token: x.token, at: x.at || null, by: x.by || null } : null;
}
async function writeToken(by: string | null) {
  const value = { token: crypto.randomBytes(18).toString('base64url'), at: new Date().toISOString(), by };
  const rows = await supabaseRest<any[]>('admin_settings', {
    method: 'PATCH', headers: { Prefer: 'return=representation' }, query: `?key=eq.${TABLO_KEY}`,
    body: JSON.stringify({ value, updated_at: value.at }),
  });
  if (!rows?.length) await supabaseRest('admin_settings', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ key: TABLO_KEY, value, updated_at: value.at }) });
  return value;
}
export const tabloUrl = (token: string) => `${BASE()}/tablo?k=${token}`;

export async function checkTabloToken(k: string): Promise<boolean> {
  if (!k || k.length < 20 || k.length > 64) return false;
  const cur = await readToken().catch(() => null);
  if (!cur) return false;
  const a = Buffer.from(k), b = Buffer.from(cur.token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* ------------------------------------------------------------------ */
/* Ma'lumot                                                             */
/* ------------------------------------------------------------------ */
const ORDER: Record<string, number> = { lesson: 0, due: 1, free: 2, own: 3, break: 3, before: 4, done: 5, off: 6 };

export async function tabloData(nowMs = Date.now()) {
  const today = tashkentYmdOf(nowMs);
  const dS = Date.parse(`${today}T00:00:00+05:00`), dE = dS + 864e5;

  const [cd, active, todayPays, scannedToday] = await Promise.all([
    controlData(today, nowMs),
    supabaseRest<any[]>('bookings', {
      query: '?status=eq.in_progress&select=id,instructor_id,instructor_name,customer_id,arrived_at,start_at,end_at,duration_minutes,category,course_id&order=arrived_at.asc&limit=300',
    }),
    supabaseRest<any[]>('payments', {
      query: `?status=eq.paid&receipt_code=not.is.null&paid_at=gte.${q(iso(dS))}&paid_at=lt.${q(iso(dE))}`
        + '&select=booking_id,receipt_code,short_code,paid_at,register_id&order=paid_at.asc&limit=2000',
    }),
    /* bugun chek urib boshlangan darslar — instruktor bo'yicha son */
    supabaseRest<any[]>('bookings', {
      query: `?arrived_at=gte.${q(iso(dS))}&arrived_at=lt.${q(iso(dE))}&status=in.(in_progress,completed)`
        + '&select=id,instructor_id,arrived_at,departed_at,status&limit=2000',
    }).catch(() => []),
  ]);

  const activeIds = active.map((b) => String(b.id));
  const payBk = new Set(todayPays.map((p) => String(p.booking_id)));
  const [actPays, payBookings, regs] = await Promise.all([
    selectIn<any>('payments', 'booking_id', activeIds.filter((id) => !payBk.has(id)), 'booking_id,receipt_code,short_code,paid_at,register_id', '&status=eq.paid'),
    selectIn<any>('bookings', 'id', [...payBk], 'id,status,instructor_id,instructor_name,customer_id,arrived_at,start_at,duration_minutes,category,course_id'),
    supabaseRest<any[]>('cash_registers', { query: '?select=id,code' }).catch(() => []),
  ]);
  const waitBk = payBookings.filter((b) => String(b.status) === 'confirmed' && !b.arrived_at);
  const custIds = [...active, ...waitBk].map((b) => b.customer_id).filter(Boolean).map(String);
  const courseIds = [...active, ...waitBk].map((b) => b.course_id).filter(Boolean).map(String);
  const [users, courses] = await Promise.all([
    selectIn<any>('users', 'id', custIds, 'id,full_name'),
    selectIn<any>('courses', 'id', courseIds, 'id,duration_minutes'),
  ]);

  const um = new Map(users.map((u) => [String(u.id), String(u.full_name || '').trim()]));
  const cm = new Map(courses.map((c) => [String(c.id), c]));
  const rm = new Map((regs || []).map((r: any) => [String(r.id), String(r.code || '')]));
  const pm = new Map([...todayPays, ...actPays].map((p) => [String(p.booking_id), p]));
  const insOf = new Map(cd.instructors.map((i: any) => [String(i.id), i]));
  const insName = (id: any, fallback?: any) => (id && insOf.get(String(id))?.name) || (fallback ? String(fallback) : null);
  const mins = (b: any) => lessonMinutes(b, cm.get(String(b.course_id))) || 60;
  const chek = (p: any) => p ? {
    short: p.short_code || null, receipt: p.receipt_code || null, issued_at: p.paid_at || null,
    register: p.register_id ? (rm.get(String(p.register_id)) || null) : null,
  } : { short: null, receipt: null, issued_at: null, register: null };

  /* DARSDA — chek urilgan, vaqt ketyapti */
  const lessons = active.map((b) => {
    const m = mins(b);
    const startMs = Date.parse(b.arrived_at || b.start_at);
    const endMs = startMs + m * 60000;
    const ins = insOf.get(String(b.instructor_id));
    return {
      booking: String(b.id),
      instructor: { id: b.instructor_id ? String(b.instructor_id) : null, name: insName(b.instructor_id, b.instructor_name) || 'Instruktor',
        car: ins?.car || null, categories: ins?.categories || [] },
      customer: um.get(String(b.customer_id)) || null,
      category: b.category ? String(b.category).toUpperCase() : null,
      minutes: m,
      scanned_at: iso(startMs),
      ends_at: iso(endMs),
      left_sec: Math.round((endMs - nowMs) / 1000),
      ...chek(pm.get(String(b.id))),
    };
  }).sort((a, b) => a.left_sec - b.left_sec);

  /* URILMAGAN CHEKLAR — bugun chiqqan, hali urilmagan */
  const waiting = waitBk.map((b) => {
    const p = pm.get(String(b.id));
    const start = b.start_at ? Date.parse(b.start_at) : NaN;
    const parked = !Number.isFinite(start) || new Date(start).getUTCFullYear() >= PARKED_YEAR;
    return {
      booking: String(b.id),
      instructor: insName(b.instructor_id, b.instructor_name),
      customer: um.get(String(b.customer_id)) || null,
      category: b.category ? String(b.category).toUpperCase() : null,
      minutes: mins(b),
      /* bron vaqti (oddiy chekda — chiqqan payt; ochiq chekda — yo'q) */
      start_at: parked ? null : iso(start),
      open: parked,
      ...chek(p),
    };
  }).sort((a, b) => String(a.issued_at).localeCompare(String(b.issued_at)));

  /* Bugun nechta chek urgan */
  const scans = new Map<string, { n: number; last_end: number }>();
  for (const b of scannedToday) {
    const id = String(b.instructor_id || ''); if (!id) continue;
    const x = scans.get(id) || { n: 0, last_end: 0 };
    x.n++;
    if (b.departed_at) x.last_end = Math.max(x.last_end, Date.parse(b.departed_at));
    scans.set(id, x);
  }
  const lessonByIns = new Map(lessons.filter((l) => l.instructor.id).map((l) => [String(l.instructor.id), l]));

  const instructors = cd.instructors
    .filter((i: any) => i.active || lessonByIns.has(String(i.id)))
    .map((i: any) => {
      const id = String(i.id);
      const now: any = i.now || {};
      const l = lessonByIns.get(id);
      const state = l ? 'lesson' : (now.state === 'lesson' ? 'free' : String(now.state || 'free'));
      const sc = scans.get(id);
      return {
        id, name: i.name, categories: i.categories, car: i.car,
        state,
        ...(l ? { ends_at: l.ends_at, left_sec: l.left_sec, customer: l.customer } : {}),
        ...(state === 'due' && now.booking ? { due: { start: now.booking.start, customer: now.booking.name || null } } : {}),
        ...(now.until ? { until: now.until } : {}), ...(now.at ? { at: now.at } : {}),
        ...(now.next ? { next: { start: now.next.start } } : {}),
        scans_today: sc?.n || 0,
        last_end: sc?.last_end ? iso(sc.last_end) : null,
      };
    })
    .sort((a: any, b: any) => (ORDER[a.state] ?? 9) - (ORDER[b.state] ?? 9)
      || (a.state === 'lesson' ? a.left_sec - b.left_sec : 0)
      || String(a.name).localeCompare(String(b.name), 'uz'));

  return {
    ok: true,
    now: iso(nowMs), today,
    counts: {
      lesson: lessons.length,
      due: instructors.filter((i: any) => i.state === 'due').length,
      free: instructors.filter((i: any) => i.state === 'free').length,
      waiting: waiting.length,
      scans_today: scannedToday.length,
      instructors: instructors.length,
      no_scan: instructors.filter((i: any) => !i.scans_today && i.state !== 'off').length,
    },
    lessons, waiting, instructors,
  };
}

/* ------------------------------------------------------------------ */
/* Yo'llar                                                              */
/* ------------------------------------------------------------------ */
type Deps = {
  currentStaff: (req: any) => Promise<any>;
  guardAdmin: (req: any) => Promise<any>;
  adminUser: () => Promise<any>;
  audit: (...a: any[]) => Promise<any>;
};

export async function registerTabloRoutes(app: FastifyInstance, deps: Deps) {
  app.get('/api/tablo', async (req: any, reply: any) => {
    reply.header('Cache-Control', 'no-store');
    reply.header('X-Robots-Tag', 'noindex, nofollow');
    try {
      const k = String(req.query?.k || '');
      let ok = k ? (await checkTabloToken(k)) || (await checkControlToken(k)) : false;
      if (!ok) {
        const me = await deps.currentStaff(req).catch(() => null);
        ok = !!me && (me.role === 'admin' || me.role === 'operator');
      }
      if (!ok) return reply.code(403).send({ ok: false, error: 'Havola eskirgan yoki noto‘g‘ri. Admin paneldan «Jonli tablo» havolasini oling.' });
      const nowMs = Date.now();
      const [data, school] = await Promise.all([tabloData(nowMs), schoolLessons(tashkentYmdOf(nowMs), nowMs)]);
      return { ...data, school };
    } catch (e: any) {
      return reply.code(500).send({ ok: false, error: e?.message || 'Ma’lumot yuklanmadi' });
    }
  });

  app.get('/api/admin/tablo-link', async (req: any, reply: any) => {
    try {
      const who = await deps.currentStaff(req);
      if (who.role !== 'admin' && who.role !== 'cashier') {
        return reply.code(403).send({ ok: false, error: 'Bu bo‘lim administrator va kassa uchun' });
      }
      const t = (await readToken()) || (await writeToken(who?.login || null));
      return { ok: true, url: tabloUrl(t.token), at: t.at, by: t.by };
    } catch (e: any) {
      return reply.code(e?.statusCode ?? 500).send({ ok: false, error: e?.message || 'Havola olinmadi' });
    }
  });

  app.post('/api/admin/tablo-link', async (req: any, reply: any) => {
    try {
      await deps.guardAdmin(req);
      if (!req.body?.reset) return reply.code(400).send({ ok: false, error: 'reset: true yuboring' });
      const me = await deps.currentStaff(req).catch(() => null);
      const t = await writeToken(me?.login || null);
      try { const a = await deps.adminUser(); await deps.audit(a?.id ?? null, 'TABLO_LINK_RESET', 'admin_settings', TABLO_KEY, null, { by: me?.login || null, at: t.at }); } catch { /* ixtiyoriy */ }
      return { ok: true, url: tabloUrl(t.token), at: t.at, by: t.by };
    } catch (e: any) {
      return reply.code(e?.statusCode ?? 500).send({ ok: false, error: e?.message || 'Havola yangilanmadi' });
    }
  });
}
