/**
 * VIDEO DAVOMAT (22.12): «Index jamoasi» guruhiga dumaloq video tashlansa —
 * kim, soat nechada; bot 👍 qo'yadi; panelda kim tashladi / tashlamadi;
 * belgilangan soatda admin botga kunlik xulosa.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { makeHarness, type Harness } from './harness.js';
import { hashPassword } from '../backend/src/staff-auth.js';
import { runVideoAttendanceSummary, isAttendanceVideo, messageLink } from '../backend/src/video-attendance.js';

let h: Harness;
let admin = '';
const D = '2026-10-14';                       // chorshanba
const at = (hm: string, d = D) => new Date(`${d}T${hm}:00+05:00`).toISOString();
const sec = (hm: string, d = D) => Math.floor(Date.parse(at(hm, d)) / 1000);
const GROUP = -1001234567890;
const AZIZ = 880099, KOMILA = 880100, KASSIR = 880200;
let mid = 100;

async function video(tg: number, hm: string, extra: any = {}, from: any = {}) {
  const r = await h.app.inject({
    method: 'POST', url: '/api/telegram/instructor/webhook',
    headers: { 'x-telegram-bot-api-secret-token': 'test-webhook-secret' },
    payload: { update_id: mid, message: {
      message_id: ++mid, date: sec(hm), chat: { id: GROUP, type: 'supergroup', title: 'Index jamoasi' },
      from: { id: tg, first_name: 'TG', last_name: String(tg), ...from }, video_note: { duration: 12, length: 384, file_id: 'f' }, ...extra,
    } },
  });
  expect(r.statusCode).toBe(200);
  return mid;
}
const day = (d = D) => h.call('GET', `/api/admin/video-attendance?date=${d}`, { cookie: admin });

beforeAll(async () => { h = await makeHarness(); });
afterEach(() => { vi.useRealTimers(); });
beforeEach(async () => {
  h.reset();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(at('09:30')));
  h.db.staff.push({ id: 'st-admin', login: 'boss', password_hash: hashPassword('parol1234'), role: 'admin', register_id: null, full_name: 'boss', is_active: true });
  h.db.users.push({ id: 'u-admin', full_name: 'Admin', role: 'admin', is_active: true, is_blocked: false });
  const ins = (n: number, name: string, tg: number | null) => {
    h.db.users.push({ id: `u-i${n}`, full_name: name, phone: `+99890111000${n}`, telegram_id: tg, role: 'instructor', is_active: true, is_blocked: false });
    h.db.instructor_profiles.push({ id: `ip-${n}`, user_id: `u-i${n}`, is_verified: true, is_available: true, categories: ['B'] });
  };
  ins(1, 'Aziz Karimov', AZIZ); ins(2, 'Komila Sobirova', KOMILA); ins(3, 'Bobur Aliyev', null); ins(4, 'Dam Oluvchi', null);
  const set = (key: string, value: any) => h.db.admin_settings.push({ key, value, updated_at: at('07:00') });
  set('work_start', { value: '08:00' }); set('work_end', { value: '19:00' });
  set('instructor_schedule:ip-4', { week: { '3': { off: true, closed: [] } }, dates: {} });
  h.db.telegram_admins.push({ id: 1, telegram_chat_id: 5550001, is_active: true, title: 'Boss' });
  admin = (await h.login('boss', 'parol1234')).cookie;
});

describe('Guruhdagi dumaloq video', () => {
  it('yoziladi: kim, soat nechada; bot 👍 qo‘yadi', async () => {
    const m = await video(AZIZ, '07:52');
    const rec = h.db.admin_settings.find((x: any) => x.key === `video_att:${D}`);
    expect(rec.value.items).toHaveLength(1);
    expect(rec.value.items[0]).toMatchObject({ tg: AZIZ, name: 'Aziz Karimov', ins: 'ip-1', at: at('07:52'), chat: GROUP, title: 'Index jamoasi', msg: m });
    const react = h.tgCalls.find((c) => c.method === 'setMessageReaction');
    expect(react?.body).toMatchObject({ chat_id: GROUP, message_id: m, reaction: [{ type: 'emoji', emoji: '👍' }] });
    /* guruhga matn yozilmaydi */
    expect(h.telegram.filter((t) => t.chat === GROUP && t.method === 'sendMessage')).toHaveLength(0);
  });

  it('forward, oddiy video, bot va shaxsiy chat hisobga olinmaydi; Telegram qayta yuborsa — bitta yozuv', async () => {
    await video(AZIZ, '07:50', { forward_origin: { type: 'user' } });
    await video(AZIZ, '07:51', { video_note: undefined, video: { duration: 5 } });
    await video(AZIZ, '07:52', {}, { is_bot: true });
    expect(h.db.admin_settings.find((x: any) => x.key === `video_att:${D}`)).toBeUndefined();
    expect(isAttendanceVideo({ video_note: {}, chat: { id: AZIZ, type: 'private' }, from: { id: AZIZ } })).toBe(false);
    /* bir xil xabar ikki marta */
    const body = { update_id: 9, message: { message_id: 555, date: sec('08:01'), chat: { id: GROUP, type: 'supergroup', title: 'Index jamoasi' }, from: { id: KOMILA, first_name: 'K' }, video_note: { duration: 9 } } };
    for (let i = 0; i < 2; i++) {
      await h.app.inject({ method: 'POST', url: '/api/telegram/instructor/webhook', headers: { 'x-telegram-bot-api-secret-token': 'test-webhook-secret' }, payload: body });
    }
    expect(h.db.admin_settings.find((x: any) => x.key === `video_att:${D}`).value.items).toHaveLength(1);
  });

  it('panel: kim tashladi (vaqti, kechikish), kim tashlamadi, dam olishda; instruktor emaslar ham', async () => {
    const m1 = await video(AZIZ, '07:52');
    await video(KOMILA, '08:14');
    await video(KOMILA, '08:20');                                     // ikkinchi video — soni
    await video(KASSIR, '08:05', {}, { first_name: 'Dilnoza', last_name: 'Kassir' });
    const r = await day();
    expect(r.status).toBe(200);
    expect(r.body.came.map((c: any) => [c.name, c.time, c.late_min, c.videos, c.instructor])).toEqual([
      ['Aziz Karimov', '07:52', 0, 1, true],
      ['Dilnoza Kassir', '08:05', 0, 1, false],
      ['Komila Sobirova', '08:14', 14, 2, true],
    ]);
    expect(r.body.came[0].work_start).toBe('08:00');
    expect(r.body.came[0].link).toBe(`https://t.me/c/1234567890/${m1}`);
    expect(r.body.missing.map((m: any) => m.name)).toEqual(['Bobur Aliyev']);
    expect(r.body.off.map((m: any) => m.name)).toEqual(['Dam Oluvchi']);
    expect(r.body.groups).toEqual([{ chat: GROUP, title: 'Index jamoasi' }]);
    expect(r.body.bot).toHaveProperty('can_read_all');
  });

  it('faqat administrator ko‘radi; sozlamalar ro‘yxatida yozuvlar ko‘rinmaydi', async () => {
    await video(AZIZ, '07:52');
    expect((await h.call('GET', `/api/admin/video-attendance?date=${D}`)).status).toBe(401);
    const s = await h.call('GET', '/api/admin/settings', { cookie: admin });
    expect(JSON.stringify(s.body)).not.toContain('video_att');
  });
});

describe('Kunlik xulosa', () => {
  it('belgilangan soatgacha ketmaydi; keyin bir marta admin botga ketadi', async () => {
    process.env.ADMIN_BOT_TOKEN = process.env.ADMIN_BOT_TOKEN || 'test-admin-token';
    await video(AZIZ, '07:52');
    await video(KOMILA, '08:14');
    expect((await runVideoAttendanceSummary(Date.parse(at('09:59')))).sent).toBe(false);
    const r = await runVideoAttendanceSummary(Date.parse(at('10:02')));
    expect(r.sent).toBe(true);
    const msg = h.telegram.filter((t) => t.chat === 5550001).map((t) => t.text).join('\n');
    expect(msg).toMatch(/Video davomat — 14-oktabr, chorshanba/);
    expect(msg).toMatch(/1\. Aziz Karimov — <b>07:52<\/b>/);
    expect(msg).toMatch(/Komila Sobirova — <b>08:14<\/b> ⚠️ 14 daq kech/);
    expect(msg).toMatch(/Tashlamadi — 1[\s\S]*Bobur Aliyev — ish 08:00 dan/);
    expect((await runVideoAttendanceSummary(Date.parse(at('10:07')))).sent).toBe(false);   // bir marta
  });

  it('sozlama: soat va o‘chirish', async () => {
    const bad = await h.call('POST', '/api/admin/video-attendance/config', { cookie: admin, payload: { summary_at: '25:00' } });
    expect(bad.status).toBe(400);
    const ok = await h.call('POST', '/api/admin/video-attendance/config', { cookie: admin, payload: { summary_at: '09:15', enabled: false } });
    expect(ok.body.cfg).toEqual({ summary_at: '09:15', enabled: false });
    expect((await runVideoAttendanceSummary(Date.parse(at('11:00')))).reason).toBe('off');
  });

  it('xabar havolasi', () => {
    expect(messageLink(-1001234567890, 7)).toBe('https://t.me/c/1234567890/7');
    expect(messageLink(-4001, 7)).toBe(null);
    expect(messageLink(-4001, 7, 'indexjamoa')).toBe('https://t.me/indexjamoa/7');
  });
});
