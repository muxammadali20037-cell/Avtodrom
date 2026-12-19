import crypto from 'node:crypto';

const BOT_API = 'https://api.telegram.org';

function botUrl(token: string, method: string) {
  return `${BOT_API}/bot${token}/${method}`;
}

export type TelegramWebAppUser = {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
  photo_url?: string;
};

/**
 * Telegram Mini App kirish ma'lumoti (initData) — imzosi tekshiriladi.
 * Muddat 24 soat: ilova ochiq turganda initData yangilanmaydi. Avval 1 soat edi —
 * instruktor ilovani ertalab ochib qo'ysa, bir soatdan keyin hamma so'rov
 * «initData expired» bo'lib qolardi (bronlar yuklanmas, tugagan dars «darsda» turardi,
 * chek ham urilmasdi). Imzo (HMAC) har doim tekshiriladi.
 */
export const INIT_DATA_MAX_AGE = 24 * 3600;
export function validateTelegramInitData(initData: string, botToken: string, maxAgeSeconds = INIT_DATA_MAX_AGE): TelegramWebAppUser {
  if (!initData || !botToken) throw new Error('Telegram authentication data is missing');
  const params = new URLSearchParams(initData);
  const receivedHash = params.get('hash');
  const authDate = Number(params.get('auth_date'));
  if (!receivedHash || !Number.isFinite(authDate)) throw new Error('Invalid Telegram initData');
  const age = Math.floor(Date.now() / 1000) - authDate;
  if (age < -60 || age > maxAgeSeconds) throw new Error('Telegram initData expired');
  params.delete('hash');
  const dataCheckString = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}=${value}`).join('\n');
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expectedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
  const a = Buffer.from(receivedHash, 'hex');
  const b = Buffer.from(expectedHash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new Error('Telegram initData signature is invalid');
  const rawUser = params.get('user');
  if (!rawUser) throw new Error('Telegram user is missing');
  const user = JSON.parse(rawUser) as TelegramWebAppUser;
  if (!user.id) throw new Error('Telegram user id is missing');
  return user;
}

/** Telegram'ning o'zi rad etgan javob (masalan «chat not found») — qayta urinilmaydi */
export class TelegramApiError extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/* Telegram butunlay javob bermayotgan bo'lsa, bitta so'rov ichida keyingi
   xabarlar 3 marta kutib o'tirmasin (Vercel funksiyasi 60 s da uziladi) */
let tgDownUntil = 0;

/**
 * Telegram'ga so'rov — tarmoq xatosiga chidamli (19.12). Vercel → api.telegram.org
 * ulanishi ba'zan uziladi («fetch failed»: ECONNRESET, 10 s ulanish kutishi) —
 * shunda instruktor boti javob bermay qolardi (14 kunda 8 marta), kunlik
 * jadval va bron xabarlari yo'qolardi. Endi har urinish vaqt bilan cheklangan va
 * 3 martagacha qayta yuboriladi (0,4 s / 1,2 s kutib). Telegram'ning o'zi rad
 * etsa (400/403) — darhol qaytadi; 429 (≤5 s) va 5xx — qayta urinadi.
 * Javob JSON'i o'zgarishsiz qaytadi (ok:false ham) — chaqiruvchi o'zi hal qiladi.
 */
export async function telegramFetchJson(token: string, method: string, init: () => RequestInit, opts: { timeoutMs?: number } = {}): Promise<any> {
  const quick = Date.now() < tgDownUntil;
  const TRIES = quick ? 1 : 3, WAIT = [400, 1200];
  const base = opts.timeoutMs || 8000;
  let last: unknown = null;
  for (let i = 0; i < TRIES; i++) {
    try {
      const response = await fetch(botUrl(token, method), { ...init(), signal: AbortSignal.timeout(quick ? 5000 : i === TRIES - 1 ? base * 1.5 : base) });
      const data = await response.json() as { ok: boolean; parameters?: { retry_after?: number } };
      const after = Number(data?.parameters?.retry_after) || 0;
      if (!data?.ok && i < TRIES - 1 && (response.status >= 500 || (response.status === 429 && after <= 5))) {
        last = data; await sleep(Math.max(WAIT[i], after * 1000)); continue;
      }
      tgDownUntil = 0;
      return data;
    } catch (e) {
      last = e;                                            // tarmoq: fetch failed / ECONNRESET / timeout
      if (i < TRIES - 1) await sleep(WAIT[i]);
    }
  }
  if (last instanceof Error || !last) {
    tgDownUntil = Date.now() + 30000;
    throw last instanceof Error ? last : new Error(`Telegram ${method}: javob yo‘q`);
  }
  return last;                                             // 5xx/429 javobi (ok:false)
}

async function telegramCall<T>(token: string, method: string, init: () => RequestInit, timeoutMs?: number): Promise<T> {
  const data = await telegramFetchJson(token, method, init, { timeoutMs }) as { ok: boolean; result?: T; description?: string };
  if (!data?.ok) throw new TelegramApiError(data?.description || `Telegram API error: ${method}`);
  return data.result as T;
}

export async function telegramApi<T>(token: string, method: string, body: Record<string, unknown>): Promise<T> {
  const json = JSON.stringify(body);
  return telegramCall<T>(token, method, () => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: json }));
}

/** Rasm (PNG) yuborish — multipart/form-data. caption ≤ 1024 belgi. */
export async function telegramSendPhoto(token: string, chatId: number, png: Uint8Array, opts: { caption?: string; parse_mode?: string; filename?: string } = {}) {
  const form = new FormData();
  form.append('chat_id', String(chatId));
  if (opts.caption) form.append('caption', opts.caption);
  if (opts.parse_mode) form.append('parse_mode', opts.parse_mode);
  form.append('photo', new Blob([new Uint8Array(png)], { type: 'image/png' }), opts.filename || 'jadval.png');
  return telegramCall<unknown>(token, 'sendPhoto', () => ({ method: 'POST', body: form }), 15000);
}

export async function sendMiniAppStart(token: string, chatId: number, miniAppUrl: string, role: 'customer' | 'instructor' | 'admin') {
  const config = {
    customer: {
      text: '🚗 TASH INDEX AVTODROM\n\nBron qilish, instruktor tanlash va darslaringizni boshqarish uchun ilovani oching.',
      button: '📱 Ilovani ochish',
    },
    instructor: {
      text: '👨‍🏫 AVTODROM INSTRUKTOR\n\nBronlar, mijozlar va dars jarayonini boshqarish uchun panelni oching.',
      button: '👨‍🏫 Instruktor panelini ochish',
    },
    admin: {
      text: '🛡️ AVTODROM ADMIN\n\nBronlar, instruktorlar, foydalanuvchilar, sharhlar va tizimni boshqaring.',
      button: '🛡️ Admin panelini ochish',
    },
  }[role];
  return telegramApi(token, 'sendMessage', {
    chat_id: chatId,
    text: config.text,
    reply_markup: { inline_keyboard: [[{ text: config.button, web_app: { url: miniAppUrl } }]] },
  });
}

export const sendCustomerStart = (token: string, chatId: number, miniAppUrl: string) => sendMiniAppStart(token, chatId, miniAppUrl, 'customer');
export const sendInstructorStart = (token: string, chatId: number, miniAppUrl: string) => sendMiniAppStart(token, chatId, miniAppUrl, 'instructor');
export const sendAdminStart = (token: string, chatId: number, miniAppUrl: string) => sendMiniAppStart(token, chatId, miniAppUrl, 'admin');

/** Shaxsiy chat id: musbat butun son. Telegram'siz mijozda (kassada yozilgan)
    telegram_id null — Number(null) = 0 bo'lib, «chat not found» xatosi chiqardi. */
export function tgUserChat(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** Foydalanuvchi holati (botni boshlamagan, bloklagan, o'chirilgan) — dastur xatosi emas */
export const isTelegramUserGone = (e: unknown) =>
  /chat not found|bot was blocked|user is deactivated|bot can't initiate|have no rights to send/i.test(String((e as any)?.message || e || ''));

export async function sendBookingNotification(token: string, chatId: number, text: string, miniAppUrl?: string, buttonText = '📱 Ilovani ochish') {
  const chat = tgUserChat(chatId);
  if (!token || chat === null) return null;
  try {
    return await telegramApi(token, 'sendMessage', {
      chat_id: chat,
      text,
      ...(miniAppUrl ? { reply_markup: { inline_keyboard: [[{ text: buttonText, web_app: { url: miniAppUrl } }]] } } : {}),
    });
  } catch (e) {
    if (isTelegramUserGone(e)) { console.warn(`Telegram ${chat}: ${(e as any)?.message || e}`); return null; }
    throw e;
  }
}

type Update = { update_id: number; message?: { chat: { id: number }; text?: string } };

export async function startTelegramPolling(token: string, miniAppUrl: string, role: 'customer' | 'instructor' | 'admin') {
  if (!token || !miniAppUrl) throw new Error(`${role} Telegram bot is not configured`);
  let offset = 0;
  console.log(`Telegram ${role} bot polling started`);
  while (true) {
    try {
      const updates = await telegramApi<Update[]>(token, 'getUpdates', { offset, timeout: 50, allowed_updates: ['message'] });
      for (const update of updates || []) {
        offset = update.update_id + 1;
        const message = update.message;
        if (!message?.text) continue;
        if (/^\/start(?:@\w+)?(?:\s.*)?$/i.test(message.text.trim())) {
          await sendMiniAppStart(token, message.chat.id, miniAppUrl, role);
        }
      }
    } catch (error) {
      console.error(`Telegram ${role} polling error:`, error);
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
}
