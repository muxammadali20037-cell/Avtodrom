import { afterEach, describe, expect, it, vi } from 'vitest';
import { isTelegramUserGone, sendBookingNotification, tgUserChat } from '../backend/src/telegram.js';

/* Kassada yozilgan mijozda telegram_id yo'q — Number(null) = 0 bo'lib,
   har dars yopilganda Telegram'ga chat_id=0 ketardi («chat not found»). */
describe('Telegram shaxsiy chat id', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('faqat musbat butun son chat hisoblanadi', () => {
    expect(tgUserChat(null)).toBeNull();
    expect(tgUserChat(undefined)).toBeNull();
    expect(tgUserChat('')).toBeNull();
    expect(tgUserChat(0)).toBeNull();
    expect(tgUserChat(-1001234)).toBeNull();
    expect(tgUserChat('abc')).toBeNull();
    expect(tgUserChat(12.5)).toBeNull();
    expect(tgUserChat(880001)).toBe(880001);
    expect(tgUserChat('6140529649')).toBe(6140529649);
  });

  it('telegram_id yo‘q mijozga Telegram so‘rovi umuman ketmaydi', async () => {
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    expect(await sendBookingNotification('1:x', Number(null), 'salom')).toBeNull();
    expect(await sendBookingNotification('1:x', 0, 'salom')).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });

  it('botni boshlamagan yoki bloklagan foydalanuvchi — xato emas, ogohlantirish', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: false, description: 'Bad Request: chat not found' }))));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(sendBookingNotification('1:x', 777, 'salom')).resolves.toBeNull();
    expect(warn).toHaveBeenCalledOnce();
    expect(isTelegramUserGone(new Error('Forbidden: bot was blocked by the user'))).toBe(true);
  });

  it('boshqa Telegram xatosi avvalgidek tashqariga chiqadi', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: false, description: 'Bad Request: message is too long' }))));
    await expect(sendBookingNotification('1:x', 777, 'salom')).rejects.toThrow(/too long/);
  });

  it('haqiqiy mijozga xabar ketadi', async () => {
    const f = vi.fn(async (_u: any, o: any) => new Response(JSON.stringify({ ok: true, result: { message_id: 5, chat: JSON.parse(o.body).chat_id } })));
    vi.stubGlobal('fetch', f);
    const r: any = await sendBookingNotification('1:x', 777, 'salom', 'https://x.uz', 'Ochish');
    expect(r.message_id).toBe(5);
    expect(JSON.parse((f.mock.calls[0] as any)[1].body).chat_id).toBe(777);
  });
});
