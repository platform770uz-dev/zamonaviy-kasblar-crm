// One bot for the families (owner, 2026-12-28): Tez aytish opens and writes through @SuperIntellektBot. Nothing of the
// students, the lessons or the results moves: only the door (Mini App data signed by @SuperIntellektBot is accepted) and
// the sender change. The switch is the row 'one_bot' of tez_aytish_settings: the moment it starts, an ISO time (owner,
// 2026-12-30: 6 January); without the row, or before that moment, everything is as before.
// A message that @SuperIntellektBot may not deliver (the person never pressed Start there) goes through @kidscast_bot.
export const LITE_TOKEN = (Deno.env.get('SIK_LITE_BOT_TOKEN') ?? '').trim();
export const LITE_BOT = 'SuperIntellektBot';
export const FAMILY_BOT = 'kidscast_bot';

let seen = { at: 0, from: NaN };
export async function oneBot(db: any): Promise<boolean> {
  if (!LITE_TOKEN) return false;
  if (Date.now() - seen.at > 15_000) {
    const { data, error } = await db.from('tez_aytish_settings').select('value').eq('key', 'one_bot').maybeSingle();
    if (!error) seen = { at: Date.now(), from: Date.parse(String(data?.value ?? '')) };
  }
  return Date.now() >= seen.from; // NaN: never
}
export const linkUrl = (code: string, one: boolean) => (one ? `https://t.me/${LITE_BOT}?start=tz_${code}` : `https://t.me/${FAMILY_BOT}?start=${code}`);

// 'sent', 'refused' (Telegram said no: nothing arrived), 'unknown' (no answer: it may have arrived)
async function post(token: string, chatId: number, text: string, markup: unknown): Promise<'sent' | 'refused' | 'unknown'> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true, ...(markup ? { reply_markup: markup } : {}) }),
    });
    const j: any = await res.json().catch(() => null);
    if (j?.ok) return 'sent';
    console.error('family send refused', res.status, String(j?.description ?? '').slice(0, 120));
    return j && res.status < 500 ? 'refused' : 'unknown';
  } catch (e) {
    console.error('family send error', e instanceof Error ? e.name : 'error');
    return 'unknown';
  }
}
// The trainer opened from @SuperIntellektBot carries ?si=1: the page then leads back to the bear.
const inside = (markup: any) => (markup?.inline_keyboard
  ? { ...markup, inline_keyboard: markup.inline_keyboard.map((r: any[]) => r.map((b) => (b.web_app ? { ...b, web_app: { url: `${b.web_app.url}&si=1` } } : b))) } : markup);
export async function sendFamily(familyToken: string, one: boolean, chatId: number, text: string, markup?: unknown): Promise<boolean> {
  if (one) {
    const r = await post(LITE_TOKEN, chatId, text, inside(markup));
    if (r !== 'refused') return r === 'sent'; // after no answer it is not repeated: it may have arrived
  }
  return !!familyToken && await post(familyToken, chatId, text, markup) === 'sent';
}
