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
  /** Telegram akkaunt (forward «yashirin» bo'lsa 0) */
  tg: number;
  /** Telegram'dagi ism familiya — hisobotda shu ko'rinadi */
  name: string; username: string | null;
  /** bazadagi ism (telegram_id instruktorga ulangan bo'lsa) */
  db_name?: string | null;
  ins: string | null; user: string | null;
  at: string; chat: number; title: string | null; msg: number; dur: number | null;
  /** 'forward' — admin ertalabki videoni botga forward qilib yozdirgan */
  via?: 'group' | 'forward';
};
export type VaCfg = { summary_at: string; /** hammaga bitta ish boshlanishi; '' — har kimning grafigidan */ work_start: string; enabled: boolean; group_post: boolean; group: { chat: number; title: string | null } | null };
const DEFAULT_CFG: VaCfg = { summary_at: '10:00', work_start: '07:30', enabled: true, group_post: true, group: null };
export const VA_MAP_KEY = 'video_att_map';
const VA_GROUP_SENT_PREFIX = 'video_att_gsent:';
/** Avtomatik guruhga yuborish faqat shu oraliqda (kech deploy/yoqilganda eski kun yuborilmasin) */
const GROUP_WINDOW_MIN = 20;
/** «Odatda tashlaydiganlar» — oxirgi necha kunda video tashlagan akkauntlar */
const REGULAR_DAYS = 14;
/** Hisobot xabarini qidirishda oxirgi videodan keyin ko'riladigan xabarlar soni */
const PROBE_LIMIT = 25;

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
  const g = v?.group && Number.isSafeInteger(Number(v.group.chat)) && Number(v.group.chat) < 0 ? { chat: Number(v.group.chat), title: v.group.title ?? null } : null;
  return {
    summary_at: at,
    work_start: v?.work_start === '' ? '' : /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v?.work_start || '')) ? String(v.work_start) : DEFAULT_CFG.work_start,
    enabled: v?.enabled === undefined ? DEFAULT_CFG.enabled : Boolean(v.enabled),
    group_post: v?.group_post === undefined ? DEFAULT_CFG.group_post : Boolean(v.group_post),
    group: g,
  };
}
async function saveCfg(patch: Partial<VaCfg>) {
  const next = { ...(await readCfg()), ...patch };
  await setSetting(VA_CFG_KEY, next);
  return next;
}
/** Telegram akkaunt → instruktor (admin panelda qo'lda ulangan); 'none' — instruktor emas */
export async function readMap(): Promise<Record<string, string>> {
  const v = await getSetting<any>(VA_MAP_KEY).catch(() => null);
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

/* Ism bo'yicha moslash: kirill → lotin, belgilarsiz, kichik harf */
const CYR: Record<string, string> = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'j', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'x', ц: 's', ч: 'ch', ш: 'sh', щ: 'sh', ъ: '', ы: 'i', ь: '', э: 'e', ю: 'yu', я: 'ya', ў: 'o', қ: 'q', ғ: 'g', ҳ: 'h' };
export function normName(v: unknown): string {
  return String(v ?? '').toLowerCase().replace(/[а-яёўқғҳ]/g, (c) => CYR[c] ?? c)
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[ʻʼ'`‘’]/g, '')
    .replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim();
}
const tokens = (v: unknown) => normName(v).split(' ').filter((t) => t.length >= 2);
/** Telegram ismi bitta instruktorga aniq mos kelsa — o'sha (ism + familiya ikkalasi) */
export function matchByName(name: string, instructors: Array<{ id: string; name: string }>): string | null {
  const a = tokens(name);
  if (a.length < 2) return null;
  const hits = instructors.filter((i) => { const b = new Set(tokens(i.name)); return a.slice(0, 2).every((t) => b.has(t)); });
  return hits.length === 1 ? String(hits[0].id) : null;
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
    name: tgName(from),
    username: from.username ? String(from.username) : null,
    db_name: String(user?.full_name || '').trim() || null,
    ins: prof?.id ? String(prof.id) : null,
    user: user?.id ? String(user.id) : null,
    at: new Date(atMs).toISOString(),
    chat: Number(message.chat.id), title: message.chat.title ? String(message.chat.title) : null,
    msg: Number(message.message_id) || 0,
    dur: Number(message.video_note?.duration) || null,
    via: 'group',
  };
  /* guruh eslab qolinadi — kunlik hisobot shu yerga ketadi */
  const cfg = await readCfg().catch(() => null);
  if (cfg && (cfg.group?.chat !== item.chat || cfg.group?.title !== item.title)) await saveCfg({ group: { chat: item.chat, title: item.title } }).catch(() => {});
  return saveItem(date, item, (x) => x.chat === item.chat && x.msg === item.msg);
}

async function saveItem(date: string, item: VaItem, same: (x: VaItem) => boolean) {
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

/**
 * ERTALABKI VIDEOLARNI TIKLASH: bot guruhda admin bo'lmagan paytdagi videolar
 * botga yetib kelmagan. Administrator ularni guruhdan instruktor botiga
 * (shaxsiy chat) FORWARD qiladi — asl muallif va asl vaqt bilan yoziladi.
 * Faqat admin botga ulangan (telegram_admins) akkaunt qila oladi.
 */
export async function recordForwardedVideo(message: any): Promise<string | null> {
  if (!message?.video_note || String(message?.chat?.type) !== 'private') return null;
  const o = message.forward_origin;
  if (!o) return '📹 Davomat guruhga tashlangan dumaloq videodan yoziladi. Videoni «Index jamoasi» guruhiga tashlang.';
  const { adminChatIds } = await import('./admin-notify.js');
  const admins = await adminChatIds().catch(() => [] as number[]);
  if (!admins.includes(Number(message.from?.id))) return '⚠️ Ertalabki videolarni faqat administrator forward qilib yozdira oladi.';
  const atMs = Number(o.date) > 0 ? Number(o.date) * 1000 : NaN;
  if (!Number.isFinite(atMs)) return '⚠️ Videoning asl vaqti topilmadi.';
  let tg = 0, name = '', username: string | null = null;
  if (o.type === 'user' && o.sender_user) { tg = Number(o.sender_user.id); name = tgName(o.sender_user); username = o.sender_user.username || null; if (o.sender_user.is_bot) return null; }
  else if (o.type === 'hidden_user' && o.sender_user_name) name = String(o.sender_user_name).trim();
  else return '⚠️ Bu video guruh a’zosidan emas (kanal yoki bot) — yozilmadi.';
  const date = tashkentYmdOf(atMs);
  const user = tg ? await findUserByTelegram(tg).catch(() => null) : null;
  const prof = user ? await instructorProfileForUser(String(user.id), false).catch(() => null) : null;
  const cfg = await readCfg().catch(() => null);
  const item: VaItem = {
    tg, name: name || 'Noma’lum', username, db_name: String(user?.full_name || '').trim() || null,
    ins: prof?.id ? String(prof.id) : null, user: user?.id ? String(user.id) : null,
    at: new Date(atMs).toISOString(), chat: cfg?.group?.chat ?? 0, title: cfg?.group?.title ?? null, msg: 0,
    dur: Number(message.video_note?.duration) || null, via: 'forward',
  };
  const key = (x: VaItem) => (x.tg ? `t${x.tg}` : `n${normName(x.name)}`);
  const r = await saveItem(date, item, (x) => key(x) === key(item) && x.at === item.at);
  const [, mm, dd] = date.split('-').map(Number);
  return r.recorded
    ? `✅ Davomatga yozildi: ${item.name} — ${hm(atMs)} (${dd}-${MONTHS[mm - 1]})${tg ? '' : '\n(akkaunti yashirin — ism bo‘yicha)'}`
    : '⚠️ Yozilmadi — qayta forward qiling.';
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
  const past = Array.from({ length: REGULAR_DAYS }, (_, i) => {
    const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - i - 1); return d.toISOString().slice(0, 10);
  });
  const [items, cd, map, prevRows, cfg] = await Promise.all([
    readDay(date), controlData(date, nowMs), readMap(),
    supabaseRest<any[]>('admin_settings', { query: `?key=in.(${past.map((d) => q(VA_PREFIX + d)).join(',')})&select=key,value` }).catch(() => []),
    readCfg(),
  ]);
  const ins = (cd.instructors || []).filter((i: any) => i.active);
  const insById = new Map(ins.map((i: any) => [String(i.id), i]));
  const insList = ins.map((i: any) => ({ id: String(i.id), name: String(i.name || '') }));
  const workStart = (i: any): string | null => (i?.day?.open?.[0]?.[0] ? String(i.day.open[0][0]) : null);
  const minOf = (s: string) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };

  /* Akkaunt → instruktor: bazadagi telegram_id, admin ulagan, yoki ism aniq mos */
  const resolve = (x: VaItem): { ins: string | null; by: 'telegram' | 'admin' | 'name' | null } => {
    const m = x.tg ? map[String(x.tg)] : map[`n:${normName(x.name)}`];
    if (m === 'none') return { ins: null, by: 'admin' };
    if (m && insById.has(m)) return { ins: m, by: 'admin' };
    if (x.ins && insById.has(x.ins)) return { ins: x.ins, by: 'telegram' };
    const n = matchByName(x.name, insList) || (x.db_name ? matchByName(x.db_name, insList) : null);
    return n ? { ins: n, by: 'name' } : { ins: null, by: null };
  };
  const acc = (x: VaItem) => (x.tg ? `tg:${x.tg}` : `nm:${normName(x.name)}`);

  /* kishi bo'yicha: birinchi video — davomat vaqti */
  const byPerson = new Map<string, { key: string; ins: string | null; by: string | null; items: VaItem[] }>();
  for (const x of items) {
    const r = resolve(x);
    const key = r.ins ? `ins:${r.ins}` : acc(x);
    const p = byPerson.get(key) || { key, ins: r.ins, by: r.by, items: [] };
    p.items.push(x); byPerson.set(key, p);
  }
  const came = [...byPerson.values()].map((p) => {
    const f = p.items[0];
    const i = p.ins ? insById.get(p.ins) : null;
    const start = i ? cfg.work_start || workStart(i) : null;
    const t = hm(Date.parse(f.at));
    const late = start ? minOf(t) - minOf(start) : null;
    return {
      key: p.key, name: f.name, username: f.username, tg: f.tg || null,
      ins: p.ins, ins_name: (i?.name as string) || null, linked_by: p.by, instructor: Boolean(p.ins),
      at: f.at, time: t, work_start: start, late_min: late !== null && late > 0 ? late : 0,
      videos: p.items.length, title: f.title, via: f.via || 'group',
      link: messageLink(f.chat, f.msg),
    };
  }).sort((a, b) => a.at.localeCompare(b.at));

  /* Kutilganlar: bugun ishlaydigan instruktorlar + oxirgi 14 kunda video tashlagan akkauntlar */
  const cameKeys = new Set(came.map((c) => c.key));
  const missing: any[] = [], off: any[] = [];
  for (const i of ins) {
    const key = `ins:${i.id}`;
    if (cameKeys.has(key)) continue;
    const own = workStart(i);
    if (i.day?.off || !own) off.push({ key, ins: String(i.id), name: i.name });
    else missing.push({ key, ins: String(i.id), name: i.name, work_start: cfg.work_start || own, kind: 'instructor' });
  }
  const regular = new Map<string, VaItem>();
  for (const row of prevRows || []) for (const x of itemsOf(row?.value)) regular.set(acc(x), x);
  for (const [k, x] of regular) {
    const r = resolve(x);
    if (r.ins || cameKeys.has(k)) continue;                       // instruktor — yuqorida hisoblangan
    missing.push({ key: k, ins: null, name: x.name, username: x.username, work_start: null, kind: 'regular' });
  }
  missing.sort((a, b) => String(a.work_start || '99').localeCompare(String(b.work_start || '99')) || String(a.name).localeCompare(String(b.name), 'uz'));
  off.sort((a, b) => String(a.name).localeCompare(String(b.name), 'uz'));
  const groups = [...new Map(items.filter((x) => x.chat).map((x) => [x.chat, { chat: x.chat, title: x.title }])).values()];
  /* ulanmagan akkauntlar — admin panelda «bu kim?» */
  const unlinked = came.filter((c) => !c.ins && c.linked_by !== 'admin').map((c) => ({ key: c.key, tg: c.tg, name: c.name }));
  return { date, work_start: cfg.work_start, came, missing, off, groups, unlinked, instructors: insList, total_videos: items.length };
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
  if (day.work_start) L.push(`Ish boshlanishi: ${day.work_start}`);
  L.push('', `✅ <b>Tashladi — ${day.came.length}</b>`);
  day.came.forEach((c, n) => L.push(`${n + 1}. ${escH(c.name)}${c.ins_name && normName(c.ins_name) !== normName(c.name) ? ` (${escH(c.ins_name)})` : ''} — <b>${c.time}</b>${c.late_min ? ` ⚠️ ${c.late_min} daq kech${day.work_start ? '' : ` (ish ${c.work_start} dan)`}` : ''}`));
  if (!day.came.length) L.push('— hali hech kim tashlamagan');
  if (day.missing.length) {
    L.push('', `❌ <b>Tashlamadi — ${day.missing.length}</b>`);
    for (const m of day.missing) L.push(`• ${escH(m.name)}${m.work_start && !day.work_start ? ` — ish ${m.work_start} dan` : ''}`);
  }
  if (day.off.length) L.push('', `🏖 Dam olishda: ${day.off.length}`);
  return L.join('\n');
}

/** Hisobotni guruh(lar)ga — instruktor boti orqali (bot o'sha guruhda) */
export async function postGroupReport(date: string, nowMs = Date.now(), day?: Awaited<ReturnType<typeof videoAttendanceDay>>) {
  const token = TOKEN();
  if (!token) return { sent: 0, chats: 0, error: 'INSTRUCTOR_BOT_TOKEN yo‘q' };
  const d = day || await videoAttendanceDay(date, nowMs);
  const cfg = await readCfg();
  const chats = d.groups.length ? d.groups.map((g) => g.chat) : cfg.group ? [cfg.group.chat] : [];
  if (!chats.length) return { sent: 0, chats: 0, error: 'Guruh hali ma’lum emas — guruhga bitta dumaloq video tashlansin' };
  const text = summaryText({ ...d, groups: [] }, hm(nowMs));
  let sent = 0; const errors: string[] = []; const msgs: ReportMsg[] = [];
  for (const chat of chats) {
    try {
      const m = await telegramApi<any>(token, 'sendMessage', { chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true });
      sent++;
      if (m?.message_id) msgs.push({ chat, msg: Number(m.message_id) });
    } catch (e: any) { errors.push(String(e?.message || e)); }
  }
  return { sent, chats: chats.length, errors, msgs };
}

type ReportMsg = { chat: number; msg: number };
/**
 * Xabar raqami saqlanmagan hisobotni topish: oxirgi videodan keyingi xabarlar
 * administratorning shaxsiy chatiga ovozsiz forward qilib o'qiladi va darhol
 * o'chiriladi. Faqat sarlavhasi shu kunning davomati bo'lgani olinadi.
 */
async function findReportMessages(token: string, date: string, sentAt: string): Promise<ReportMsg[]> {
  const after = new Map<number, number>();
  for (const x of await readDay(date)) {
    if (x.chat && x.msg && (!sentAt || x.at <= sentAt)) after.set(x.chat, Math.max(after.get(x.chat) || 0, x.msg));
  }
  if (!after.size) return [];
  const { adminChatIds } = await import('./admin-notify.js');
  let reader = 0;
  for (const id of await adminChatIds().catch(() => [] as number[])) {
    if (await telegramApi(token, 'sendChatAction', { chat_id: id, action: 'typing' }).then(() => true, () => false)) { reader = id; break; }
  }
  if (!reader) return [];
  const head = `📹 Video davomat — ${dayTitleUz(date)}`;
  const found: ReportMsg[] = [];
  for (const [chat, last] of after) {
    for (let msg = last + 1; msg <= last + PROBE_LIMIT; msg++) {
      const f = await telegramApi<any>(token, 'forwardMessage', { chat_id: reader, from_chat_id: chat, message_id: msg, disable_notification: true }).catch(() => null);
      if (!f?.message_id) continue;
      await telegramApi(token, 'deleteMessage', { chat_id: reader, message_id: f.message_id }).catch(() => {});
      if (String(f.text || '').startsWith(head)) { found.push({ chat, msg }); break; }
    }
  }
  return found;
}

/** Guruhdagi bugungi hisobot xabarini hozirgi ma'lumot bilan tahrirlaydi (yangi xabar yozmaydi) */
export async function editGroupReport(date: string, nowMs = Date.now()) {
  const token = TOKEN();
  const rec = await getSetting<any>(VA_GROUP_SENT_PREFIX + date).catch(() => null);
  if (!token || !rec) return { status: 'none' as const, msgs: [] as ReportMsg[] };
  let msgs: ReportMsg[] = Array.isArray(rec.msgs) ? rec.msgs : [];
  if (!msgs.length) msgs = await findReportMessages(token, date, String(rec.at || ''));
  if (!msgs.length) return { status: 'not_found' as const, msgs };
  const d = await videoAttendanceDay(date, nowMs);
  const text = summaryText({ ...d, groups: [] }, hm(nowMs));
  let ok = 0;
  for (const m of msgs) {
    try { await telegramApi(token, 'editMessageText', { chat_id: m.chat, message_id: m.msg, text, parse_mode: 'HTML', disable_web_page_preview: true }); ok++; }
    catch (e: any) { if (/not modified/i.test(String(e?.message || e))) ok++; }
  }
  return { status: ok ? ('edited' as const) : ('failed' as const), msgs };
}
/** Tahrirlab, natijasini yozib qo'yadi */
async function refreshGroupReport(date: string, nowMs: number) {
  const rec = await getSetting<any>(VA_GROUP_SENT_PREFIX + date).catch(() => null);
  if (!rec) return 'none';
  const r = await editGroupReport(date, nowMs);
  await setSetting(VA_GROUP_SENT_PREFIX + date, { ...rec, msgs: r.msgs, edit: r.status });
  return r.status;
}
export async function postAdminReport(date: string, nowMs = Date.now(), day?: Awaited<ReturnType<typeof videoAttendanceDay>>) {
  const d = day || await videoAttendanceDay(date, nowMs);
  const { notifyAdmins } = await import('./admin-notify.js');
  return notifyAdmins(summaryText(d, hm(nowMs)), { html: true, kind: 'video_att', open: 'vdavomat', button: '📹 Davomatni ochish' });
}

/** Belgilangan soatdan keyin, kuniga bir marta (cron har 5 daqiqada chaqiradi) */
export async function runVideoAttendanceSummary(nowMs = Date.now()) {
  const date = tashkentYmdOf(nowMs);
  const now = hm(nowMs);
  /* Xabar raqami saqlanmagan bugungi hisobot (eski versiya yuborgan) — bir marta topib tahrirlanadi */
  const old = await getSetting<any>(VA_GROUP_SENT_PREFIX + date).catch(() => null);
  if (old && !old.msgs) {
    await setSetting(VA_GROUP_SENT_PREFIX + date, { ...old, msgs: [] });   // avval belgi — ikki marta urinilmasin
    await refreshGroupReport(date, nowMs).catch(() => {});
  }
  const cfg = await readCfg();
  if (!cfg.enabled) return { sent: false, reason: 'off' };
  if (now < cfg.summary_at) return { sent: false, reason: 'early' };
  const out: any = { sent: false };
  let day: Awaited<ReturnType<typeof videoAttendanceDay>> | null = null;
  if (!(await getSetting(VA_SENT_PREFIX + date).catch(() => null))) {
    /* avval belgi — ikki cron bir vaqtda kelsa ham ikki marta ketmasin */
    await setSetting(VA_SENT_PREFIX + date, { at: new Date(nowMs).toISOString() });
    day = await videoAttendanceDay(date, nowMs);
    const r = await postAdminReport(date, nowMs, day);
    Object.assign(out, { ...r, delivered: r.sent, sent: true });
  } else out.reason = 'done';
  /* Guruhga: faqat belgilangan soatdan keyingi 20 daqiqa ichida (kechroq yoqilsa — qo'lda yuboriladi)
     va kamida bitta video bo'lsa (bot ko'rmagan kunda «hech kim tashlamadi» deb chiqmasin) */
  const [sh, sm] = cfg.summary_at.split(':').map(Number), [nh, nm] = now.split(':').map(Number);
  const inWindow = (nh * 60 + nm) - (sh * 60 + sm) <= GROUP_WINDOW_MIN;
  if (cfg.group_post && inWindow && !(await getSetting(VA_GROUP_SENT_PREFIX + date).catch(() => null))) {
    day = day || await videoAttendanceDay(date, nowMs);
    if (day.total_videos) {
      await setSetting(VA_GROUP_SENT_PREFIX + date, { at: new Date(nowMs).toISOString(), msgs: [] });
      out.group = await postGroupReport(date, nowMs, day);
      await setSetting(VA_GROUP_SENT_PREFIX + date, { at: new Date(nowMs).toISOString(), msgs: out.group.msgs || [] });
    } else out.group = { sent: 0, reason: 'no videos' };
  }
  return out;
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
      const ws = req.body?.work_start;
      if (ws !== undefined && ws !== '' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(ws))) return reply.code(400).send({ ok: false, error: 'Ish boshlanishi HH:MM bo‘lsin, masalan 07:30' });
      const cur = await readCfg();
      const next = await saveCfg({
        summary_at: at || cur.summary_at,
        work_start: ws === undefined ? cur.work_start : String(ws),
        enabled: req.body?.enabled === undefined ? cur.enabled : Boolean(req.body.enabled),
        group_post: req.body?.group_post === undefined ? cur.group_post : Boolean(req.body.group_post),
      });
      /* ish boshlanishi o'zgarsa — bugun guruhga ketgan hisobot ham yangilanadi */
      const group_edit = next.work_start !== cur.work_start ? await refreshGroupReport(tashkentYmdOf(Date.now()), Date.now()).catch(() => 'failed') : undefined;
      return { ok: true, cfg: next, group_edit };
    } catch (e: any) {
      return reply.code(e?.statusCode ?? 500).send({ ok: false, error: e?.message || 'Saqlanmadi' });
    }
  });
  /* Hozir yuborish: guruhga yoki admin botga */
  app.post('/api/admin/video-attendance/send', async (req: any, reply: any) => {
    try {
      await deps.guardAdmin(req);
      const d = String(req.body?.date || '');
      const date = /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : tashkentYmdOf(Date.now());
      const to = String(req.body?.to || 'group');
      if (to === 'admins') { const r = await postAdminReport(date); return { ok: true, to, ...r }; }
      const r = await postGroupReport(date);
      if (!r.sent) return reply.code(409).send({ ok: false, error: r.error || (r as any).errors?.[0] || 'Guruhga yuborilmadi' });
      await setSetting(VA_GROUP_SENT_PREFIX + date, { at: new Date().toISOString(), manual: true, msgs: r.msgs || [] });
      return { ok: true, to, ...r };
    } catch (e: any) {
      return reply.code(e?.statusCode ?? 500).send({ ok: false, error: e?.message || 'Yuborilmadi' });
    }
  });
  /* Telegram akkauntni instruktorga ulash (yoki «instruktor emas») */
  app.post('/api/admin/video-attendance/map', async (req: any, reply: any) => {
    try {
      await deps.guardAdmin(req);
      const tg = Number(req.body?.tg) || 0;
      const nm = String(req.body?.name || '');
      const key = tg ? String(tg) : nm ? `n:${normName(nm)}` : '';
      if (!key) return reply.code(400).send({ ok: false, error: 'Akkaunt ko‘rsatilmagan' });
      const ins = req.body?.ins === null || req.body?.ins === '' ? null : String(req.body?.ins);
      const map = await readMap();
      if (ins === null) delete map[key]; else map[key] = ins;
      await setSetting(VA_MAP_KEY, map);
      return { ok: true, map: { [key]: map[key] ?? null } };
    } catch (e: any) {
      return reply.code(e?.statusCode ?? 500).send({ ok: false, error: e?.message || 'Saqlanmadi' });
    }
  });
}
