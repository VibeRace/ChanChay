#!/usr/bin/env node
/**
 * Chạy trên máy ở nhà: đổi Garmin API key lấy token 24 giờ rồi gửi lên server của bạn.
 * Key không rời máy này. Chỉ xin token mới khi token trên server còn dưới 12 giờ,
 * nên chạy mỗi giờ vẫn an toàn với giới hạn xin token của Garmin.
 *
 * Cần: APP_URL, RELAY_SECRET. Key đọc từ GARMIN_API_KEY hoặc ~/.config/garmin/connect-personal-api-key
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const fail = (m) => { console.error(`${new Date().toISOString()} ${m}`); process.exit(1); };
const env = process.env;
// Đọc cấu hình từ ~/.config/running-lab/relay.env để launchd không phải chứa bí mật trong plist.
try {
  for (const l of readFileSync(env.RELAY_ENV || join(homedir(), '.config/running-lab/relay.env'), 'utf8').split('\n')) {
    const m = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(l);
    if (m) env[m[1]] ??= m[2];
  }
} catch { /* dùng biến môi trường */ }

const { APP_URL, RELAY_SECRET } = env;
if (!APP_URL || !RELAY_SECRET) fail('Thiếu APP_URL hoặc RELAY_SECRET');
const app = new URL(APP_URL);
if (app.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(app.hostname)) fail('APP_URL phải là https:// vì token được gửi qua đây');

const auth = { Authorization: `Bearer ${RELAY_SECRET}` };
const call = (path, init = {}) => fetch(new URL(path, app), { ...init, headers: { ...auth, ...init.headers }, signal: AbortSignal.timeout(30_000) });

try {
  const st = await call('/api/relay/status');
  if (!st.ok) fail(`Server từ chối relay (HTTP ${st.status}), kiểm tra RELAY_SECRET`);
  const left = (await st.json()).tokenExp * 1000 - Date.now();
  if (left > 12 * 3600_000 && !process.argv.includes('--force')) {
    console.log(`Token trên server còn ${(left / 3600_000).toFixed(1)} giờ, chưa cần làm mới.`);
    process.exit(0);
  }

  let key = env.GARMIN_API_KEY;
  if (!key) {
    try { key = readFileSync(join(homedir(), '.config/garmin/connect-personal-api-key'), 'utf8').trim(); }
    catch { fail('Không tìm thấy Garmin API key'); }
  }
  const base = env.GARMIN_BASE_URL || 'https://personal.connectapi.garmin.com';
  const r = await fetch(`${base}/personalapitoken-service/personal-api/personal-api-key/token`, {
    method: 'POST', headers: { Accept: '*/*', Authorization: `ApiKey ${key}` }, signal: AbortSignal.timeout(30_000),
  });
  if (!r.ok) fail(`Garmin không cấp token (HTTP ${r.status})${r.status === 401 ? ': key sai hoặc hết hạn' : ''}`);
  const up = await call('/api/relay/token', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: (await r.text()).trim() }),
  });
  if (!up.ok) fail(`Server không nhận token (HTTP ${up.status})`);
  console.log(`Đã gửi token mới, hết hạn lúc ${new Date((await up.json()).tokenExp * 1000).toLocaleString('vi-VN')}`);
} catch (e) { fail(e.cause?.message ?? e.message); }
