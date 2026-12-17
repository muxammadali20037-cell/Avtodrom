/** Instruktor boti: yarim soatlar, istalgan vaqt va davomiylik (16–17.12). Alohida fayl — webhook limiti har faylga alohida. */
/**
 * INSTRUKTOR BOTI ORQALI BRON — instruktor botga «901234567 14:00» yozadi,
 * bot shu instruktorga bron qiladi (Excel bron ustuniga tushadi).
 */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { makeHarness, type Harness } from './harness.js';
import { hashPassword } from '../backend/src/staff-auth.js';
import { parseBotText } from '../backend/src/instructor-sheet-bot.js';
import { cellKey } from '../backend/src/booking-sheet.js';
import { webhookSecret, _resetHealThrottle, _resetEnsuredCallbacks } from '../backend/src/webhook-secret.js';
import { parseMenu, _resetBotCommands } from '../backend/src/instructor-bot-menu.js';

let h: Harness;
let admin = '';
const INS_TG = 880099, INS2_TG = 880100;
const TZ = 'Asia/Tashkent';
const ymd = (n: number) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(Date.now() + n * 864e5));
const T = '2026-10-08';
const at = (hm: string, d = ymd(1)) => new Date(`${d}T${hm}:00+05:00`).toISOString();

/** Instruktor botga xabar yuboradi, bot javobini qaytaradi */
async function say(text: string, tg = INS_TG) {
  const before = h.telegram.length;
  const r = await h.app.inject({
    method: 'POST', url: '/api/telegram/instructor/webhook',
    headers: { 'x-telegram-bot-api-secret-token': 'test-webhook-secret' },
    payload: { update_id: 1, message: { message_id: 1, chat: { id: tg, type: 'private' }, from: { id: tg, first_name: 'Aziz' }, text } },
  });
  expect(r.statusCode).toBe(200);
  return h.telegram.slice(before).map((m) => m.text).join('\n');
}
/** Bot xabaridagi tugmani bosish (callback_query) */
async function press(data: string, tg = INS_TG) {
  const before = h.telegram.length;
  const r = await h.app.inject({
    method: 'POST', url: '/api/telegram/instructor/webhook',
    headers: { 'x-telegram-bot-api-secret-token': 'test-webhook-secret' },
    payload: { update_id: 2, callback_query: { id: 'cb-1', from: { id: tg, first_name: 'Aziz' }, data, message: { message_id: 77, chat: { id: tg, type: 'private' } } } },
  });
  expect(r.statusCode).toBe(200);
  return h.telegram.slice(before).map((m) => m.text).join('\n');
}
const active = () => h.db.bookings.filter((b: any) => ['pending', 'confirmed', 'in_progress'].includes(b.status));

beforeAll(async () => { h = await makeHarness(); });
beforeEach(async () => {
  h.reset();
  h.db.staff.push({ id: 'st-admin', login: 'boss', password_hash: hashPassword('admin1234'), role: 'admin', register_id: null, is_active: true });
  h.db.users.push({ id: 'u-admin', full_name: 'Admin', role: 'admin', is_active: true, is_blocked: false });
  h.db.users.push({ id: 'u-instr', full_name: 'Aziz Karimov', phone: '+998901114455', telegram_id: INS_TG, role: 'instructor', is_active: true, is_blocked: false });
  h.db.users.push({ id: 'u-ins2', full_name: 'Komila Sobirova', phone: '+998901114466', telegram_id: INS2_TG, role: 'instructor', is_active: true, is_blocked: false });
  h.db.users.push({ id: 'u-cust', full_name: 'Ali Mijoz', phone: '+998901119999', role: 'customer', is_active: true, is_blocked: false });
  h.db.instructor_profiles.push({ id: 'ip-1', user_id: 'u-instr', is_verified: true, is_available: true, categories: ['B', 'C'], rating: 4.9 });
  h.db.instructor_profiles.push({ id: 'ip-2', user_id: 'u-ins2', is_verified: true, is_available: true, categories: ['B'], rating: 4.5 });
  h.db.courses.push({ id: 'c-b', name: 'B kategoriya', category: 'B', price: 250000, duration_minutes: 60, is_active: true });
  h.db.courses.push({ id: 'c-c', name: 'C kategoriya', category: 'C', price: 300000, duration_minutes: 60, is_active: true });
  admin = (await h.login('boss', 'admin1234')).cookie;
});


describe('Yarim soati band soatning ikkinchi yarmi (16.12)', () => {
  const appHalf = (id: string, s: string, e: string, cat = 'C') => h.db.bookings.push({ id, customer_id: 'u-cust', instructor_id: 'ip-1', status: 'confirmed', source: 'app',
    start_at: at(s), end_at: at(e), booking_date: at(s), duration_minutes: 30, category: cat, pickup_code: `AVD-${id}` });

  it('14:00–14:30 Mini App broni bor — bot 14:30 ga 30 daqiqalik bron qiladi; grafikda ikkalasi ham', async () => {
    appHalf('mini-14', '14:00', '14:30', 'B');
    const msg = await say('ертага соат 14:30 в категорияга тел 97 770 44 12');
    expect(msg).toMatch(/Bron qilindi[\s\S]*14:30–15:00 \(30 daqiqa\)/);
    const mine = active().find((b: any) => b.id !== 'mini-14')!;
    expect(mine).toMatchObject({ start_at: at('14:30'), end_at: at('15:00'), duration_minutes: 30 });
    expect(h.db.bookings.find((b: any) => b.id === 'mini-14').status).toBe('confirmed');
    const g = await h.call('GET', `/api/admin/booking-sheet?date=${ymd(1)}`, { cookie: admin });
    expect(g.body.cells[cellKey('ip-1', 14)]).toMatchObject({ k: 'sheet', bk: { id: mine.id }, fb: { id: 'mini-14' } });
    /* bot kunlik ro'yxatida ikkalasi ham, vaqt tartibida */
    const list = await say('ertangi bronlarim');
    expect(list.indexOf('14:00–14:30')).toBeGreaterThan(-1);
    expect(list.indexOf('14:00–14:30')).toBeLessThan(list.indexOf('14:30–15:00'));
  });

  it('band yarmiga yoki butun soatga — aniq tushuntiradi, bron qilmaydi', async () => {
    appHalf('mini-14', '14:00', '14:30');
    expect(await say('ertaga 14:00 30 min 901234567')).toMatch(/14:00–14:30 band, 14:30–15:00 bo‘sh/);
    expect(await say('ertaga 14:00 901234567')).toMatch(/14:30–15:00 bo‘sh/);
    appHalf('mini-16', '16:30', '17:00');
    expect(await say('ertaga 16:00 30 min 901234567')).toMatch(/Bron qilindi[\s\S]*16:00–16:30/);
    expect(active().filter((b: any) => !String(b.id).startsWith('mini-'))).toHaveLength(1);
  });

  it('admin Excel bronda: band yarmi bor katakka «30 MIN 14:30» yoziladi, butun soat yozilmaydi', async () => {
    appHalf('mini-14', '14:00', '14:30');
    let g = await h.call('GET', `/api/admin/booking-sheet?date=${ymd(1)}`, { cookie: admin });
    expect(g.body.cells[cellKey('ip-1', 14)]).toMatchObject({ k: 'bk', lock: 'bk', free: 'b' });
    let r = await h.call('PUT', '/api/admin/booking-sheet', { cookie: admin, payload: { date: ymd(1), changes: [{ key: cellKey('ip-1', 14), t: '931112233', prev: '' }] } });
    expect(r.body.result.errors[0].error).toMatch(/14:30–15:00 bo‘sh/);
    r = await h.call('PUT', '/api/admin/booking-sheet', { cookie: admin, payload: { date: ymd(1), changes: [{ key: cellKey('ip-1', 14), t: '931112233 30 MIN 14:30', prev: '' }] } });
    expect(r.body.result.errors).toEqual([]);
    expect(active().find((b: any) => b.id !== 'mini-14')).toMatchObject({ start_at: at('14:30'), end_at: at('15:00') });
  });
});

describe('Istalgan vaqtga, istalgancha (17.12)', () => {
  it('«17:30 ga 1 soatga 777773744» — 17:30–18:30 bron; grafikda ikki katak yarmida; bekor qilinadi', async () => {
    const msg = await say('ertaga 17:30 ga 1 soatga 777773744');
    expect(msg).toMatch(/Bron qilindi[\s\S]*17:30–18:30 \(1 soat\)/);
    const b = active()[0];
    expect(b).toMatchObject({ start_at: at('17:30'), end_at: at('18:30'), duration_minutes: 60 });
    const g = await h.call('GET', `/api/admin/booking-sheet?date=${ymd(1)}`, { cookie: admin });
    expect(g.body.cells[cellKey('ip-1', 17)]).toMatchObject({ k: 'sheet', t: '777773744 30 MIN 17:30', bk: { id: b.id } });
    expect(g.body.cells[cellKey('ip-1', 18)]).toMatchObject({ k: 'sheet', t: '777773744 30 MIN', bk: { id: b.id } });
    /* Excel qayta saqlansa ham bron o'zgarmaydi */
    await h.call('PUT', '/api/admin/booking-sheet', { cookie: admin, payload: { date: ymd(1), changes: [{ key: cellKey('ip-1', 10), t: 'BAND', prev: '' }] } });
    expect(active()).toHaveLength(1);
    expect(active()[0].id).toBe(b.id);
    expect(await say('ertaga 17:30 bekor')).toMatch(/Bekor qilindi: Ertaga, 17:30–18:30/);
    expect(active()).toHaveLength(0);
  });

  it('1,5 soat va 2,5 soat; qo‘shni yarim soatlar band bo‘lsa ham sig‘adi', async () => {
    expect(await say('ertaga 10:00 1,5 soat 901112233')).toMatch(/10:00–11:30 \(1.5 soat\)|10:00–11:30/);
    /* 11:30–12:00 bo'sh, 12:00–12:30 Mini App */
    h.db.bookings.push({ id: 'mini-12', customer_id: 'u-cust', instructor_id: 'ip-1', status: 'confirmed', source: 'app',
      start_at: at('12:30'), end_at: at('13:00'), booking_date: at('12:30'), duration_minutes: 30, category: 'B', pickup_code: 'AVD-M12' });
    expect(await say('ertaga 11:30 1 soat 902223344')).toMatch(/11:30–12:30/);
    const list = active().filter((b: any) => b.id !== 'mini-12').map((b: any) => [b.start_at, b.end_at]).sort();
    expect(list).toEqual([[at('10:00'), at('11:30')], [at('11:30'), at('12:30')]]);
    /* 12:30 band — 12:00 dan 1 soat sig'maydi */
    expect(await say('ertaga 12:00 1 soat 903334455')).toMatch(/band|bron bor/);
  });
});

describe('Bir soatda ikki bron — 1,5 soatdan keyin 11:30 dan (17.12)', () => {
  it('ikkinchi yozuv: grafikda ikkalasi; «bekor 11:30» faqat ikkinchisini, tugma ham faqat o‘zini', async () => {
    expect(await say('ertaga 10:00 1,5 soat 901112233')).toMatch(/10:00–11:30/);
    expect(await say('ertaga 11:30 1 soat 902223344')).toMatch(/11:30–12:30/);
    const [a, b] = active().sort((x: any, y: any) => x.start_at.localeCompare(y.start_at));
    const g = await h.call('GET', `/api/admin/booking-sheet?date=${ymd(1)}`, { cookie: admin });
    expect(g.body.cells[cellKey('ip-1', 11)]).toMatchObject({ k: 'sheet', bk: { id: a.id }, fb: { id: b.id } });
    expect(g.body.cells[cellKey('ip-1', 12)]).toMatchObject({ k: 'sheet', bk: { id: b.id } });
    /* Excel qayta saqlansa ham ikkalasi joyida */
    await h.call('PUT', '/api/admin/booking-sheet', { cookie: admin, payload: { date: ymd(1), changes: [{ key: cellKey('ip-1', 16), t: 'BAND', prev: '' }] } });
    expect(active().map((x: any) => x.id).sort()).toEqual([a.id, b.id].sort());
    /* ro'yxatda ikkalasi */
    const list = await say('ertangi bronlarim');
    expect(list).toMatch(/10:00–11:30[\s\S]*11:30–12:30/);
    expect(await say('ertaga 11:30 bekor')).toMatch(/Bekor qilindi: Ertaga, 11:30–12:30/);
    expect(active().map((x: any) => x.id)).toEqual([a.id]);
    /* yana yozib, tugma bilan bekor — faqat o'zi */
    await say('ertaga 11:30 30 min 903334455');
    const c = active().find((x: any) => x.id !== a.id)!;
    expect(c).toMatchObject({ start_at: at('11:30'), end_at: at('12:00') });
    await press(`bc|${ymd(1)}|11|${c.id}`);
    expect(active().map((x: any) => x.id)).toEqual([a.id]);
  });
});
