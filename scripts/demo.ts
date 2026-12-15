/** Chạy máy chủ Rust (bản debug) với Garmin giả lập. Dùng cơ sở dữ liệu riêng, không đụng dữ liệu thật. */
import { spawn, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { MOCK_KEY, startMock } from './mock-garmin.ts';

const root = join(import.meta.dirname, '..');
const which = spawnSync('rustup', ['which', 'cargo'], { encoding: 'utf8' });
const cargo = which.status === 0 ? which.stdout.trim() : 'cargo';
const env = { ...process.env, PATH: `${dirname(cargo)}:${process.env.PATH}` };
if (spawnSync(cargo, ['build', '-q', '-p', 'runlab-server'], { cwd: root, env, stdio: 'inherit' }).status !== 0) process.exit(1);

const mock = await startMock();
console.log('DEMO với dữ liệu giả lập: http://localhost:8787, mật khẩu demo-password');
const server = spawn(join(root, 'target/debug/runlab-server'), [], {
  cwd: root, stdio: 'inherit',
  env: {
    ...env, APP_PASSWORD: 'demo-password', SESSION_SECRET: 'demo'.repeat(10), RELAY_SECRET: '', GARMIN_API_KEY: MOCK_KEY,
    GARMIN_BASE_URL: mock.url, SYNC_DELAY_MS: '0', COOKIE_SECURE: '0', BACKFILL_FROM: '', DB_PATH: 'data/demo.db', HOST: '127.0.0.1', PORT: '8787', TRUST_PROXY: '0',
    TELEGRAM_BOT_TOKEN: '', TELEGRAM_CHAT_ID: '',
  },
});
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => server.kill(sig));
server.on('exit', (code) => { mock.close(); process.exit(code ?? 0); });
