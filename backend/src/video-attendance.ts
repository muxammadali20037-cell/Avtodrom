import type { FastifyInstance } from 'fastify';
import { supabaseRest } from './supabase.js';
import { telegramApi } from './telegram.js';
import { findUserByTelegram, instructorProfileForUser } from './identity.js';
import { tashkentYmdOf } from './instructor-schedule.js';

/**
 * VIDEO DAVOMAT (rahbar so'rovi, 22.12)
 *
 * «Index jamoasi» guruhida instruktor boti bor. Kim guruhga DUMALOQ video
 * (Telegram video xabar — video_note) tashlasa, davomat yoziladi: kim, soat
 * nechada. Bot videoga 👍 qo'yadi — yozilgani shu. Har kuni:
 *   · admin panel → «Video davomat» — kun bo'yicha: kim tashladi (soat,
 *     ish boshlanishidan necha daqiqa kech), kim tashlamadi (bugun ishlaydigan
 *     instruktorlar), dam olishdagilar;
 *   · belgilangan soatda (odatda 10:00) admin botga kunlik xulosa.
 *
 * Hisobga olinmaydi: boshqa joydan forward qilingan video, bot xabarlari,
 * oddiy (to'rtburchak) video. Bir kishi bir necha marta tashlasa — birinchisi
 * davomat vaqti, qolganlari soni bilan.
 *
 * Saqlash: admin_settings → `video_att:<YYYY-MM-DD>` = { items: [...] },
 * sozlama `video_att_cfg` = { summary_at, enabled }, yuborildi belgisi
 * `video_att_sent:<YYYY-MM-DD>`.
 *
 * MUHIM: bot guruhdagi oddiy xabarlarni faqat (a) guruhda ADMIN bo'lsa yoki
 * (b) BotFather'da «Group Privacy» o'chirilgan bo'lsa oladi. Panel buni
 * tekshirib ko'rsatadi.
 */

export const VA_PREFIX = 'video_att:';
export const VA_CFG_KEY = 'video_att_cfg';
const VA_SENT_PREFIX = 'video_att_sent:';
const TZ = 'Asia/Tashkent';
const q = (v: string) => encodeURIComponent(v);
const TOKEN = () => String(process.env.INSTRUCTOR_BOT_TOKEN || '').trim();

export type VaItem = {
  tg: number; name: string; username: string | null;
  ins: string | null; user: string | null;
  at: string; chat: number; title: string | null; msg: number; dur: number | null;
};
export type VaCfg = { summary_at: string; enabled: boolean };
const DEFAULT_CFG: VaCfg = { summary_at: '10:00', enabled: true };

/* ------------------------------------------------------------------ */
async function getSetting<T = any>(key: string): Promise<T | null> {
  const r = await supabaseRest<any[]>('admin_settings', { query: `?key=eq.${q(key)}&select=value&limit=1` });
  return (r?.[0]?.value ?? null) as T | null;
}
async function setSetting(key: string, value: unknown): Promise<void> {
  const now = new Date().toISOString();
  const rows = await supabaseRest<any[]>('admin_settings', {
    method: 'PATCH', headers: { Prefer: 'return=representation' }, query: `?key=eq.${q(key)}`,
    body: JSON.stringify({ value, updated_at: now }),
  });
  if (!rows?.length) {
    await supabaseRest('admin_settings', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ key, value, updated_at: now }) });
  }
}
const itemsOf = (v: any): VaItem[] => (Array.isArray(v?.items) ? v.items : []);
export async function readDay(date: string): Promise<VaItem[]> {
  return itemsOf(await getSetting(VA_PREFIX + date).catch(() => null));
}
export async function readCfg(): Promise<VaCfg> {
  const v = await getSetting<any>(VA_CFG_KEY).catch(() => null);
  const at = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v?.summary_at || '')) ? String(v.summary_at) : DEFAULT_CFG.summary_at;
  return { summary_at: at, enabled: v?.enabled === undefined ? DEFAULT_CFG.enabled : Boolean(v.enabled) };
}

const hm = (ms: number) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms));
const tgName = (f: any) => [f?.first_name, f?.last_name].filter(Boolean).join(' ').trim() || (f?.username ? `@${f.username}` : `ID ${f?.id}`);

/** Guruh xabarida dumaloq video bormi va uni hisobga olish mumkinmi */
export function isAttendanceVideo(message: any): boolean {
  if (!message?.video_note) return false;
  const type = String(message?.chat?.type || '');
  if (type !== 'group' && type !== 'supergroup') return false;
  if (!message?.from || message.from.is_bot) return false;
  /* boshqa joydan forward — hisobga olinmaydi */
  if (message.forward_origin || message.forward_date || message.forward_from || message.forward_from_chat || message.forward_sender_name) return false;
  return true;
}

/**
 * Guruhdagi dumaloq videoni davomatga yozadi.
 * Bir vaqtda ikki video kelsa ham yo'qolmasin: yozilgandan keyin qayta o'qib
 * tekshiriladi, bo'lmasa 3 martagacha qayta yoziladi.
 */
export async function recordVideoAttendance(message: any): Promise<{ recorded: boolean; first: boolean; item?: VaItem; date?: string }> {
  if (!isAttendanceVideo(message)) return { recorded: false, first: false };
  const atMs = Number(message.date) > 0 ? Number(message.date) * 1000 : Date.now();
  const date = tashkentYmdOf(atMs);
  const from = message.from;
  const user = await findUserByTelegram(Number(from.id)).catch(() => null);
  const prof = user ? await instructorProfileForUser(String(user.id), false).catch(() => null) : null;
  const item: VaItem = {
    tg: Number(from.id),
    name: String(user?.full_name || '').trim() || tgName(from),
    username: from.username ? String(from.username) : null,
    ins: prof?.id ? String(prof.id) : null,
    user: user?.id ? String(user.id) : null,
    at: new Date(atMs).toISOString(),
    chat: Number(message.chat.id), title: message.chat.title ? String(message.chat.title) : null,
    msg: Number(message.message_id) || 0,
    dur: Number(message.video_note?.duration) || null,
  };
  const same = (x: VaItem) => x.chat === item.chat && x.msg === item.msg;
  let first = false;
  for (let i = 0; i < 3; i++) {
    const items = await readDay(date);
    if (items.some(same)) return { recorded: true, first, item, date };      // Telegram qayta yuborgan
    first = !items.some((x) => x.tg === item.tg);
    await setSetting(VA_PREFIX + date, { items: [...items, item].sort((a, b) => a.at.localeCompare(b.at)) });
    const check = await readDay(date);
    if (check.some(same)) return { recorded: true, first, item, date };
  }
  return { recorded: false, first: false, item, date };
}

/** Videoga 👍 — «yozildi» belgisi (guruhga ortiqcha xabar yozilmaydi) */
export async function ackVideo(token: string, chat: number, msg: number) {
  await telegramApi(token, 'setMessageReaction', { chat_id: chat, message_id: msg, reaction: [{ type: 'emoji', emoji: '👍' }] });
}

/** Telegram xabar havolasi (guruh a'zolari uchun ochiladi) */
export function messageLink(chat: number, msg: number, username?: string | null): string | null {
  if (!msg) return null;
  if (username) return `https://t.me/${username}/${msg}`;
  const s = String(chat);
  return s.startsWith('-100') ? `https://t.me/c/${s.slice(4)}/${msg}` : null;
}

/* ------------------------------------------------------------------ */
/* Kun bo'yicha davomat                                                 */
/* ------------------------------------------------------------------ */
export async function videoAttendanceDay(date: string, nowMs = Date.now()) {
  const { controlData } = await import('./control-view.js');
  const [items, cd] = await Promise.all([readDay(date), controlData(date, nowMs)]);
  const ins = (cd.instructors || []).filter((i: any) => i.active);
  const insById = new Map(ins.map((i: any) => [String(i.id), i]));
  const workStart = (i: any): string | null => (i?.day?.open?.[0]?.[0] ? String(i.day.open[0][0]) : null);
  const minOf = (s: string) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };

  /* kishi bo'yicha: birinchi video — davomat vaqti */
  const byPerson = new Map<string, { key: string; items: VaItem[] }>();
  for (const x of items) {
    const key = x.ins ? `ins:${x.ins}` : `tg:${x.tg}`;
    const p = byPerson.get(key) || { key, items: [] };
    p.items.push(x); byPerson.set(key, p);
  }
  const came = [...byPerson.values()].map((p) => {
    const f = p.items[0];
    const i = f.ins ? insById.get(f.ins) : null;
    const start = i ? workStart(i) : null;
    const t = hm(Date.parse(f.at));
    const late = start ? minOf(t) - minOf(start) : null;
    return {
      key: p.key, name: (i?.name as string) || f.name, instructor: Boolean(f.ins), ins: f.ins,
      at: f.at, time: t, work_start: start, late_min: late !== null && late > 0 ? late : 0,
      videos: p.items.length, title: f.title,
      link: messageLink(f.chat, f.msg),
    };
  }).sort((a, b) => a.at.localeCompare(b.at));

  const cameIns = new Set(came.map((c) => c.ins).filter(Boolean));
  const missing: any[] = [], off: any[] = [];
  for (const i of ins) {
    if (cameIns.has(String(i.id))) continue;
    const start = workStart(i);
    if (i.day?.off || !start) off.push({ ins: String(i.id), name: i.name });
    else missing.push({ ins: String(i.id), name: i.name, work_start: start });
  }
  missing.sort((a, b) => a.work_start.localeCompare(b.work_start) || String(a.name).localeCompare(String(b.name), 'uz'));
  off.sort((a, b) => String(a.name).localeCompare(String(b.name), 'uz'));
  const groups = [...new Map(items.map((x) => [x.chat, { chat: x.chat, title: x.title }])).values()];
  return { date, came, missing, off, groups, total_videos: items.length };
}

/* ------------------------------------------------------------------ */
/* Bot guruh xabarlarini ko'ra oladimi                                  */
/* ------------------------------------------------------------------ */
export async function botGroupAccess(groups: Array<{ chat: number; title: string | null }>) {
  const token = TOKEN();
  if (!token) return { configured: false };
  const me = await telegramApi<any>(token, 'getMe', {}).catch(() => null);
  const out: any = { configured: true, username: me?.username || null, can_read_all: me ? Boolean(me.can_read_all_group_messages) : null, groups: [] };
  /* Excel bron guruhi ham tekshiriladi — ko'pincha o'sha jamoa guruhi */
  const sg = await getSetting<any>('sheet_group').catch(() => null);
  const list = [...groups];
  if (sg?.chat_id && !list.some((g) => g.chat === Number(sg.chat_id))) list.push({ chat: Number(sg.chat_id), title: sg.title || null });
  for (const g of list.slice(0, 5)) {
    const m = me?.id ? await telegramApi<any>(token, 'getChatMember', { chat_id: g.chat, user_id: me.id }).catch(() => null) : null;
    const status = m?.status ? String(m.status) : null;
    out.groups.push({ chat: g.chat, title: g.title, status, admin: status === 'administrator' || status === 'creator', sees_all: Boolean(out.can_read_all) || status === 'administrator' || status === 'creator' });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Kunlik xulosa — admin botga                                          */
/* ------------------------------------------------------------------ */
const MONTHS = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];
const DAYS = ['yakshanba', 'dushanba', 'seshanba', 'chorshanba', 'payshanba', 'juma', 'shanba'];
const escH = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export function dayTitleUz(date: string) {
  const [y, m, d] = date.split('-').map(Number);
  return `${d}-${MONTHS[m - 1]}, ${DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}`;
}

export function summaryText(day: Awaited<ReturnType<typeof videoAttendanceDay>>, asOf: string) {
  const L: string[] = [`📹 <b>Video davomat — ${escH(dayTitleUz(day.date))}</b> · ${escH(asOf)} holati`];
  if (day.groups.length) L.push(`Guruh: ${day.groups.map((g) => `«${escH(g.title || g.chat)}»`).join(', ')}`);
  L.push('', `✅ <b>Tashladi — ${day.came.length}</b>`);
  day.came.forEach((c, n) => L.push(`${n + 1}. ${escH(c.name)} — <b>${c.time}</b>${c.late_min ? ` ⚠️ ${c.late_min} daq kech (ish ${c.work_start} dan)` : ''}${c.instructor ? '' : ' · instruktor emas'}`));
  if (!day.came.length) L.push('— hali hech kim tashlamagan');
  if (day.missing.length) {
    L.push('', `❌ <b>Tashlamadi — ${day.missing.length}</b> (bugun ishlaydi)`);
    for (const m of day.missing) L.push(`• ${escH(m.name)} — ish ${m.work_start} dan`);
  }
  if (day.off.length) L.push('', `🏖 Dam olishda: ${day.off.length}`);
  return L.join('\n');
}

/** Belgilangan soatdan keyin, kuniga bir marta (cron har 5 daqiqada chaqiradi) */
export async function runVideoAttendanceSummary(nowMs = Date.now()) {
  const cfg = await readCfg();
  if (!cfg.enabled) return { sent: false, reason: 'off' };
  const date = tashkentYmdOf(nowMs);
  if (hm(nowMs) < cfg.summary_at) return { sent: false, reason: 'early' };
  if (await getSetting(VA_SENT_PREFIX + date).catch(() => null)) return { sent: false, reason: 'done' };
  /* avval belgi — ikki cron bir vaqtda kelsa ham ikki marta ketmasin */
  await setSetting(VA_SENT_PREFIX + date, { at: new Date(nowMs).toISOString() });
  const day = await videoAttendanceDay(date, nowMs);
  const { notifyAdmins } = await import('./admin-notify.js');
  const r = await notifyAdmins(summaryText(day, hm(nowMs)), { html: true, kind: 'video_att', open: 'vdavomat', button: '📹 Davomatni ochish' });
  return { ...r, delivered: r.sent, sent: true };
}

/* ------------------------------------------------------------------ */
/* Yo'llar                                                              */
/* ------------------------------------------------------------------ */
export async function registerVideoAttendanceRoutes(app: FastifyInstance, deps: { guardAdmin: (req: any) => Promise<any> }) {
  app.get('/api/admin/video-attendance', async (req: any, reply: any) => {
    try {
      await deps.guardAdmin(req);
      const d = String(req.query?.date || '');
      const date = /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : tashkentYmdOf(Date.now());
      const day = await videoAttendanceDay(date);
      const [bot, cfg] = await Promise.all([botGroupAccess(day.groups).catch((e) => ({ configured: true, error: String(e?.message || e) })), readCfg()]);
      return { ok: true, today: tashkentYmdOf(Date.now()), ...day, bot, cfg };
    } catch (e: any) {
      return reply.code(e?.statusCode ?? 500).send({ ok: false, error: e?.message || 'Davomat yuklanmadi' });
    }
  });
  app.post('/api/admin/video-attendance/config', async (req: any, reply: any) => {
    try {
      await deps.guardAdmin(req);
      const at = String(req.body?.summary_at ?? '');
      if (at && !/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) return reply.code(400).send({ ok: false, error: 'Vaqt HH:MM bo‘lsin, masalan 10:00' });
      const cur = await readCfg();
      const next: VaCfg = { summary_at: at || cur.summary_at, enabled: req.body?.enabled === undefined ? cur.enabled : Boolean(req.body.enabled) };
      await setSetting(VA_CFG_KEY, next);
      return { ok: true, cfg: next };
    } catch (e: any) {
      return reply.code(e?.statusCode ?? 500).send({ ok: false, error: e?.message || 'Saqlanmadi' });
    }
  });
}
