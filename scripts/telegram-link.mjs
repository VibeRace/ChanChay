/**
 * Đọc token của bot từ stdin, đợi chủ bot bấm Start, rồi in chat id ra stdout.
 * Dùng mã ngẫu nhiên để không nhận nhầm người lạ nhắn cho bot.
 */
import { randomBytes } from 'node:crypto';
import { text } from 'node:stream/consumers';

const token = (await text(process.stdin)).trim(), base = process.env.TELEGRAM_API ?? 'https://api.telegram.org';
const fail = (m) => { console.error(m); process.exit(1); };
if (!/^\d{5,}:[\w-]{30,}$/.test(token)) fail('Token không đúng dạng. Hãy chép nguyên dòng token mà @BotFather gửi.');
const call = async (method, q = {}) => {
  // Không in lỗi gốc vì URL có chứa token.
  const r = await fetch(`${base}/bot${token}/${method}?${new URLSearchParams(q)}`, { signal: AbortSignal.timeout(40_000) }).catch(() => fail('Không kết nối được với Telegram.'));
  const j = await r.json().catch(() => ({}));
  if (!j.ok) fail(r.status === 401 ? 'Telegram không nhận token này.' : `Telegram báo lỗi: ${j.description ?? r.status}`);
  return j.result;
};
const bot = await call('getMe'), code = randomBytes(6).toString('hex');
console.error(`\nMở liên kết này rồi bấm Start:\n\n  https://t.me/${bot.username}?start=${code}\n\nĐang đợi (tối đa 5 phút)…`);
let offset = 0;
for (const end = Date.now() + 300_000; Date.now() < end;) {
  for (const u of await call('getUpdates', { offset, timeout: 25, allowed_updates: '["message"]' })) {
    offset = u.update_id + 1;
    if (u.message?.chat.type === 'private' && u.message.text?.includes(code)) {
      await call('getUpdates', { offset, timeout: 0 });
      console.error('Đã nhận.');
      console.log(u.message.chat.id);
      process.exit(0);
    }
  }
}
fail('Hết thời gian đợi. Hãy chạy lại lệnh.');
