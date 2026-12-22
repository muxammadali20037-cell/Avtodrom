/**
 * ADMIN BOTI — YANGI BRON XABARI.
 *
 * Mijoz Mini App orqali bron qilsa, admin botiga (telegram_admins dagi
 * har bir faol chat) darhol TO'LIQ ma'lumot boradi: kim, telefoni, qaysi
 * instruktorga, qaysi mashinada, qaysi kuni soat nechaga, narxi, bron
 * kodi. Xabar ostida «Admin panelni ochish» tugmasi — bosilsa panel
 * to'g'ridan-to'g'ri «Yangi bronlar» ro'yxatida ochiladi.
 *
 * Xabar ketmasa ham bron yaratiladi — bu yerdagi xato asosiy oqimni
 * to'xtatmaydi.
 */
import { supabaseRest } from './supabase.js';
import { telegramApi } from './telegram.js';
import { fmtWhen, fmtMoney } from './notify.js';
import { durText } from './packages.js';

const TZ = 'Asia/Tashkent';
const enc = encodeURIComponent;

export const adminBotToken = () =>
  String(process.env.ADMIN_BOT_TOKEN || process.env.TELEGRAM_ADMIN_BOT_TOKEN || '').trim();

/** Admin panel manzili. `open` — panel ochilganda qaysi bo'lim ko'rsatilsin (masalan, bookings/new). */
export function adminPanelUrl(open?: string): string {
  const base = String(process.env.ADMIN_MINI_APP_URL || 'https://avtodrom.vercel.app/admin').trim();
  if (!open) return base;
  try {
    const u = new URL(base);
    u.searchParams.set('open', open);
    u.hash = '';
    return u.toString();
  } catch {
    return base;
  }
}

/* ======================================================================
   XABAR TURLARI — har bir ulangan chat (akkaunt/qurilma) qaysi xabarlarni
   olishini admin panelda tanlaydi. Masalan, boshliq — faqat «so'mlik chek
   ruxsati». Saqlash: admin_settings.admin_notify_prefs = { "<chat_id>": [...] }.
   Yozuv yo'q chat — HAMMA turdagi xabarlarni oladi (avvalgidek).
   ====================================================================== */
export const NOTIFY_KINDS = ['booking_new', 'booking_closed', 'cancel_request', 'support', 'price_ok', 'video_att'] as const;
export type NotifyKind = typeof NOTIFY_KINDS[number];
export const NOTIFY_LABELS: Record<NotifyKind, string> = {
  booking_new: '🆕 Yangi bronlar',
  booking_closed: '🚫 Bekor qilingan / kelmagan bronlar',
  cancel_request: '↩️ Bekor qilish so‘rovlari',
  support: '💬 Mijoz savollari',
  price_ok: '🔐 So‘mlik chek ruxsati (0, 1, 2 so‘m)',
  video_att: '📹 Video davomat (kunlik xulosa)',
};
export const NOTIFY_PREFS_KEY = 'admin_notify_prefs';
export const isNotifyKind = (k: unknown): k is NotifyKind => (NOTIFY_KINDS as readonly string[]).includes(String(k));

export async function loadNotifyPrefs(): Promise<Record<string, NotifyKind[]>> {
  try {
    const rows = await supabaseRest<any[]>('admin_settings', { query: `?key=eq.${NOTIFY_PREFS_KEY}&select=value&limit=1` });
    const v = rows?.[0]?.value;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out: Record<string, NotifyKind[]> = {};
    for (const [chat, list] of Object.entries(v)) if (Array.isArray(list)) out[chat] = list.filter(isNotifyKind);
    return out;
  } catch (e) {
    console.error('admin_notify_prefs o‘qilmadi:', e);
    return {};
  }
}
/** Chat uchun tanlangan turlar (yozuv yo'q bo'lsa — hammasi) */
export const kindsFor = (prefs: Record<string, NotifyKind[]>, chatId: number | string): NotifyKind[] =>
  prefs[String(chatId)] ?? [...NOTIFY_KINDS];
/** null — yozuvni o'chiradi (chat yana hamma xabarni oladi) */
export async function saveNotifyPref(chatId: number | string, kinds: NotifyKind[] | null) {
  const prefs = await loadNotifyPrefs();
  if (kinds === null) delete prefs[String(chatId)];
  else prefs[String(chatId)] = NOTIFY_KINDS.filter((k) => kinds.includes(k));
  const now = new Date().toISOString();
  const exists = (await supabaseRest<any[]>('admin_settings', { query: `?key=eq.${NOTIFY_PREFS_KEY}&select=key&limit=1` }))[0];
  if (exists) await supabaseRest('admin_settings', { method: 'PATCH', query: `?key=eq.${NOTIFY_PREFS_KEY}`, body: JSON.stringify({ value: prefs, updated_at: now }) });
  else await supabaseRest('admin_settings', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ key: NOTIFY_PREFS_KEY, value: prefs, updated_at: now }) });
  return prefs;
}

/**
 * Xabar oladigan chatlar: telegram_admins (faqat faollari) + ixtiyoriy ADMIN_TELEGRAM_CHAT_IDS.
 * `kind` berilsa — faqat shu turdagi xabarni tanlagan chatlar.
 */
export async function adminChatIds(kind?: NotifyKind): Promise<number[]> {
  const out = new Set<number>();
  try {
    const rows = await supabaseRest<any[]>('telegram_admins', { query: '?is_active=eq.true&select=telegram_chat_id' });
    for (const r of rows) {
      const n = Number(r?.telegram_chat_id);
      if (Number.isSafeInteger(n) && n !== 0) out.add(n);
    }
  } catch (e) {
    console.error('telegram_admins o‘qilmadi:', e);
  }
  for (const s of String(process.env.ADMIN_TELEGRAM_CHAT_IDS || '').split(/[\s,;]+/)) {
    const n = Number(s);
    if (s && Number.isSafeInteger(n) && n !== 0) out.add(n);
  }
  if (!kind) return [...out];
  const prefs = await loadNotifyPrefs();
  return [...out].filter((id) => kindsFor(prefs, id).includes(kind));
}

export const escHtml = (v: unknown) =>
  String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** web_app tugmasi faqat shaxsiy chatda ishlaydi — guruhda oddiy havola beramiz. */
export function panelButton(chatId: number, text: string, url: string) {
  return chatId > 0 ? { text, web_app: { url } } : { text, url };
}

export interface AdminSendResult { chats: number; sent: number; failed: number; errors: string[]; skipped?: string }

/** Bitta chatga yuboradi. HTML xato bo'lsa — oddiy matn bilan qayta urinadi. */
export async function sendToAdminChat(token: string, chatId: number, text: string, opts: { html?: boolean; open?: string; button?: string } = {}) {
  const markup = { inline_keyboard: [[panelButton(chatId, opts.button || '🛡️ Admin panelni ochish', adminPanelUrl(opts.open))]] };
  const base = { chat_id: chatId, disable_web_page_preview: true, reply_markup: markup };
  try {
    return await telegramApi(token, 'sendMessage', { ...base, text, ...(opts.html ? { parse_mode: 'HTML' } : {}) });
  } catch (e: any) {
    if (!opts.html || !/parse|entit/i.test(String(e?.message || ''))) throw e;
    const plain = text.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    return telegramApi(token, 'sendMessage', { ...base, text: plain });
  }
}

/** Barcha faol admin chatlarga xabar. Hech qachon xato otmaydi — natijani qaytaradi. */
export async function notifyAdmins(text: string, opts: { html?: boolean; open?: string; button?: string; kind?: NotifyKind } = {}): Promise<AdminSendResult> {
  const res: AdminSendResult = { chats: 0, sent: 0, failed: 0, errors: [] };
  const token = adminBotToken();
  if (!token) return { ...res, skipped: 'ADMIN_BOT_TOKEN sozlanmagan' };
  const ids = await adminChatIds(opts.kind);
  res.chats = ids.length;
  if (!ids.length) return { ...res, skipped: opts.kind ? 'Bu turdagi xabarni oladigan chat yo‘q' : 'Admin chat qo‘shilmagan' };
  await Promise.all(ids.map(async (chatId) => {
    try {
      await sendToAdminChat(token, chatId, text, opts);
      res.sent++;
    } catch (e: any) {
      res.failed++;
      res.errors.push(`${chatId}: ${String(e?.message || e)}`);
      console.error(`Admin chat ${chatId} ga xabar ketmadi:`, e);
    }
  }));
  return res;
}

/* ---------------------------- matn yordamchilari ---------------------------- */

/** "11:00" — Toshkent vaqtida. */
export function hmTashkent(value: unknown): string {
  const d = new Date(String(value ?? ''));
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
}

/** "3-oktabr, juma · 10:00–11:00" */
export function whenRange(start: unknown, end: unknown): string {
  const w = fmtWhen(start);
  const e = hmTashkent(end);
  return w && e ? `${w}–${e}` : w;
}

/** +998901112233 → +998 90 111 22 33 */
export function fmtPhone(p: unknown): string {
  const s = String(p ?? '').trim();
  const m = /^\+?998(\d{2})(\d{3})(\d{2})(\d{2})$/.exec(s.replace(/[\s()-]/g, ''));
  return m ? `+998 ${m[1]} ${m[2]} ${m[3]} ${m[4]}` : s;
}

/** "2 soat 15 daqiqadan keyin" */
export function untilText(start: unknown, nowMs = Date.now()): string {
  const t = typeof start === 'number' ? start : new Date(String(start ?? '')).getTime();
  if (!Number.isFinite(t)) return '';
  const min = Math.round((t - nowMs) / 60000);
  if (min <= 0) return 'hozir';
  if (min < 60) return `${min} daqiqadan keyin`;
  if (min >= 1440) return `${Math.floor(min / 1440)} kundan keyin`;
  const h = Math.floor(min / 60), r = min % 60;
  return r ? `${h} soat ${r} daqiqadan keyin` : `${h} soatdan keyin`;
}

export interface AdminBookingContext {
  customer: { name: string; phone: string };
  instructor: { name: string; phone: string; vehicle: string };
  course: { name: string; category: string };
  history: { prior: number; completed: number; noShow: number; cancelled: number };
}

/** Xabar uchun hamma ma'lumotni bazadan yig'adi. Bittasi topilmasa ham qolganlari chiqadi. */
export async function loadAdminContext(booking: any, excludeIds: string[] = []): Promise<AdminBookingContext> {
  const ctx: AdminBookingContext = {
    customer: { name: '', phone: '' },
    instructor: { name: String(booking?.instructor_name || ''), phone: '', vehicle: '' },
    course: { name: '', category: String(booking?.category || '').toUpperCase() },
    history: { prior: 0, completed: 0, noShow: 0, cancelled: 0 },
  };
  const one = async (table: string, query: string) => {
    try { return (await supabaseRest<any[]>(table, { query }))[0] ?? null; } catch (e) { console.error(`admin-notify: ${table}`, e); return null; }
  };
  const [cust, ip, course, hist] = await Promise.all([
    booking?.customer_id ? one('users', `?id=eq.${enc(String(booking.customer_id))}&select=full_name,phone&limit=1`) : null,
    booking?.instructor_id ? one('instructor_profiles', `?id=eq.${enc(String(booking.instructor_id))}&select=user_id,vehicle_model,vehicle_plate&limit=1`) : null,
    booking?.course_id ? one('courses', `?id=eq.${enc(String(booking.course_id))}&select=name,category&limit=1`) : null,
    booking?.customer_id
      ? supabaseRest<any[]>('bookings', { query: `?customer_id=eq.${enc(String(booking.customer_id))}&select=id,status` }).catch(() => [] as any[])
      : Promise.resolve([] as any[]),
  ]);
  if (cust) { ctx.customer.name = String(cust.full_name || ''); ctx.customer.phone = fmtPhone(cust.phone); }
  if (course) { ctx.course.name = String(course.name || ''); if (!ctx.course.category) ctx.course.category = String(course.category || '').toUpperCase(); }
  if (ip) {
    ctx.instructor.vehicle = [ip.vehicle_model, ip.vehicle_plate].map((x: any) => String(x ?? '').trim()).filter(Boolean).join(' · ');
    if (ip.user_id) {
      const iu = await one('users', `?id=eq.${enc(String(ip.user_id))}&select=full_name,phone&limit=1`);
      if (iu) { ctx.instructor.name = String(iu.full_name || ctx.instructor.name); ctx.instructor.phone = fmtPhone(iu.phone); }
    }
  }
  const skip = new Set([String(booking?.id ?? ''), ...excludeIds.map(String)]);
  for (const b of hist || []) {
    if (skip.has(String(b.id))) continue;
    ctx.history.prior++;
    if (b.status === 'completed') ctx.history.completed++;
    else if (b.status === 'no_show') ctx.history.noShow++;
    else if (b.status === 'cancelled' || b.status === 'rejected') ctx.history.cancelled++;
  }
  return ctx;
}

function historyLine(h: AdminBookingContext['history']): string {
  if (!h.prior) return '🌱 Yangi mijoz — birinchi broni';
  const parts = [`${h.completed} tasi o‘tgan`];
  if (h.noShow) parts.push(`${h.noShow} tasida kelmagan`);
  if (h.cancelled) parts.push(`${h.cancelled} tasi bekor`);
  return `🔁 Oldin ${h.prior} marta bron qilgan · ${parts.join(', ')}`;
}

/**
 * Admin uchun to'liq matn (HTML). Bitta bron yoki paket (bir nechta bron).
 * `nowMs` — test uchun.
 */
export function adminNewBookingText(
  bookings: any[],
  ctx: AdminBookingContext,
  opts: { packagePrice?: number; listPrice?: number; nowMs?: number } = {},
): string {
  const first = bookings[0] ?? {};
  const isPkg = bookings.length > 1 || opts.packagePrice !== undefined;
  /* Avtomatik tasdiqlangan (admin_settings.booking_auto_confirm) — admin harakati shart emas */
  const auto = bookings.length > 0 && bookings.every((b) => String(b?.status) === 'confirmed');
  const totalMin = bookings.reduce((s, b) => s + (Number(b?.duration_minutes) || Math.round((Date.parse(b?.end_at) - Date.parse(b?.start_at)) / 60000) || 0), 0);
  const L: string[] = [];

  L.push(`🆕 <b>YANGI BRON</b>${isPkg ? ' · 5 soatlik paket' : ''} · Mini App${auto ? ' · ✅ tasdiqlangan' : ''}`);
  L.push('');
  L.push(`👤 <b>${escHtml(ctx.customer.name || 'Mijoz')}</b>`);
  if (ctx.customer.phone) L.push(`📞 ${escHtml(ctx.customer.phone)}`);
  L.push(historyLine(ctx.history));
  L.push('');

  const ins = ctx.instructor.name ? `<b>${escHtml(ctx.instructor.name)}</b>` : 'tanlanmagan';
  L.push(`👨‍🏫 Instruktor: ${ins}${ctx.instructor.phone ? ` · ${escHtml(ctx.instructor.phone)}` : ''}`);
  if (ctx.instructor.vehicle) L.push(`🚘 ${escHtml(ctx.instructor.vehicle)}`);

  const cat = ctx.course.category ? `${ctx.course.category} toifa` : (ctx.course.name || '');
  const dur = totalMin > 0 ? durText(totalMin) : '';
  const courseLine = [cat, dur, isPkg ? `${bookings.length} ta mashg‘ulot` : ''].filter(Boolean).join(' · ');
  if (courseLine) L.push(`📚 ${escHtml(courseLine)}`);

  if (isPkg) {
    L.push('📅 Mashg‘ulotlar:');
    bookings.forEach((b, i) => {
      const code = b?.pickup_code ? ` · <code>${escHtml(b.pickup_code)}</code>` : '';
      L.push(`   ${i + 1}) ${escHtml(whenRange(b?.start_at, b?.end_at))}${code}`);
    });
  } else {
    L.push(`📅 <b>${escHtml(whenRange(first.start_at || first.booking_date, first.end_at))}</b>`);
  }
  /* Dars yaqin bo'lsa — admin darhol ko'rsin */
  const startMs = Date.parse(first.start_at || first.booking_date);
  const leftMin = Number.isFinite(startMs) ? Math.round((startMs - (opts.nowMs ?? Date.now())) / 60000) : Infinity;
  if (leftMin < 180) L.push(`⚡ <b>Dars ${escHtml(untilText(startMs, opts.nowMs))}</b>${auto ? '' : ' — tezroq tasdiqlang'}`);
  else if (leftMin < 1440) L.push(`⏰ Dars ${escHtml(untilText(startMs, opts.nowMs))}`);

  const price = isPkg ? Number(opts.packagePrice ?? 0) : Number(first.price ?? 0);
  const money = fmtMoney(price);
  if (money) {
    const was = isPkg && Number(opts.listPrice) > price ? ` (odatda ${fmtMoney(opts.listPrice)})` : '';
    L.push(`💵 ${escHtml(money + was)}`);
  }
  /* Paketda izoh boshida avtomatik «5 soatlik paket · 1/2-mashg‘ulot» turadi — uni tashlab, faqat mijoz yozganini ko'rsatamiz */
  const note = String(first.customer_note || '').replace(/^5 soatlik paket · (?:\d+\/\d+-mashg‘ulot|bir kunda)(?: · )?/, '').trim();
  if (note) L.push(`💬 Izoh: ${escHtml(note.slice(0, 300))}`);
  if (!isPkg && first.pickup_code) L.push(`🎫 Bron kodi: <code>${escHtml(first.pickup_code)}</code>`);

  L.push('');
  L.push(auto
    ? '✅ <b>Avtomatik tasdiqlandi</b> — mijozga tasdiq va kassa kodi yuborildi. Kerak bo‘lsa admin panelda ko‘chiring yoki bekor qiling.'
    : '⏳ <b>Tasdiqlash kutilmoqda</b> — admin panelda tasdiqlang yoki rad eting.');
  const created = fmtWhen(first.created_at || new Date(opts.nowMs ?? Date.now()).toISOString());
  if (created) L.push(`🕒 Bron qilindi: ${escHtml(created)}`);
  return L.join('\n');
}

/**
 * Mini App'dan kelgan yangi bron (yoki paket) haqida adminlarga xabar.
 * Hech qachon xato otmaydi.
 */
export async function notifyAdminsNewBooking(
  bookings: any[],
  opts: { packagePrice?: number; listPrice?: number } = {},
): Promise<AdminSendResult> {
  try {
    const list = (bookings || []).filter(Boolean);
    if (!list.length) return { chats: 0, sent: 0, failed: 0, errors: [], skipped: 'bron yo‘q' };
    if (!adminBotToken()) return { chats: 0, sent: 0, failed: 0, errors: [], skipped: 'ADMIN_BOT_TOKEN sozlanmagan' };
    const ctx = await loadAdminContext(list[0], list.map((b) => String(b.id)));
    const text = adminNewBookingText(list, ctx, opts);
    return await notifyAdmins(text, { html: true, open: 'bookings/new', button: '🛡️ Admin panelda ochish', kind: 'booking_new' });
  } catch (e: any) {
    console.error('Yangi bron — admin xabari ketmadi:', e);
    return { chats: 0, sent: 0, failed: 1, errors: [String(e?.message || e)] };
  }
}

/* ======================================================================
   BRON YOPILDI / BEKOR QILINDI — adminga xabar
   Mijoz o'zi bekor qilsa, instruktor «kelmadi» desa yoki bron avtomatik
   yopilsa — administrator darhol biladi (vaqt bo'shadi yoki pul masalasi).
   ====================================================================== */
export type BookingCloseKind = 'customer_cancel' | 'instructor_no_show' | 'auto_late' | 'auto_paid';

const CLOSE_HEAD: Record<BookingCloseKind, string> = {
  customer_cancel: '🚫 <b>BRON BEKOR QILINDI</b> · mijoz o‘zi (Mini App)',
  instructor_no_show: '🙅 <b>MIJOZ KELMADI</b> · instruktor belgiladi',
  auto_late: '⏰ <b>BRON YOPILDI</b> · mijoz kelmadi (avtomatik)',
  auto_paid: '💰 <b>TO‘LANGAN BRON YOPILDI</b> · dars o‘tmadi (avtomatik)',
};
const CLOSE_TAIL: Record<BookingCloseKind, string> = {
  customer_cancel: 'ℹ️ Bu vaqt bo‘shadi — boshqa mijozga berish mumkin.',
  instructor_no_show: 'ℹ️ Xato bo‘lsa — admin panelda bronni qayta oching.',
  auto_late: 'ℹ️ Mijoz kelgan bo‘lsa — admin panelda bronni qayta oching.',
  auto_paid: '⚠️ Pul kassada. Mijoz bilan bog‘laning: pulni qaytarish yoki bronni qayta ochib, darsni o‘tkazish.',
};

export function adminBookingClosedText(booking: any, ctx: AdminBookingContext, kind: BookingCloseKind, reason?: string | null): string {
  const L: string[] = [CLOSE_HEAD[kind], ''];
  L.push(`👤 <b>${escHtml(ctx.customer.name || 'Mijoz')}</b>${ctx.customer.phone ? ` · ${escHtml(ctx.customer.phone)}` : ''}`);
  if (ctx.instructor.name) L.push(`👨‍🏫 Instruktor: ${escHtml(ctx.instructor.name)}${ctx.instructor.phone ? ` · ${escHtml(ctx.instructor.phone)}` : ''}`);
  const mins = Number(booking?.duration_minutes) || Math.round((Date.parse(booking?.end_at) - Date.parse(booking?.start_at)) / 60000) || 0;
  const line = [ctx.course.category ? `${ctx.course.category} toifa` : ctx.course.name, mins > 0 ? durText(mins) : ''].filter(Boolean).join(' · ');
  if (line) L.push(`📚 ${escHtml(line)}`);
  L.push(`📅 <b>${escHtml(whenRange(booking?.start_at || booking?.booking_date, booking?.end_at))}</b>`);
  if (Number(booking?.price) > 0) L.push(`💵 ${escHtml(fmtMoney(booking.price))}`);
  if (booking?.pickup_code) L.push(`🎫 Bron kodi: <code>${escHtml(booking.pickup_code)}</code>`);
  const why = String(reason ?? booking?.cancellation_reason ?? '').trim();
  if (why) L.push(`💬 Sabab: ${escHtml(why.slice(0, 300))}`);
  L.push('', CLOSE_TAIL[kind]);
  return L.join('\n');
}

/** Hech qachon xato otmaydi. */
export async function notifyAdminsBookingClosed(booking: any, kind: BookingCloseKind, reason?: string | null): Promise<AdminSendResult> {
  try {
    if (!booking) return { chats: 0, sent: 0, failed: 0, errors: [], skipped: 'bron yo‘q' };
    if (!adminBotToken()) return { chats: 0, sent: 0, failed: 0, errors: [], skipped: 'ADMIN_BOT_TOKEN sozlanmagan' };
    const ctx = await loadAdminContext(booking);
    return await notifyAdmins(adminBookingClosedText(booking, ctx, kind, reason), { html: true, open: 'bookings/all', button: '🛡️ Admin panelda ochish', kind: 'booking_closed' });
  } catch (e: any) {
    console.error('Bron yopildi — admin xabari ketmadi:', e);
    return { chats: 0, sent: 0, failed: 1, errors: [String(e?.message || e)] };
  }
}
