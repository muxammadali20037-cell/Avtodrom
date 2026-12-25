/**
 * AVTOSHKOLA CHEKI (25.12): instruktorda shu vaqtga bron bo'lsa ham uriladi;
 * botga 5 xonali raqam yozilsa ham ishlaydi; qayta bosish xato bermaydi.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import crypto from 'node:crypto';
import { makeHarness, type Harness } from './harness.js';

const A12 = 'https://a12.test';
let h: Harness;
let startFromBot: typeof import('../backend/src/cashier-routes.js')['startFromBot'];
let status = 'issued';
const calls: string[] = [];
const TG = 880701;

function initData() {
  const params = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), query_id: 'AAtest', user: JSON.stringify({ id: TG, first_name: 'I' }) });
  const check = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update('1:instructor').digest();
  params.set('hash', crypto.createHmac('sha256', secret).update(check).digest('hex'));
  return params.toString();
}
const post = (url: string, payload: any) => h.app.inject({ method: 'POST', url, payload, headers: { 'x-telegram-init-data': initData() } })
  .then((r: any) => ({ status: r.statusCode, body: JSON.parse(r.body || '{}') }));
const iso = (min: number) => new Date(Date.now() + min * 60000).toISOString();
const bk = (id: string) => h.db.bookings.find((b: any) => b.id === id);
const booking = (id: string, st: string, from: number, to: number) => h.db.bookings.push({
  id, instructor_id: 'ip-a', customer_id: 'u-cust', status: st, start_at: iso(from), end_at: iso(to), booking_date: iso(from), duration_minutes: to - from });

beforeAll(async () => {
  vi.stubEnv('AVTODROM12_URL', A12);
  vi.stubEnv('RECEIPT_SHARED_KEY', 'k');
  vi.resetModules();
  h = await makeHarness();
  ({ startFromBot } = await import('../backend/src/cashier-routes.js'));
  const base = globalThis.fetch;
  globalThis.fetch = (async (u: any, o: any) => {
    if (!String(u).startsWith(A12)) return base(u, o);
    calls.push(String(u).replace(A12, '').split('?')[0]);
    if (String(u).includes('/redeem')) status = 'scanned';
    const d = { receipt: { code: 'AVS-42719', status, student_name: 'Meliyev Abdumalik', student_phone: null, school_name: 'Chorsu', group_name: '33-guruh', planned_minutes: 60 } };
    return { ok: true, status: 200, json: async () => d, text: async () => JSON.stringify(d), headers: new Map() } as any;
  }) as any;
});
afterAll(() => { vi.unstubAllEnvs(); });
beforeEach(() => {
  h.reset(); status = 'issued'; calls.length = 0;
  h.db.users.push({ id: 'u-a', full_name: 'Aziz Karimov', telegram_id: TG, role: 'instructor', is_active: true, is_blocked: false });
  h.db.users.push({ id: 'u-cust', full_name: 'Boshqa Mijoz', role: 'customer', is_active: true, is_blocked: false });
  h.db.instructor_profiles.push({ id: 'ip-a', user_id: 'u-a', is_verified: true, is_available: true, categories: ['B'] });
});

describe('Avtoshkola cheki', () => {
  it('shu vaqtda bron va tugagan dars bo‘lsa ham uriladi; keyingi bron saqlanadi', async () => {
    booking('b-done', 'completed', -50, 10);
    booking('b-next', 'confirmed', 40, 100);
    const r = await post('/api/instructor/scan/start', { code: '42719' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, school_lesson: true });
    expect(r.body.warning).toMatch(/keyingi bron bor/);
    expect(bk('b-next').status).toBe('confirmed');
    expect(Date.parse(bk('b-done').end_at)).toBeLessThanOrEqual(Date.now());
    const made = h.db.bookings.find((b: any) => b.status === 'in_progress');
    expect(made).toMatchObject({ instructor_id: 'ip-a', duration_minutes: 60, end_at: bk('b-next').start_at });
    expect(calls).not.toContain('/api/receipts/release');
    /* qayta bosildi */
    const again = await post('/api/instructor/scan/start', { code: 'AVS-42719' });
    expect(again.body).toMatchObject({ ok: true, already_started: true });
  });

  it('botga 5 xonali raqam yozilsa — chek uriladi', async () => {
    const user = h.db.users.find((u: any) => u.id === 'u-a');
    const text = await startFromBot(user, h.db.instructor_profiles[0], TG, '42719');
    expect(text).toMatch(/Avtoshkola cheki urildi[\s\S]*Meliyev Abdumalik[\s\S]*AVS-42719/);
    expect(h.db.bookings.filter((b: any) => b.status === 'in_progress')).toHaveLength(1);
  });
});
