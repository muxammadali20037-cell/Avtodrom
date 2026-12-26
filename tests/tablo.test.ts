/**
 * JONLI TABLO (21.12): chek urilgan zahoti taymer — instruktor, necha daqiqa
 * qoldi, chek qachon chiqqan / urilgan; urilmagan cheklar; kim chek urmagan.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { makeHarness, type Harness } from './harness.js';
import { hashPassword } from '../backend/src/staff-auth.js';
import { resetSchoolCache } from '../backend/src/school-lessons.js';

let h: Harness;
let admin = '', operator = '';
const D = '2026-10-14';                       // chorshanba
const at = (hm: string, d = D) => new Date(`${d}T${hm}:00+05:00`).toISOString();

const tabloK = async () => {
  const r = await h.call('GET', '/api/admin/tablo-link', { cookie: admin });
  expect(r.status).toBe(200);
  return new URL(r.body.url).searchParams.get('k') || '';
};
const tablo = (k = '', cookie?: string) => h.call('GET', `/api/tablo${k ? `?k=${encodeURIComponent(k)}` : ''}`, cookie ? { cookie } : {});

beforeAll(async () => { h = await makeHarness(); });
afterEach(() => { vi.useRealTimers(); });
beforeEach(async () => {
  h.reset();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(at('10:20')));
  const st = (id: string, login: string, role: string) =>
    h.db.staff.push({ id, login, password_hash: hashPassword('parol1234'), role, register_id: null, full_name: login, is_active: true });
  st('st-admin', 'boss', 'admin'); st('st-op', 'oper', 'operator');
  h.db.users.push({ id: 'u-admin', full_name: 'Admin', role: 'admin', is_active: true, is_blocked: false });
  const ins = (n: number, name: string, extra: any = {}) => {
    h.db.users.push({ id: `u-i${n}`, full_name: name, phone: `+99890111000${n}`, role: 'instructor', is_active: true, is_blocked: false });
    h.db.instructor_profiles.push({ id: `ip-${n}`, user_id: `u-i${n}`, is_verified: true, is_available: true, categories: ['B'], vehicle_model: 'Cobalt', vehicle_plate: `01A00${n}AA`, ...extra });
  };
  ins(1, 'Aziz Karimov'); ins(2, 'Komila Sobirova'); ins(3, 'Bobur Aliyev');
  for (const [id, name, phone] of [['c1', 'Ali Valiyev', '+998901234567'], ['c2', 'Vali Aliyev', '+998907654321'], ['c3', 'Soli', '+998935551122']]) {
    h.db.users.push({ id, full_name: name, phone, role: 'customer', is_active: true, is_blocked: false });
  }
  const set = (key: string, value: any) => h.db.admin_settings.push({ key, value, updated_at: at('08:00') });
  set('work_start', { value: '07:00' }); set('work_end', { value: '19:00' });
  set('instructor_schedule:ip-2', { week: { '3': { off: true, closed: [] } }, dates: {} });
  h.db.cash_registers.push({ id: 'reg-p1', code: 'P1', name: 'Kassa 1' });
  const bk = (id: string, insId: string | null, c: string, s: string, e: string, status: string, extra: any = {}) =>
    h.db.bookings.push({ id, instructor_id: insId, customer_id: c, start_at: s, end_at: e, booking_date: s, status, source: 'walk_in', category: 'B', duration_minutes: 60, ...extra });
  /* Aziz: 10:00 da chek urdi, dars ketyapti (60 daq) */
  bk('b1', 'ip-1', 'c1', at('10:00'), at('11:00'), 'in_progress', { arrived_at: at('10:00') });
  /* Komila: bugun chek urmagan, dam olish kuni */
  /* Bobur: broni 10:00 da boshlangan, chek urilmagan (to'lanmagan telefon bron) */
  bk('b3', 'ip-3', 'c2', at('10:00'), at('11:00'), 'confirmed', { source: 'admin' });
  /* Ochiq chek — kun va instruktorsiz, hali urilmagan */
  bk('bw', null, 'c3', '2099-01-01T00:00:00.000Z', '2099-01-01T01:00:00.000Z', 'confirmed');
  /* Kechqurunga bron, chek to'langan */
  bk('b4', 'ip-1', 'c2', at('15:00'), at('16:00'), 'confirmed', { source: 'admin' });
  h.db.payments.push({ id: 'p1', booking_id: 'b1', customer_id: 'c1', amount: 250000, status: 'paid', receipt_code: 'AVD-261014-AAAAA', short_code: '1234', paid_at: at('09:50'), register_id: 'reg-p1' });
  h.db.payments.push({ id: 'pw', booking_id: 'bw', customer_id: 'c3', amount: 250000, status: 'paid', receipt_code: 'AVD-261014-BBBBB', short_code: '5678', paid_at: at('09:05'), register_id: 'reg-p1' });
  h.db.payments.push({ id: 'p4', booking_id: 'b4', customer_id: 'c2', amount: 250000, status: 'paid', receipt_code: 'AVD-261014-CCCCC', short_code: '9012', paid_at: at('10:10'), register_id: 'reg-p1' });
  admin = (await h.login('boss', 'parol1234')).cookie;
  operator = (await h.login('oper', 'parol1234')).cookie;
});

describe('Havola va kirish', () => {
  it('admin havola oladi; havolasiz va kirmagan — 403; operator sessiyasi va nazorat havolasi ham ochadi', async () => {
    expect((await h.call('GET', '/api/admin/tablo-link', { cookie: operator })).status).toBe(403);
    const k = await tabloK();
    expect(k).toMatch(/^[\w-]{24}$/);
    expect(await tabloK()).toBe(k);
    expect((await tablo()).status).toBe(403);
    expect((await tablo('noto-g-ri-kalit-123456789')).status).toBe(403);
    expect((await tablo(k)).status).toBe(200);
    expect((await tablo('', operator)).status).toBe(200);
    const ctl = await h.call('GET', '/api/admin/control-link', { cookie: admin });
    expect((await tablo(new URL(ctl.body.url).searchParams.get('k') || '')).status).toBe(200);
    /* yangilansa eskisi yopiladi */
    expect((await h.call('POST', '/api/admin/tablo-link', { cookie: operator, payload: { reset: true } })).status).toBe(403);
    const r = await h.call('POST', '/api/admin/tablo-link', { cookie: admin, payload: { reset: true } });
    const k2 = new URL(r.body.url).searchParams.get('k') || '';
    expect(k2).not.toBe(k);
    expect((await tablo(k)).status).toBe(403);
    expect((await tablo(k2)).status).toBe(200);
    expect(h.db.admin_audit_logs.some((x: any) => x.action === 'TABLO_LINK_RESET')).toBe(true);
    /* sozlamalar ro'yxatida kalit ko'rinmaydi */
    const s = await h.call('GET', '/api/admin/settings', { cookie: admin });
    expect(JSON.stringify(s.body)).not.toContain(k2);
  });
});

describe('Ma’lumot', () => {
  it('darsda: instruktor, qolgan vaqt, chek chiqqan/urilgan/tugash vaqti; telefon chiqmaydi', async () => {
    const r = await tablo(await tabloK());
    expect(r.status).toBe(200);
    expect(r.body.lessons).toHaveLength(1);
    expect(r.body.lessons[0]).toMatchObject({
      instructor: { id: 'ip-1', name: 'Aziz Karimov' }, customer: 'Ali Valiyev', short: '1234', register: 'P1', minutes: 60,
      issued_at: at('09:50'), scanned_at: at('10:00'), ends_at: at('11:00'), left_sec: 40 * 60,
    });
    expect(JSON.stringify(r.body)).not.toMatch(/\+99890|\+99893|250000/);
  });

  it('urilmagan cheklar: ochiq chek (instruktorsiz) va bron vaqtidagi chek', async () => {
    const r = await tablo(await tabloK());
    expect(r.body.waiting.map((w: any) => w.short)).toEqual(['5678', '9012']);
    expect(r.body.waiting[0]).toMatchObject({ open: true, instructor: null, customer: 'Soli', start_at: null, issued_at: at('09:05') });
    expect(r.body.waiting[1]).toMatchObject({ open: false, instructor: 'Aziz Karimov', start_at: at('15:00') });
    expect(r.body.counts).toMatchObject({ lesson: 1, waiting: 2, scans_today: 1 });
  });

  it('instruktorlar: darsda, broni boshlangan-chek urilmagan, dam olish; bugun nechta chek urgan', async () => {
    const r = await tablo(await tabloK());
    const by = Object.fromEntries(r.body.instructors.map((i: any) => [i.id, i]));
    expect(by['ip-1']).toMatchObject({ state: 'lesson', scans_today: 1, left_sec: 40 * 60 });
    expect(by['ip-3']).toMatchObject({ state: 'due', scans_today: 0, due: { start: at('10:00') } });
    expect(by['ip-2']).toMatchObject({ state: 'off', scans_today: 0 });
    expect(r.body.instructors[0].id).toBe('ip-1');                 // darsdagilar tepada
    expect(r.body.counts).toMatchObject({ due: 1, no_scan: 1 });   // Bobur; Komila dam olishda
  });

  it('chek urilsa — darsga o‘tadi va urilmaganlardan chiqadi', async () => {
    const k = await tabloK();
    const b = h.db.bookings.find((x: any) => x.id === 'bw');
    Object.assign(b, { status: 'in_progress', instructor_id: 'ip-3', arrived_at: at('10:15'), start_at: at('10:15'), end_at: at('11:15') });
    const r = await tablo(k);
    expect(r.body.waiting.map((w: any) => w.short)).toEqual(['9012']);
    expect(r.body.lessons.map((l: any) => [l.instructor.name, l.short, l.left_sec])).toEqual([['Aziz Karimov', '1234', 2400], ['Bobur Aliyev', '5678', 3300]]);
  });
});

describe('Avtomaktab darslari (tashqi API)', () => {
  const KEY = 'maxfiy-kalit-123';
  let base: typeof fetch;
  const lesson = (id: string, extra: any = {}) => ({ id, school: 'Index', instructor: 'Sardor', car_plate: '01A111AA', student: 'Vali', group: 'G-1',
    check_number: 'AVS-1', minutes: 60, started_at: at('10:00'), ends_at: at('11:00'), left_sec: 2400, active: true, phone: '+998901234567', ...extra });
  const seen: Array<{ url: string; key: any }> = [];
  const api = (handler: (url: string) => any) => {
    globalThis.fetch = (async (u: any, o: any) => {
      if (!String(u).startsWith('https://am.test/')) return base(u, o);
      seen.push({ url: String(u), key: o?.headers?.['X-Api-Key'] });
      const body = handler(String(u));
      return { ok: true, status: 200, json: async () => body } as any;
    }) as any;
  };
  beforeEach(() => {
    base = globalThis.fetch; seen.length = 0; resetSchoolCache();
    process.env.INSTRUKTOR_API_URL = 'https://am.test/lessons'; process.env.INSTRUKTOR_API_KEY = KEY;
  });
  afterEach(() => { globalThis.fetch = base; delete process.env.INSTRUKTOR_API_URL; delete process.env.INSTRUKTOR_API_KEY; });

  it('hozirgi va tugagan darslar alohida keladi; kalit va ortiqcha maydonlar chiqmaydi', async () => {
    api((url) => ({ ok: true, lessons: url.includes('date=') ? [lesson('a'), lesson('old', { active: false })] : [lesson('a')] }));
    const r = await tablo(await tabloK());
    expect(r.body.school).toMatchObject({ on: true, ok: true });
    expect(r.body.school.lessons.map((l: any) => l.id)).toEqual(['a']);
    expect(r.body.school.done.map((l: any) => l.id)).toEqual(['old']);
    expect(seen.map((s) => s.key)).toEqual([KEY, KEY]);
    expect(seen.some((s) => s.url.endsWith(`?date=${D}`))).toBe(true);
    expect(JSON.stringify(r.body)).not.toContain(KEY);
    expect(JSON.stringify(r.body)).not.toContain('+998901234567');
  });

  it('API javob bermasa — tablo baribir ishlaydi', async () => {
    api(() => { throw new Error('tarmoq'); });
    const r = await tablo(await tabloK());
    expect(r.status).toBe(200);
    expect(r.body.lessons).toHaveLength(1);
    expect(r.body.school).toMatchObject({ on: true, ok: false, lessons: [] });
  });

  it('sozlanmagan bo‘lsa — so‘rov yuborilmaydi', async () => {
    delete process.env.INSTRUKTOR_API_KEY;
    api(() => ({ ok: true, lessons: [] }));
    const r = await tablo(await tabloK());
    expect(r.body.school).toMatchObject({ on: false });
    expect(seen).toHaveLength(0);
  });
});
