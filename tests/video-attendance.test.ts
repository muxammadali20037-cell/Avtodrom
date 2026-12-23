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

const TGN: Record<number, any> = { [AZIZ]: { first_name: 'Aziz', last_name: 'Karimov', username: 'aziz_k' }, [KOMILA]: { first_name: 'Komila', last_name: 'Sobirova' } };
async function video(tg: number, hm: string, extra: any = {}, from: any = {}, d = D) {
  const r = await h.app.inject({
    method: 'POST', url: '/api/telegram/instructor/webhook',
    headers: { 'x-telegram-bot-api-secret-token': 'test-webhook-secret' },
    payload: { update_id: mid, message: {
      message_id: ++mid, date: sec(hm, d), chat: { id: GROUP, type: 'supergroup', title: 'Index jamoasi' },
      from: { id: tg, first_name: 'TG', last_name: String(tg), ...(TGN[tg] || {}), ...from }, video_note: { duration: 12, length: 384, file_id: 'f' }, ...extra,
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
  set('video_att_cfg', { work_start: '' });
  set('instructor_schedule:ip-4', { week: { '3': { off: true, closed: [] } }, dates: {} });
  h.db.telegram_admins.push({ id: 1, telegram_chat_id: 5550001, is_active: true, title: 'Boss' });
  admin = (await h.login('boss', 'parol1234')).cookie;
});

describe('Guruhdagi dumaloq video', () => {
  it('yoziladi: kim, soat nechada; bot 👍 qo‘yadi', async () => {
    const m = await video(AZIZ, '07:52');
    const rec = h.db.admin_settings.find((x: any) => x.key === `video_att:${D}`);
    expect(rec.value.items).toHaveLength(1);
    expect(rec.value.items[0]).toMatchObject({ tg: AZIZ, name: 'Aziz Karimov', username: 'aziz_k', db_name: 'Aziz Karimov', ins: 'ip-1', at: at('07:52'), chat: GROUP, title: 'Index jamoasi', msg: m });
    /* guruh eslab qolindi — hisobot shu yerga */
    expect(h.db.admin_settings.find((x: any) => x.key === 'video_att_cfg').value.group).toEqual({ chat: GROUP, title: 'Index jamoasi' });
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
    expect(r.body.unlinked.map((u: any) => u.name)).toEqual(['Dilnoza Kassir']);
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
    expect(msg).toMatch(/Tashlamadi — 1<\/b>[\s\S]*Bobur Aliyev — ish 08:00 dan/);
    expect((await runVideoAttendanceSummary(Date.parse(at('10:07')))).sent).toBe(false);   // bir marta
  });

  it('sozlama: soat va o‘chirish', async () => {
    const bad = await h.call('POST', '/api/admin/video-attendance/config', { cookie: admin, payload: { summary_at: '25:00' } });
    expect(bad.status).toBe(400);
    const ok = await h.call('POST', '/api/admin/video-attendance/config', { cookie: admin, payload: { summary_at: '09:15', enabled: false } });
    expect(ok.body.cfg).toMatchObject({ summary_at: '09:15', enabled: false, group_post: true });
    expect((await runVideoAttendanceSummary(Date.parse(at('11:00')))).reason).toBe('off');
  });

  it('xabar havolasi', () => {
    expect(messageLink(-1001234567890, 7)).toBe('https://t.me/c/1234567890/7');
    expect(messageLink(-4001, 7)).toBe(null);
    expect(messageLink(-4001, 7, 'indexjamoa')).toBe('https://t.me/indexjamoa/7');
  });
});

describe('Telegram akkaunt bo‘yicha', () => {
  it('ismi Telegram’dan; bazada ulanmagan bo‘lsa ism bo‘yicha tanib oladi; admin «bu kim» ulaydi', async () => {
    /* Bobur bazada Telegram'siz — Telegram ismi bilan tanildi */
    await video(990001, '08:03', {}, { first_name: 'Bobur', last_name: 'Aliyev' });
    /* noma'lum akkaunt — admin Komila deb ulaydi */
    await video(990002, '08:09', {}, { first_name: 'Ko‘ma', last_name: '' });
    let r = await day();
    const bobur = r.body.came.find((c: any) => c.name === 'Bobur Aliyev');
    expect(bobur).toMatchObject({ ins: 'ip-3', linked_by: 'name', work_start: '08:00', late_min: 3 });
    expect(r.body.missing.map((m: any) => m.name)).toEqual(['Aziz Karimov', 'Komila Sobirova']);
    const m = await h.call('POST', '/api/admin/video-attendance/map', { cookie: admin, payload: { tg: 990002, ins: 'ip-2' } });
    expect(m.status).toBe(200);
    r = await day();
    expect(r.body.came.find((c: any) => c.tg === 990002)).toMatchObject({ ins: 'ip-2', ins_name: 'Komila Sobirova', linked_by: 'admin' });
    expect(r.body.missing.map((x: any) => x.name)).toEqual(['Aziz Karimov']);
  });

  it('odatda tashlaydigan (oxirgi 14 kunda) instruktor bo‘lmagan akkaunt bugun tashlamasa — «tashlamadi»', async () => {
    await video(KASSIR, '08:05', {}, { first_name: 'Dilnoza', last_name: 'Kassir' }, '2026-10-12');
    await video(AZIZ, '07:52');
    const r = await day();
    expect(r.body.missing.find((x: any) => x.name === 'Dilnoza Kassir')).toMatchObject({ kind: 'regular', work_start: null });
  });
});

describe('Bot ko‘rmagan videolar — admin forward qiladi', () => {
  const fwd = async (from: number, origin: any, d = sec('07:40')) => {
    const before = h.telegram.length;
    await h.app.inject({ method: 'POST', url: '/api/telegram/instructor/webhook', headers: { 'x-telegram-bot-api-secret-token': 'test-webhook-secret' },
      payload: { update_id: 77, message: { message_id: ++mid, date: sec('10:15'), chat: { id: from, type: 'private' }, from: { id: from, first_name: 'Boss' },
        forward_origin: { date: d, ...origin }, video_note: { duration: 10 } } } });
    return h.telegram.slice(before).map((t) => t.text).join('\n');
  };
  it('asl muallif va asl vaqt bilan yoziladi; faqat admin akkaunt', async () => {
    expect(await fwd(5550001, { type: 'user', sender_user: { id: AZIZ, first_name: 'Aziz', last_name: 'Karimov' } })).toMatch(/Davomatga yozildi: Aziz Karimov — 07:40 \(14-oktabr\)/);
    expect(await fwd(5550001, { type: 'user', sender_user: { id: AZIZ, first_name: 'Aziz', last_name: 'Karimov' } })).toMatch(/Davomatga yozildi/);   // takror — bitta yozuv
    expect(await fwd(5550001, { type: 'hidden_user', sender_user_name: 'Bobur Aliyev' }, sec('07:58'))).toMatch(/yashirin/);
    expect(await fwd(777, { type: 'user', sender_user: { id: KOMILA, first_name: 'Komila' } })).toMatch(/faqat administrator/);
    const r = await day();
    expect(r.body.came.map((c: any) => [c.name, c.time, c.via, c.ins])).toEqual([['Aziz Karimov', '07:40', 'forward', 'ip-1'], ['Bobur Aliyev', '07:58', 'forward', 'ip-3']]);
  });
});

describe('Hisobot guruhga', () => {
  it('belgilangan soatdan keyin 20 daqiqa ichida, video bo‘lsa — guruhga bir marta; qo‘lda ham yuboriladi', async () => {
    process.env.ADMIN_BOT_TOKEN = process.env.ADMIN_BOT_TOKEN || 'test-admin-token';
    await video(AZIZ, '07:52');
    const g = () => h.telegram.filter((t) => t.chat === GROUP && t.method === 'sendMessage');
    await runVideoAttendanceSummary(Date.parse(at('10:03')));
    expect(g()).toHaveLength(1);
    expect(g()[0].text).toMatch(/Video davomat[\s\S]*Aziz Karimov — <b>07:52<\/b>/);
    expect(g()[0].text).not.toMatch(/Guruh:/);
    await runVideoAttendanceSummary(Date.parse(at('10:08')));
    expect(g()).toHaveLength(1);
    /* qo'lda */
    const r = await h.call('POST', '/api/admin/video-attendance/send', { cookie: admin, payload: { date: D, to: 'group' } });
    expect(r.status).toBe(200);
    expect(g()).toHaveLength(2);
  });
  it('kech yoqilsa (oynadan tashqari) yoki video yo‘q kuni — avtomatik ketmaydi', async () => {
    process.env.ADMIN_BOT_TOKEN = process.env.ADMIN_BOT_TOKEN || 'test-admin-token';
    const g = () => h.telegram.filter((t) => t.chat === GROUP && t.method === 'sendMessage');
    h.db.admin_settings.find((x: any) => x.key === 'video_att_cfg').value = { summary_at: '10:00', enabled: true, group_post: true, group: { chat: GROUP, title: 'Index jamoasi' } };
    expect((await runVideoAttendanceSummary(Date.parse(at('10:05')))).group).toMatchObject({ reason: 'no videos' });
    await video(AZIZ, '10:20');
    await runVideoAttendanceSummary(Date.parse(at('10:40')));
    expect(g()).toHaveLength(0);
  });
});

describe('Hammaga bitta ish boshlanishi va guruhdagi xabarni tahrirlash', () => {
  const cfgRow = () => h.db.admin_settings.find((x: any) => x.key === 'video_att_cfg');
  const gsent = () => h.db.admin_settings.find((x: any) => x.key === `video_att_gsent:${D}`);
  const edits = () => h.tgCalls.filter((c) => c.method === 'editMessageText');

  it('sukut bo‘yicha 07:30 — kechikish shundan; qatorlarda «ish … dan» takrorlanmaydi', async () => {
    cfgRow().value = {};
    await video(AZIZ, '07:25');
    await video(KOMILA, '07:42');
    const r = await day();
    expect(r.body.work_start).toBe('07:30');
    expect(r.body.came.map((c: any) => c.late_min)).toEqual([0, 12]);
    expect(r.body.missing[0].work_start).toBe('07:30');
    await h.call('POST', '/api/admin/video-attendance/send', { cookie: admin, payload: { date: D, to: 'group' } });
    const text = h.telegram.filter((t) => t.chat === GROUP && t.method === 'sendMessage').pop()!.text;
    expect(text).toMatch(/Ish boshlanishi: 07:30/);
    expect(text).toMatch(/07:42<\/b> ⚠️ 12 daq kech/);
    expect(text).not.toMatch(/ dan/);
  });

  it('ish boshlanishi o‘zgartirilsa — guruhga ketgan xabar tahrirlanadi, yangi xabar yozilmaydi', async () => {
    h.tgResults.set('sendMessage', { message_id: 900 });
    await video(AZIZ, '07:52');
    await h.call('POST', '/api/admin/video-attendance/send', { cookie: admin, payload: { date: D, to: 'group' } });
    const before = h.telegram.filter((t) => t.chat === GROUP && t.method === 'sendMessage').length;
    const r = await h.call('POST', '/api/admin/video-attendance/config', { cookie: admin, payload: { work_start: '07:30' } });
    expect(r.body.group_edit).toBe('edited');
    expect(edits()[0].body).toMatchObject({ chat_id: GROUP, message_id: 900 });
    expect(edits()[0].body.text).toMatch(/22 daq kech/);
    expect(h.telegram.filter((t) => t.chat === GROUP && t.method === 'sendMessage')).toHaveLength(before);
  });

  it('raqami saqlanmagan hisobot — topib, bir marta tahrirlanadi', async () => {
    cfgRow().value = { enabled: false };
    const last = await video(AZIZ, '07:52');
    h.db.admin_settings.push({ key: `video_att_gsent:${D}`, value: { at: at('08:13'), manual: true }, updated_at: at('08:13') });
    h.tgResults.set('forwardMessage', (b: any) => ({ message_id: 40, text: b.message_id === last + 2 ? '📹 Video davomat — 14-oktabr, chorshanba · 08:13 holati' : 'salom' }));
    await runVideoAttendanceSummary(Date.parse(at('08:20')));
    expect(edits()).toHaveLength(1);
    expect(edits()[0].body).toMatchObject({ chat_id: GROUP, message_id: last + 2 });
    /* o'qish uchun forward qilingan nusxalar o'chiriladi */
    expect(h.tgCalls.filter((c) => c.method === 'deleteMessage').length).toBe(h.tgCalls.filter((c) => c.method === 'forwardMessage').length);
    expect(gsent().value.edit).toBe('edited');
    await runVideoAttendanceSummary(Date.parse(at('08:25')));
    expect(edits()).toHaveLength(1);
  });
});
