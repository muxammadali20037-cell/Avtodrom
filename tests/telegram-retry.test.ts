import { afterEach, describe, expect, it, vi } from 'vitest';

/* 19.12: Vercel → api.telegram.org ulanishi ba'zan uziladi («fetch failed»).
   Instruktor botining javobi yo'qolmasligi uchun so'rov qayta yuboriladi. */

const ok = (result: unknown = { message_id: 1 }) => new Response(JSON.stringify({ ok: true, result }), { status: 200 });
const tgErr = (status: number, description: string, extra: Record<string, unknown> = {}) =>
  new Response(JSON.stringify({ ok: false, error_code: status, description, ...extra }), { status });
const netErr = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }) });

async function load() {
  vi.resetModules();
  return import('../backend/src/telegram.js');
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('Telegram so‘rovi — qayta urinish', () => {
  it('tarmoq xatosidan keyin qayta yuboradi va javob qaytadi', async () => {
    const { telegramApi } = await load();
    const f = vi.fn().mockRejectedValueOnce(netErr()).mockResolvedValueOnce(ok({ message_id: 7 }));
    vi.stubGlobal('fetch', f);
    const r = await telegramApi<any>('T', 'sendMessage', { chat_id: 1, text: 'salom' });
    expect(r.message_id).toBe(7);
    expect(f).toHaveBeenCalledTimes(2);
    /* ikkinchi urinishda ham xuddi shu matn yuboriladi */
    expect(JSON.parse(f.mock.calls[1][1].body)).toEqual({ chat_id: 1, text: 'salom' });
  });

  it('Telegram rad etsa (400) — qayta urinmaydi, xato matni saqlanadi', async () => {
    const { telegramApi } = await load();
    const f = vi.fn().mockResolvedValue(tgErr(400, 'Bad Request: chat not found'));
    vi.stubGlobal('fetch', f);
    await expect(telegramApi('T', 'sendMessage', { chat_id: 1, text: 'x' })).rejects.toThrow('chat not found');
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('5xx bo‘lsa qayta urinadi', async () => {
    const { telegramApi } = await load();
    const f = vi.fn().mockResolvedValueOnce(tgErr(502, 'Bad Gateway')).mockResolvedValueOnce(ok());
    vi.stubGlobal('fetch', f);
    await expect(telegramApi('T', 'sendMessage', { chat_id: 1, text: 'x' })).resolves.toBeTruthy();
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('rasm (sendPhoto) ham qayta yuboriladi', async () => {
    const { telegramSendPhoto } = await load();
    const f = vi.fn().mockRejectedValueOnce(netErr()).mockResolvedValueOnce(ok());
    vi.stubGlobal('fetch', f);
    await telegramSendPhoto('T', 5, new Uint8Array([1, 2, 3]), { caption: 'jadval' });
    expect(f).toHaveBeenCalledTimes(2);
    expect(f.mock.calls[1][1].body).toBeInstanceOf(FormData);
  });

  it('3 marta ham bo‘lmasa — xato; keyingi xabar uzoq kutmaydi (1 urinish)', async () => {
    const { telegramApi } = await load();
    const f = vi.fn().mockRejectedValue(netErr());
    vi.stubGlobal('fetch', f);
    await expect(telegramApi('T', 'sendMessage', { chat_id: 1, text: 'x' })).rejects.toThrow('fetch failed');
    expect(f).toHaveBeenCalledTimes(3);
    f.mockClear();
    await expect(telegramApi('T', 'sendMessage', { chat_id: 1, text: 'y' })).rejects.toThrow('fetch failed');
    expect(f).toHaveBeenCalledTimes(1);
    /* Telegram qaytsa — yana odatdagidek */
    f.mockReset(); f.mockResolvedValueOnce(ok());
    await expect(telegramApi('T', 'sendMessage', { chat_id: 1, text: 'z' })).resolves.toBeTruthy();
    f.mockReset(); f.mockRejectedValueOnce(netErr()).mockResolvedValueOnce(ok());
    await expect(telegramApi('T', 'sendMessage', { chat_id: 1, text: 'w' })).resolves.toBeTruthy();
    expect(f).toHaveBeenCalledTimes(2);
  });
});
