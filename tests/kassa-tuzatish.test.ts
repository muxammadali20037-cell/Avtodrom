/**
 * KASSANI TUZATISH (5.12) — P2 dagi kompyuterda «Kassa 1» ochiq qolib,
 * cheklar P1 ga tushib ketgan. Administrator ularni P2 ga o'tkazadi:
 *  · chekda kim chiqargani (xodim logini) ko'rinadi — ajratish uchun;
 *  · faqat administrator; kassir / operator — 403;
 *  · summa, kod, vaqt o'zgarmaydi; kassa va smena — yangi kassaniki;
 *  · har chek amallar tarixiga yoziladi (qayerdan, qayerga, kim, sabab).
 */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { makeHarness, type Harness } from './harness.js';
import { hashPassword } from '../backend/src/staff-auth.js';
import { makeRegisterToken } from '../backend/src/shift-routes.js';

let h: Harness;
let admin = '', operator = '', kassa1 = '', kassa2 = '';
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tashkent' }).format(new Date());

beforeAll(async () => {
  h = await makeHarness();
  const base = globalThis.fetch;
  let n = 0;
  globalThis.fetch = (async (u: any, o: any) => {
    if (String(u).includes('/rest/v1/rpc/generate_receipt_code')) {
      const code = `AVD-261205-M${String(++n).padStart(4, '0')}`;
      return { ok: true, status: 200, text: async () => JSON.stringify(code), json: async () => code, headers: new Map() } as any;
    }
    return base(u, o);
  }) as any;
});

beforeEach(async () => {
  h.reset();
  h.db.cash_registers.push({ id: 'reg-p1', code: 'P1', name: '1-kassa', is_active: true });
  h.db.cash_registers.push({ id: 'reg-p2', code: 'P2', name: '2-kassa', is_active: true });
  const st = (id: string, login: string, role: string, register_id: string | null) =>
    h.db.staff.push({ id, login, password_hash: hashPassword('parol1234'), role, register_id, full_name: login, is_active: true });
  st('st-admin', 'boss', 'admin', null); st('st-op', 'operator1', 'operator', null);
  st('st-k1', 'kassa1', 'cashier', 'reg-p1'); st('st-k2', 'kassa2', 'cashier', 'reg-p2');
  h.db.users.push({ id: 'u-admin', full_name: 'Admin', role: 'admin', is_active: true, is_blocked: false });
  h.db.users.push({ id: 'u-ins', full_name: 'Aziz Karimov', phone: '+998901114455', role: 'instructor', is_active: true, is_blocked: false });
  h.db.instructor_profiles.push({ id: 'ip-1', user_id: 'u-ins', is_verified: true, is_available: true, categories: ['B'] });
  h.db.users.push({ id: 'u-ins2', full_name: 'Bobur Toirov', phone: '+998901114466', role: 'instructor', is_active: true, is_blocked: false });
  h.db.instructor_profiles.push({ id: 'ip-2', user_id: 'u-ins2', is_verified: true, is_available: true, categories: ['B'] });
  h.db.courses.push({ id: 'c-b', name: 'B toifa', category: 'B', price: 250000, duration_minutes: 60, is_active: true });
  h.db.admin_settings.push({ key: 'rate_b', value: 250000 });
  admin = (await h.login('boss', 'parol1234')).cookie;
  operator = (await h.login('operator1', 'parol1234')).cookie;
  kassa1 = (await h.login('kassa1', 'parol1234')).cookie;
  kassa2 = (await h.login('kassa2', 'parol1234')).cookie;
});

const walkIn = (cookie: string, reg: string, name: string, start: number) => h.call('POST', '/api/admin/cashier/issue', { cookie, payload: {
  register_token: makeRegisterToken(reg), full_name: name, instructor_id: start > 1 ? 'ip-2' : 'ip-1', course_id: 'c-b', category: 'B', duration_minutes: 60,
  amount: 250000, cash_amount: 250000, card_amount: 0, start_at: new Date(Date.now() + start * 3600e3).toISOString() } });
const list = (cookie: string, extra = '') => h.call('GET', `/api/admin/cashier/receipts?register=all&from=${today()}&to=${today()}${extra}`, { cookie });
const move = (cookie: string, payload: any) => h.call('POST', '/api/admin/cashier/move-register', { cookie, payload });

describe('Kassani tuzatish: xato kassadagi cheklarni boshqa kassaga o‘tkazish', () => {
  it('chekda kim chiqargani ko‘rinadi; admin P1 → P2 o‘tkazadi — smena, tarix, ro‘yxat to‘g‘ri', async () => {
    /* P2 kassasida smena ochiq (bugun) — o'tkazilgan chek o'sha smenaga tushadi */
    h.db.cashier_shifts.push({ id: 'sh-p2', register_id: 'reg-p2', opened_at: new Date(Date.now() - 3600e3).toISOString(), closed_at: null, opening_cash: 0 });
    const a = await walkIn(kassa1, 'reg-p1', 'Ali Valiyev', 1);
    const b = await walkIn(kassa1, 'reg-p1', 'Vali Aliyev', 4);
    expect(a.status).toBe(201); expect(b.status).toBe(201);
    const ca = a.body.receipt.code, cb = b.body.receipt.code;
    expect(h.db.payments.every((p: any) => p.register_id === 'reg-p1')).toBe(true);

    const before = await list(admin);
    const rowA = before.body.receipts.find((x: any) => x.code === ca);
    expect(rowA).toMatchObject({ register: 'P1', register_id: 'reg-p1', issued_by: 'kassa1', moved: null });

    const r = await move(admin, { codes: [ca.toLowerCase(), ca, 'AVD-YOQ-0001'], register_id: 'reg-p2', reason: 'P2 kompyuterida P1 ochiq qolgan' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, moved: 1, already: 0, missing: ['AVD-YOQ-0001'], to: 'P2' });

    const pa = h.db.payments.find((p: any) => p.receipt_code === ca);
    const pb = h.db.payments.find((p: any) => p.receipt_code === cb);
    expect(pa).toMatchObject({ register_id: 'reg-p2', shift_id: 'sh-p2', amount: 250000 });
    expect(pb.register_id).toBe('reg-p1');                                       // tanlanmagan — joyida

    const log = h.db.admin_audit_logs.filter((x: any) => x.action === 'RECEIPT_REGISTER_MOVED');
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ entity_id: pa.id, staff_login: 'boss' });
    expect(log[0].new_data).toMatchObject({ receipt_code: ca, from: 'P1', to: 'P2', amount: 250000, reason: 'P2 kompyuterida P1 ochiq qolgan', shift_to: 'sh-p2' });

    const after = await list(admin);
    const moved = after.body.receipts.find((x: any) => x.code === ca);
    expect(moved).toMatchObject({ register: 'P2', issued_by: 'kassa1' });
    expect(moved.moved).toMatchObject({ from: 'P1', to: 'P2', by: 'boss', reason: 'P2 kompyuterida P1 ochiq qolgan' });

    /* P2 kassiri endi bu chekni «o'ziniki» deb ko'radi, P1 — yo'q */
    const k2 = await h.call('GET', `/api/admin/cashier/receipts?token=${makeRegisterToken('reg-p2')}&from=${today()}&to=${today()}`, { cookie: kassa2 });
    expect(k2.body.receipts.map((x: any) => x.code)).toEqual([ca]);
    const k1 = await h.call('GET', `/api/admin/cashier/receipts?token=${makeRegisterToken('reg-p1')}&from=${today()}&to=${today()}`, { cookie: kassa1 });
    expect(k1.body.receipts.map((x: any) => x.code)).toEqual([cb]);

    /* Qayta o'tkazish — «allaqachon o'sha kassada», tarixga yozilmaydi */
    const again = await move(admin, { codes: [ca], register_id: 'reg-p2', reason: 'takror' });
    expect(again.body).toMatchObject({ moved: 0, already: 1 });
    expect(h.db.admin_audit_logs.filter((x: any) => x.action === 'RECEIPT_REGISTER_MOVED')).toHaveLength(1);
  });

  it('o‘sha vaqtda yangi kassada smena bo‘lmasa — smenasiz (eski kassa smenasidan uziladi)', async () => {
    h.db.cashier_shifts.push({ id: 'sh-p1', register_id: 'reg-p1', opened_at: new Date(Date.now() - 3600e3).toISOString(), closed_at: null, opening_cash: 0 });
    const a = await walkIn(kassa1, 'reg-p1', 'Ali Valiyev', 1);
    const pa = h.db.payments.find((p: any) => p.receipt_code === a.body.receipt.code);
    expect(pa.shift_id).toBe('sh-p1');
    /* P2 smenasi chekdan keyin ochilgan — mos emas */
    h.db.cashier_shifts.push({ id: 'sh-p2-late', register_id: 'reg-p2', opened_at: new Date(Date.now() + 60e3).toISOString(), closed_at: null, opening_cash: 0 });
    const r = await move(admin, { codes: [pa.receipt_code], register_id: 'reg-p2', reason: 'xato kassa' });
    expect(r.body.moved).toBe(1);
    expect(pa).toMatchObject({ register_id: 'reg-p2', shift_id: null });
  });

  it('faqat administrator: kassir va operator — 403; sabab, kassa, cheklar tekshiriladi', async () => {
    const a = await walkIn(kassa1, 'reg-p1', 'Ali Valiyev', 1);
    const code = a.body.receipt.code;
    for (const c of [kassa1, kassa2, operator]) {
      const r = await move(c, { codes: [code], register_id: 'reg-p2', reason: 'xato kassa' });
      expect(r.status).toBe(403);
    }
    expect((await move(admin, { codes: [], register_id: 'reg-p2', reason: 'xato kassa' })).status).toBe(400);
    expect((await move(admin, { codes: [code], register_id: 'reg-p2', reason: ' ' })).body.error).toMatch(/Sabab/);
    expect((await move(admin, { codes: [code], register_id: 'reg-yoq', reason: 'xato kassa' })).status).toBe(400);
    expect(h.db.payments[0].register_id).toBe('reg-p1');
    expect(h.db.admin_audit_logs.filter((x: any) => x.action === 'RECEIPT_REGISTER_MOVED')).toHaveLength(0);
  });
});

describe('Takror chekni bazadan butunlay o‘chirish (10.12)', () => {
  it('ishlatilmagan chek: to‘lov, bron, tarix o‘chadi; ishlatilgani — 409; kassir — 403', async () => {
    const a = await walkIn(kassa2, 'reg-p2', 'Humoyun', 1);
    const b = await walkIn(kassa2, 'reg-p2', 'Humoyun', 2);
    const ca = a.body.receipt.code, cb = b.body.receipt.code;
    const pa = h.db.payments.find((p: any) => p.receipt_code === ca);
    const pb = h.db.payments.find((p: any) => p.receipt_code === cb);
    /* A — skanerlangan (ishlatilgan) */
    h.db.attendance_verifications.push({ id: 'av-1', booking_id: pa.booking_id, customer_id: pa.customer_id, receipt_code: ca, token_epoch: 1, telegram_user_id: 1 });
    expect(h.db.admin_audit_logs.some((x: any) => x.entity_id === pb.id && x.action === 'RECEIPT_ISSUED')).toBe(true);

    const purge = (cookie: string, payload: any) => h.call('POST', '/api/admin/cashier/purge-receipt', { cookie, payload });
    expect((await purge(kassa2, { codes: [cb], reason: 'takror chek', confirm: true })).status).toBe(403);
    expect((await purge(operator, { codes: [cb], reason: 'takror chek', confirm: true })).status).toBe(403);
    expect((await purge(admin, { codes: [cb], reason: 'takror chek' })).status).toBe(400);           // confirm yo'q
    const bad = await purge(admin, { codes: [ca, cb], reason: 'takror chek', confirm: true });
    expect(bad.status).toBe(409); expect(bad.body.used).toEqual([ca]);
    expect(h.db.payments.filter((p: any) => p.receipt_code === cb)).toHaveLength(1);              // hech narsa o'chmadi

    const ok = await purge(admin, { codes: [cb.toLowerCase()], reason: 'P2 da 2 marta chiqarilgan', confirm: true });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ ok: true, deleted: [cb], bookings: 1, missing: [] });
    expect(h.db.payments.some((p: any) => p.receipt_code === cb)).toBe(false);
    expect(h.db.bookings.some((x: any) => x.id === pb.booking_id)).toBe(false);
    expect(h.db.admin_audit_logs.some((x: any) => x.entity_id === pb.id || x.entity_id === pb.booking_id)).toBe(false);
    const log = h.db.admin_audit_logs.filter((x: any) => x.action === 'RECEIPT_PURGED');
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ staff_login: 'boss' });
    expect(log[0].new_data).toMatchObject({ receipt_code: cb, amount: 250000, reason: 'P2 da 2 marta chiqarilgan' });
    /* ishlatilgani joyida, ro'yxatda faqat u */
    expect(h.db.payments.some((p: any) => p.receipt_code === ca)).toBe(true);
    const r = await list(admin);
    expect(r.body.receipts.map((x: any) => x.code)).toEqual([ca]);
  });
});
