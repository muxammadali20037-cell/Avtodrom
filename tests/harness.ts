/**
 * SINOV MUHITI
 *
 * Haqiqiy Supabase o'rniga xotiradagi soxta baza. Bu:
 *   · testlarni tez qiladi (tarmoqqa chiqmaydi)
 *   · production ma'lumotiga tegmaydi
 *   · har testda toza holatdan boshlaydi
 *
 * Muhit o'zgaruvchilari HAR QANDAY importdan OLDIN o'rnatilishi shart —
 * modullar ularni yuklanish paytida o'qiydi.
 */

process.env.SUPABASE_URL = 'https://test.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
process.env.ADMIN_LOGIN = 'root';
process.env.ADMIN_PASSWORD = 'rootpass123';
process.env.ADMIN_SESSION_SECRET = 'test-session-secret';
process.env.TELEGRAM_WEBHOOK_SECRET = 'test-webhook-secret';
process.env.CRON_SECRET = 'test-cron-secret';
// Testlar ko'p marta kiradi — login cheklovi ularni to'smasin.
// Cheklovning o'zi alohida testda tekshiriladi.
process.env.LOGIN_RATE_MAX = '10000';
process.env.CUSTOMER_BOT_TOKEN = '1:customer';
process.env.INSTRUCTOR_BOT_TOKEN = '1:instructor';

/** Supabase (PostgREST) bir so'rovda 1000 qatordan ko'p qaytarmaydi */
const PGRST_MAX = 1000;

export interface FakeDb {
  [table: string]: any[];
}

export interface Harness {
  app: any;
  db: FakeDb;
  telegram: Array<{ chat: number; text: string; markup?: any; parse?: string; method?: string }>;
  /** Shu chat ID larga Telegram xato qaytaradi (masalan, 'Bad Request: chat not found'). */
  telegramFail: Map<number, string>;
  /** Telegram API'ga ketgan hamma chaqiruvlar (getWebhookInfo, setWebhook ham) */
  tgCalls: Array<{ method: string; body: any }>;
  /** Shu Telegram metodlari uchun javob (result) — masalan getWebhookInfo */
  tgResults: Map<string, any>;
  login(login: string, password: string): Promise<{ status: number; body: any; cookie: string }>;
  /** report: true — «Hisobot» maxsus paroli bilan ochilgan (X-Report-Token shu xodimniki) */
  call(method: string, url: string, opts?: { cookie?: string; payload?: any; report?: boolean; headers?: Record<string, string> }): Promise<{ status: number; body: any }>;
  /** Shu xodimning (cookie) maxsus parol tokeni — X-Report-Token uchun */
  reportToken(cookie: string): string;
  reset(): void;
}

function emptyDb(): FakeDb {
  return {
    users: [], staff: [], bookings: [], payments: [], courses: [],
    instructor_profiles: [], instructor_applications: [], cash_registers: [],
    admin_media: [], admin_settings: [], admin_audit_logs: [],
    attendance_verifications: [], booking_reminders: [], notifications: [],
    reviews: [], cashier_shifts: [], telegram_admins: [],
  };
}

/** Bitta shart: `v` qiymati `op.val` ga mosmi. */
function testCond(v: any, op: string, val: string): boolean {
  switch (op) {
    case 'eq':    return String(v) === val;
    case 'neq':   return String(v) !== val;
    case 'gte':   return new Date(v).getTime() >= new Date(val).getTime();
    case 'lte':   return new Date(v).getTime() <= new Date(val).getTime();
    case 'gt':    return new Date(v).getTime() >  new Date(val).getTime();
    case 'lt':    return new Date(v).getTime() <  new Date(val).getTime();
    case 'is':    return val === 'null' ? v == null : String(v) === val;
    case 'not': {
      // PostgREST: not.is.null, not.eq.x ...
      const [op2, ...rest] = val.split('.');
      return !testCond(v, op2, rest.join('.'));
    }
    case 'like': {
      const re = '^' + val.split(/[*%]/).map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$';
      return new RegExp(re, 's').test(String(v ?? ''));
    }
    case 'ilike': {
      // PostgREST kabi: * va % — istalgan belgilar, katta-kichik harf farqsiz
      const re = '^' + val.split(/[*%]/).map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$';
      return new RegExp(re, 'is').test(String(v ?? ''));
    }
    case 'in': {
      const list = val.replace(/^\(|\)$/g, '').split(',').map((x) => x.replace(/^"|"$/g, ''));
      return list.includes(String(v));
    }
    case 'cs': {
      const want = val.replace(/^\{|\}$/g, '').split(',');
      return Array.isArray(v) && want.every((w) => v.includes(w));
    }
    default: return true;
  }
}

/** `(a.eq.1,b.in.(x,y))` → ['a.eq.1', 'b.in.(x,y)'] — qavs ichidagi vergul bo'linmaydi. */
function splitOr(raw: string): string[] {
  const body = raw.replace(/^\(/, '').replace(/\)$/, '');
  const out: string[] = []; let depth = 0, cur = '';
  for (const ch of body) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/** PostgREST filtrlarini soddalashtirib qo'llaydi. */
function applyFilters(rows: any[], query: string): any[] {
  const qs = new URLSearchParams(query.startsWith('?') ? query.slice(1) : query);
  let out = [...rows];
  for (const [field, raw] of qs.entries()) {
    if (['select', 'order', 'limit', 'offset'].includes(field)) continue;
    if (field === 'or') {
      const conds = splitOr(String(raw)).map((c) => {
        const [f, op, ...rest] = c.split('.');
        return { f, op, val: rest.join('.').replace(/^"(.*)"$/, '$1') };
      });
      out = out.filter((r) => conds.some((c) => testCond(r[c.f], c.op, c.val)));
      continue;
    }
    const [op, ...rest] = String(raw).split('.');
    const val = decodeURIComponent(rest.join('.'));
    /* PostgREST JSON yo'li: value->>status */
    const jp = /^([a-z_]+)->>([a-z_]+)$/.exec(field);
    out = out.filter((r) => testCond(jp ? r[jp[1]]?.[jp[2]] : r[field], op, val));
  }
  /* PostgREST kabi tartiblash: order=col.desc[.nullslast],col2.asc */
  const order = qs.get('order');
  if (order) {
    const keys = order.split(',').map((o) => { const [col, dir = 'asc'] = o.split('.'); return { col, desc: dir === 'desc' }; });
    out.sort((a, b) => {
      for (const k of keys) {
        const x = a[k.col], y = b[k.col];
        if (x == null && y == null) continue;
        if (x == null) return 1;            // nullslast
        if (y == null) return -1;
        const c = String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0;
        if (c) return k.desc ? -c : c;
      }
      return 0;
    });
  }
  /* PostgREST kabi: offset, limit va SERVERNING 1000 qatorlik chegarasi
     (limit yozilmasa ham 1000 dan ortig'i kelmaydi — production'dagi kabi) */
  const offset = Math.max(0, Number(qs.get('offset') || 0));
  const limit = Number(qs.get('limit') || 0);
  const cap = Math.min(limit > 0 ? limit : PGRST_MAX, PGRST_MAX);
  return out.slice(offset, offset + cap);
}

const STRICT_COLS: Record<string, Set<string>> = {
  payments: new Set(['id', 'booking_id', 'customer_id', 'amount', 'currency', 'provider', 'provider_payment_id', 'status', 'paid_at',
    'created_at', 'method', 'receipt_code', 'receipt_printed_at', 'cashier_id', 'note', 'cash_amount', 'card_amount', 'shift_id', 'register_id',
    /* prod'da bor, sxema faylida yo'q: ochiq chek 4 xonali raqami; bekor qilish ma'lumoti */
    'short_code', 'refunded_at', 'refund_reason', 'refunded_by']),
};

export async function makeHarness(): Promise<Harness> {
  const db = emptyDb();
  const telegram: Array<{ chat: number; text: string; markup?: any; parse?: string; method?: string }> = [];
  const telegramFail = new Map<number, string>();
  const tgCalls: Array<{ method: string; body: any }> = [];
  const tgResults = new Map<string, any>();

  globalThis.fetch = (async (u: any, o: any = {}) => {
    const url = String(u);
    const method = String(o.method || 'GET').toUpperCase();
    /* Storage'ga rasm (ikkilik ma'lumot) ham yuboriladi — uni JSON deb o'qimaymiz */
    let body: any = null;
    if (typeof o.body === 'string') { try { body = JSON.parse(o.body); } catch { body = null; } }
    /* Rasm (sendPhoto) — multipart: chat_id va caption ni yozib qo'yamiz */
    if (typeof FormData !== 'undefined' && o.body instanceof FormData) {
      const f = o.body as FormData, js = (k: string) => { const v = f.get(k); try { return v == null ? undefined : JSON.parse(String(v)); } catch { return undefined; } };
      const media = js('media');
      const first = Array.isArray(media) ? media[0] : media;
      const files = [...f.values()].filter((v: any) => typeof v === 'object' && v && 'size' in v).length;
      body = {
        chat_id: Number(f.get('chat_id')), message_id: f.get('message_id') ? Number(f.get('message_id')) : undefined,
        text: String(f.get('caption') || first?.caption || ''), parse_mode: f.get('parse_mode') || first?.parse_mode || undefined,
        reply_markup: js('reply_markup'), media, photo: !!f.get('photo'), files,
      };
    }
    const H = new Map<string, string>();

    if (url.includes('api.telegram.org')) {
      const tgMethod = url.split('/').pop() || '';
      const bad = body?.chat_id !== undefined ? telegramFail.get(Number(body.chat_id)) : undefined;
      if (bad) return { ok: false, status: 400, text: async () => JSON.stringify({ ok: false, description: bad }), json: async () => ({ ok: false, description: bad }), headers: H } as any;
      if (body?.chat_id && !/^get/.test(tgMethod)) {
        telegram.push({ chat: Number(body.chat_id), text: String(body.text || ''), markup: body.reply_markup, parse: body.parse_mode, method: tgMethod });
      }
      tgCalls.push({ method: tgMethod, body });
      const preset = tgResults.get(tgMethod);
      const result = tgResults.has(tgMethod) ? (typeof preset === 'function' ? preset(body) : preset) : tgMethod === 'getMe' ? { username: 'avtodrom_admin_bot' } : tgMethod === 'getChat' ? { first_name: 'Chat', last_name: String(body?.chat_id ?? '') } : {};
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result }), json: async () => ({ ok: true, result }), headers: H } as any;
    }

    if (url.includes('/storage/v1/')) {
      // Bucket va yuklash — har doim muvaffaqiyatli
      const payload = url.includes('upload/sign') ? { token: 'test-token' } : { id: 'customer-media', file_size_limit: 209715200 };
      return { ok: true, status: 200, text: async () => JSON.stringify(payload), headers: H } as any;
    }

    /* Instruktor arizasi holati (RPC): instructor_applications dan */
    if (url.includes('/rest/v1/rpc/get_instructor_registration_status')) {
      const tgId = Number(body?.p_telegram_user_id);
      const a = (db.instructor_applications || []).find((x: any) => Number(x.telegram_user_id) === tgId);
      const out = a ? [{ status: a.status, first_name: a.first_name || '', last_name: a.last_name || '', rejection_reason: a.rejection_reason ?? null }] : [];
      return { ok: true, status: 200, text: async () => JSON.stringify(out), json: async () => out, headers: H } as any;
    }
    const m = /\/rest\/v1\/([a-z_]+)(\?.*)?$/.exec(url);
    if (!m) return { ok: true, status: 200, text: async () => '[]', json: async () => [], headers: H } as any;

    /* Supabase kabi: so'rovda "null" yoki "undefined" matni UUID
       o'rnida kelsa 400 qaytaramiz. Shunday bug qaytib kelsa,
       test darhol tushadi. */
    // eq.null yoki in.(...) ichida yakka null/undefined element
    if (/=eq\.(null|undefined)(&|$)/.test(url) || /=in\.\([^)]*(^|,)(null|undefined)(,|\))/.test(url)) {
      return { ok: false, status: 400, text: async () => JSON.stringify({
        message: 'invalid input syntax for type uuid: "null"' }), headers: H } as any;
    }

    const table = m[1];
    const query = m[2] || '';
    db[table] = db[table] || [];

    if (method === 'GET') {
      const all = applyFilters(db[table], query);

      /* PostgREST kabi `Range` sarlavhasini qo'llaymiz — sahifalash
         testlari haqiqiy xatti-harakatni tekshirsin. */
      const range = o.headers?.get?.('Range') || o.headers?.Range;
      let rows = all;
      let from = 0;
      if (range) {
        const [f, t] = String(range).split('-').map(Number);
        if (Number.isFinite(f) && Number.isFinite(t)) {
          from = f;
          rows = all.slice(f, t + 1);
        }
      }
      const last = rows.length ? from + rows.length - 1 : 0;
      H.set('content-range', `${from}-${last}/${all.length}`);
      return { ok: true, status: 200, text: async () => JSON.stringify(rows), headers: H } as any;
    }

    /* Haqiqiy bazadagi ustunlar (supabase/migrations/00000000000000_current_schema.sql):
       yo'q ustunga yozish production'da «Could not find the 'x' column» (400) beradi —
       testda ham shunday bo'lsin (10.12: chekni bekor qilish updated_at sabab ishlamagan). */
    if ((method === 'POST' || method === 'PATCH') && STRICT_COLS[table] && body) {
      const bad = (Array.isArray(body) ? body : [body]).flatMap((it: any) => Object.keys(it || {})).find((k) => !STRICT_COLS[table].has(k));
      if (bad) return { ok: false, status: 400, text: async () => JSON.stringify({ code: 'PGRST204', message: `Could not find the '${bad}' column of '${table}' in the schema cache` }), headers: H } as any;
    }

    /* prod: payments_refund_check — 'refunded' holatida sabab va vaqt bo'lishi shart (10.12) */
    if (method === 'PATCH' && table === 'payments' && body?.status === 'refunded' && (!body.refunded_at || !body.refund_reason)) {
      return { ok: false, status: 400, text: async () => JSON.stringify({ code: '23514', message: 'new row for relation "payments" violates check constraint "payments_refund_check"' }), headers: H } as any;
    }

    if (method === 'POST') {
      const items = Array.isArray(body) ? body : [body];
      /* Upsert: ?on_conflict=col + Prefer: resolution=merge-duplicates — mavjud qator yangilanadi */
      const conflict = /[?&]on_conflict=([a-z_]+)/.exec(query)?.[1];
      const prefer = String(o.headers?.get?.('Prefer') || o.headers?.Prefer || o.headers?.prefer || '');
      if (conflict && /merge-duplicates/.test(prefer)) {
        const out = items.map((it: any) => {
          const ex = db[table].find((r: any) => String(r[conflict]) === String(it[conflict]));
          if (ex) { Object.assign(ex, it); return ex; }
          const now = new Date().toISOString();
          const row = { id: it.id ?? `${table}-${db[table].length + 1}`, created_at: now, updated_at: now, ...it };
          db[table].push(row);
          return row;
        });
        return { ok: true, status: 201, text: async () => JSON.stringify(out), headers: H } as any;
      }
      const created = items.map((it: any) => {
        const now = new Date().toISOString();
        const row = { id: it.id ?? `${table}-${db[table].length + 1}`, created_at: now, updated_at: now, ...it };
        db[table].push(row);
        return row;
      });
      return { ok: true, status: 201, text: async () => JSON.stringify(created), headers: H } as any;
    }

    if (method === 'PATCH') {
      const target = applyFilters(db[table], query);
      /* Bazadagi UNIQUE cheklovlar: users.phone va users.telegram_id.
         Busiz "raqam band" holatini sinab bo'lmasdi. */
      if (table === 'users' && body) {
        for (const col of ['phone', 'telegram_id']) {
          if (body[col] === undefined || body[col] === null) continue;
          const clash = db.users.find((r) => !target.includes(r) && String(r[col]) === String(body[col]));
          if (clash) {
            return { ok: false, status: 409, text: async () => JSON.stringify({
              code: '23505', message: `duplicate key value violates unique constraint "users_${col}_key"` }), headers: H } as any;
          }
        }
      }
      target.forEach((r) => Object.assign(r, body));
      return { ok: true, status: 200, text: async () => JSON.stringify(target), headers: H } as any;
    }

    if (method === 'DELETE') {
      const target = applyFilters(db[table], query);
      db[table] = db[table].filter((r) => !target.includes(r));
      return { ok: true, status: 200, text: async () => JSON.stringify(target), headers: H } as any;
    }

    return { ok: true, status: 200, text: async () => '[]', headers: H } as any;
  }) as any;

  const { app } = await import('../backend/src/app.js');
  await app.ready();

  const login = async (l: string, p: string) => {
    const r = await app.inject({ method: 'POST', url: '/api/admin/login', payload: { login: l, password: p } });
    const sc = r.headers['set-cookie'];
    const arr = Array.isArray(sc) ? sc : (sc ? [sc] : []);
    let body: any = {};
    try { body = JSON.parse(r.payload); } catch { /* bo'sh */ }
    return { status: r.statusCode, body, cookie: arr.map((c: any) => String(c).split(';')[0]).join('; ') };
  };

  /* Maxsus parol tokeni — xuddi /api/admin/price-unlock bergandek (bazaga yozmaydi) */
  const { peekStaff } = await import('../backend/src/admin-password-routes.js');
  const { makePriceToken } = await import('../backend/src/shift-routes.js');
  const reportToken = (cookie: string) => {
    const me: any = peekStaff({ headers: { cookie } });
    return me ? makePriceToken(me).token : '';
  };

  const call = async (method: string, url: string, opts: any = {}) => {
    const r = await app.inject({
      method, url,
      headers: {
        ...(opts.cookie ? { cookie: opts.cookie } : {}),
        ...(opts.report && opts.cookie ? { 'x-report-token': reportToken(opts.cookie) } : {}),
        ...(opts.headers || {}),
      },
      payload: opts.payload,
    });
    let body: any = {};
    try { body = JSON.parse(r.payload); } catch { body = r.payload; }
    return { status: r.statusCode, body };
  };

  return {
    app, db, telegram, telegramFail, tgCalls, tgResults, login, call, reportToken,
    reset() {
      for (const k of Object.keys(db)) db[k] = [];
      telegram.length = 0;
      telegramFail.clear();
      tgCalls.length = 0;
      tgResults.clear();
    },
  };
}
