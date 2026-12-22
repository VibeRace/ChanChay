/**
 * Kiểm thử máy chủ Rust (crates/server) từ bên ngoài, qua HTTP: chạy chương trình thật với Garmin, Telegram
 * và Open-Meteo giả. Chương trình được build (bản debug) ngay trước khi chạy.
 * Đồng hồ giả và lệnh chạy ngay việc nền (/api/_test/run) chỉ có ở bản debug.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { parseFit, unzipFit } from '../public/js/fit.js';
import { MOCK_KEY, startMock, zip } from '../scripts/mock-garmin.ts';
import { buildFit } from './fit-builder.ts';

const BIN = join(import.meta.dirname, '../target/debug/runlab-server');
const SECRET = 's'.repeat(32), RELAY = 'r'.repeat(32), PASS = 'correct-horse';
const H = 3600_000;

// ---------- Mạng giả: Telegram, Open-Meteo, và Garmin (chuyển tiếp tới mock, có thể chèn lỗi) ----------
// Build bản debug trước khi chạy (vài giây nếu không có gì đổi). cargo của rustup có thể không nằm trên PATH.
before(() => {
  const which = spawnSync('rustup', ['which', 'cargo'], { encoding: 'utf8' });
  const cargo = which.status === 0 ? which.stdout.trim() : 'cargo';
  const env = { ...process.env, PATH: `${dirname(cargo)}:${process.env.PATH}` };
  const r = spawnSync(cargo, ['build', '-q', '-p', 'runlab-server'], { cwd: join(import.meta.dirname, '..'), env, stdio: 'inherit' });
  assert.equal(r.status, 0, 'Không build được crates/server');
});

let mock: Awaited<ReturnType<typeof startMock>>, netServer: Server, netUrl = '';
const net = {
  calls: [] as { method: string; body: any }[],
  telegramStatus: 200,
  /** Trả lỗi cho các đường dẫn Garmin khớp mẫu. */
  fault: null as null | { match: RegExp; status: number; headers?: Record<string, string> },
  tokenAsks: 0,
  weatherCalls: [] as string[],
};
before(async () => {
  mock = await startMock();
  netServer = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks), url = req.url!;
    const json = (o: unknown, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (url.startsWith('/bot')) {
      const method = url.split('/').at(-1)!.split('?')[0]!;
      net.calls.push({ method, body: JSON.parse(body.toString() || '{}') });
      return json(net.telegramStatus === 200 ? { ok: true, result: method === 'getUpdates' ? [] : { message_id: 7 } } : { ok: false, description: 'lỗi giả' }, net.telegramStatus);
    }
    if (url.startsWith('/v1/search')) return json({ results: [{ name: 'Hà Đông', admin1: 'Hà Nội', latitude: 20.97123, longitude: 105.77654 }] });
    if (url.startsWith('/v1/archive') || (url.startsWith('/v1/forecast') && url.includes('start_date'))) {
      // Thời tiết theo giờ cho một khoảng ngày: 30°C/24°C ban ngày, 22°C/18°C ban đêm.
      const q = new URL(url, 'http://x').searchParams, time: string[] = [];
      net.weatherCalls.push(`${url.split('?')[0]} ${q.get('start_date')}..${q.get('end_date')}`);
      for (let d = q.get('start_date')!; d <= q.get('end_date')!; d = new Date(Date.parse(d) + 864e5).toISOString().slice(0, 10)) for (let h = 0; h < 24; h++) time.push(`${d}T${String(h).padStart(2, '0')}:00`);
      const day = (t: string) => { const h = Number(t.slice(11, 13)); return h >= 8 && h < 18; };
      return json({ hourly: { time, temperature_2m: time.map((t) => (day(t) ? 30 : 22)), dew_point_2m: time.map((t) => (day(t) ? 24 : 18)) } });
    }
    if (url.startsWith('/v1/forecast')) {
      const time = Array.from({ length: 24 }, (_, h) => `2026-12-16T${String(h).padStart(2, '0')}:00`);
      return json({ hourly: { time, apparent_temperature: time.map((_, h) => 20 + (h > 12 ? 13 : 0)), relative_humidity_2m: time.map(() => 80), precipitation_probability: time.map(() => 10) } });
    }
    if (url.startsWith('/garmin/')) {
      const path = url.slice('/garmin'.length);
      if (path.includes('/token')) net.tokenAsks++;
      if (net.fault && net.fault.match.test(path)) { res.writeHead(net.fault.status, net.fault.headers ?? {}); return res.end(); }
      const r = await fetch(mock.url + path, { method: req.method, headers: { authorization: String(req.headers.authorization ?? ''), accept: String(req.headers.accept ?? '*/*') } });
      res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') ?? 'application/octet-stream' });
      return res.end(Buffer.from(await r.arrayBuffer()));
    }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((ok) => netServer.listen(0, '127.0.0.1', ok));
  netUrl = `http://127.0.0.1:${(netServer.address() as AddressInfo).port}`;
});
after(() => { mock.close(); netServer.close(); });

// ---------- Chạy máy chủ ----------
const running: ChildProcess[] = [], dirs: string[] = [];
after(() => { for (const p of running) p.kill(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

async function freePort() {
  const s = createServer();
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  const port = (s.address() as AddressInfo).port;
  await new Promise((ok) => s.close(ok));
  return port;
}

async function start(extra: Record<string, string> = {}) {
  assert.ok(existsSync(BIN), 'Chưa build: cargo build -p runlab-server');
  const dir = mkdtempSync(join(tmpdir(), 'rl-rust-')), port = await freePort(), nowFile = join(dir, 'now');
  dirs.push(dir);
  net.calls = []; net.telegramStatus = 200; net.fault = null; net.tokenAsks = 0; net.weatherCalls = [];
  const env = {
    PATH: process.env.PATH!, APP_PASSWORD: PASS, SESSION_SECRET: SECRET, RELAY_SECRET: RELAY,
    GARMIN_BASE_URL: `${netUrl}/garmin`, SYNC_DELAY_MS: '0', DB_PATH: join(dir, 'running.db'), HOST: '127.0.0.1', PORT: String(port),
    AUTO_SYNC: '0', RUNLAB_TEST: '1', RUNLAB_FAKE_NOW_FILE: nowFile, TELEGRAM_API: netUrl, METEO_API: netUrl, GEOCODE_API: netUrl, ARCHIVE_API: netUrl,
    ...extra,
  };
  const p = spawn(BIN, [], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let log = '';
  p.stderr!.on('data', (d) => { log += d; });
  running.push(p);
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${url}/api/healthz`)).ok) break; } catch { /* chưa lên */ }
    if (i > 100 || p.exitCode !== null) assert.fail(`Máy chủ không chạy: ${log}`);
    await new Promise((r) => setTimeout(r, 50));
  }
  const db = new DatabaseSync(env.DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000');
  const req = (path: string, init: RequestInit & { json?: unknown } = {}) => fetch(url + path, {
    ...init, headers: { ...(init.json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(init.headers as any) },
    body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
  });
  const login = async () => ({ Cookie: (await req('/api/login', { method: 'POST', json: { password: PASS } })).headers.get('set-cookie')!.split(';')[0]! });
  const run = async (job: string, extra: object = {}) => (await req('/api/_test/run', { method: 'POST', json: { job, ...extra } })).json() as Promise<{ sent?: boolean; error?: string }>;
  const setNow = (t: Date | number | null) => (t === null ? rmSync(nowFile, { force: true }) : writeFileSync(nowFile, String(+t)));
  const meta = (k: string) => (db.prepare('SELECT v FROM meta WHERE k = ?').get(k) as any)?.v ?? null;
  const setMeta = (k: string, v: string) => db.prepare('INSERT INTO meta(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v);
  const sync = async (force = false) => (await req(`/api/sync${force ? '?force=1' : ''}`, { method: 'POST', headers: await login() })).json() as Promise<any>;
  return { url, req, login, run, setNow, db, meta, setMeta, sync, dir, proc: p, log: () => log };
}
const at = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00+07:00`);
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());

// ---------- Kiểm thử ----------

test('không có cấu hình bảo mật thì không chạy', async () => {
  for (const env of [{}, { APP_PASSWORD: PASS, SESSION_SECRET: 'short' }]) {
    const p = spawn(BIN, [], { env: { PATH: process.env.PATH!, ...env }, stdio: 'ignore' });
    const code = await new Promise((ok) => p.on('exit', ok));
    assert.equal(code, 1);
  }
});

test('giao diện: JS/CSS theo mã nội dung, header bảo mật, không lộ _headers', async () => {
  const s = await start();
  const home = await s.req('/');
  const html = await home.text();
  assert.equal(home.headers.get('cache-control'), 'private, no-cache');
  assert.match(home.headers.get('content-security-policy')!, /default-src 'none'/);
  assert.equal(home.headers.get('x-frame-options'), 'DENY');
  const js = html.match(/src="(\/v\/[0-9a-f]{12}\/js\/app\.js)"/)![1]!;
  assert.match(html, /href="\/v\/[0-9a-f]{12}\/app\.css"/);
  assert.match(html, /href="\/v\/[0-9a-f]{12}\/js\/icons\.js"/);
  assert.match(html, /href="\/v\/[0-9a-f]{12}\/js\/ready\.js"/);
  assert.match(html, /href="\/v\/[0-9a-f]{12}\/js\/share\.js"/);
  const r = await s.req(js);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.match(r.headers.get('content-type')!, /javascript/);
  assert.equal((await s.req('/sw.js')).status, 200);
  assert.equal((await s.req('/_headers')).status, 404);
  assert.equal((await s.req(js.replace('js/app.js', '_headers'))).status, 404);
  assert.equal((await s.req('/index.html', { redirect: 'manual' })).status, 302);
  assert.equal((await s.req('/khong-co')).status, 404);
});

test('mọi API dữ liệu đều cần đăng nhập; healthz thì không', async () => {
  const s = await start();
  for (const [m, p] of [['GET', '/api/data'], ['GET', '/api/sync'], ['POST', '/api/sync'], ['POST', '/api/backfill'], ['GET', '/api/activities/1/file'], ['PUT', '/api/prefs'], ['POST', '/api/brief']]) {
    assert.equal((await s.req(p!, { method: m, json: m === 'GET' ? undefined : {} })).status, 401, p);
  }
  const forged = `rl_session=${Math.floor(Date.now() / 1000) + 999}.${'0'.repeat(64)}`;
  assert.equal((await s.req('/api/data', { headers: { Cookie: forged } })).status, 401);
  const h = await s.req('/api/healthz');
  assert.deepEqual([h.status, await h.json()], [200, { ok: true }]);
});

test('đăng nhập, khóa sau 8 lần sai; phiên do bản Node tạo vẫn dùng được', async () => {
  const s = await start();
  const ok = await s.req('/api/login', { method: 'POST', json: { password: PASS } });
  const cookie = ok.headers.get('set-cookie')!;
  assert.match(cookie, /HttpOnly; Secure; SameSite=Strict/i);
  assert.equal((await s.req('/api/data', { headers: { Cookie: cookie.split(';')[0]! } })).status, 200);
  // Cookie theo đúng công thức của máy chủ Node trước đây: đổi máy chủ không ai bị đăng xuất.
  const exp = String(Math.floor(Date.now() / 1000) + 3600);
  const sig = createHmac('sha256', `${SECRET}\0${PASS}`).update(`session:${exp}`).digest('hex');
  assert.equal((await s.req('/api/data', { headers: { Cookie: `rl_session=${exp}.${sig}` } })).status, 200);
  for (let i = 0; i < 8; i++) assert.equal((await s.req('/api/login', { method: 'POST', json: { password: 'x' } })).status, 401);
  assert.equal((await s.req('/api/login', { method: 'POST', json: { password: PASS } })).status, 429);
  const out = await s.req('/api/logout', { method: 'POST', headers: { Cookie: cookie.split(';')[0]! } });
  assert.match(out.headers.get('set-cookie')!, /rl_session=; Max-Age=0/);
});

test('yêu cầu ghi từ trang khác bị từ chối', async () => {
  const s = await start(), h = await s.login();
  const r = await s.req('/api/plan/pause', { method: 'POST', json: {}, headers: { ...h, Origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
  const sfs = await s.req('/api/plan/pause', { method: 'POST', json: {}, headers: { ...h, 'Sec-Fetch-Site': 'cross-site' } });
  assert.equal(sfs.status, 403);
  const badJson = await s.req('/api/prefs', { method: 'PUT', body: '{bad', headers: { ...h, 'Content-Type': 'application/json' } });
  assert.equal(badJson.status, 400);
  const same = await s.req('/api/plan/pause', { method: 'POST', json: {}, headers: { ...h, Origin: s.url } });
  assert.equal(same.status, 400, 'cùng trang thì qua, và báo chưa có giáo án');
});

test('relay: cần đúng khóa, từ chối token hết hạn, rồi đồng bộ được', async () => {
  const s = await start({ BACKFILL_FROM: '2026-01-01' });
  assert.match((await s.sync()).error, /relay/);
  const jwt = (exp: number) => `x.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.mock`;
  const good = jwt(Date.now() / 1000 + 5000), h = { Authorization: `Bearer ${RELAY}` };
  assert.equal((await s.req('/api/relay/token', { method: 'POST', json: { token: good } })).status, 401);
  assert.equal((await s.req('/api/relay/token', { method: 'POST', json: { token: jwt(1000) }, headers: h })).status, 400);
  assert.equal((await s.req('/api/relay/token', { method: 'POST', json: { token: good }, headers: h })).status, 200);
  assert.ok((await (await s.req('/api/relay/status', { headers: h })).json()).tokenExp > Date.now() / 1000);
  const r = await s.sync();
  assert.equal(r.error, null); assert.equal(r.done, 12);
});

test('đồng bộ đầy đủ; chạy lại không nhân đôi; dòng đã xóa trên Garmin biến mất; dữ liệu đúng dạng', async () => {
  const s = await start({ GARMIN_API_KEY: MOCK_KEY });
  const drain = async (force = false) => { for (let i = 0; i < 99; i++) { const r = await s.sync(force && i === 0); assert.equal(r.error, null); if (!r.pending) return; } assert.fail('không xong'); };
  await drain();
  const count = () => (s.db.prepare('SELECT count(*) n FROM activities').get() as any).n;
  const n = count();
  assert.ok(n > 400);
  const d = s.db.prepare('SELECT * FROM daily WHERE day = ?').get(today()) as any;
  assert.ok(d.hrv && d.sleep_s && d.rhr, 'các nguồn gộp vào cùng một dòng ngày');
  s.db.prepare('INSERT INTO activities(id, day, start_local) VALUES(5, ?, ?)').run(today(), 'x');
  await drain(true);
  assert.equal(count(), n);
  const data = await (await s.req('/api/data', { headers: await s.login() })).json();
  assert.equal(data.activities.rows.length, n);
  assert.ok(!data.activities.cols.includes('hr_tries'));
  assert.equal(data.today, today());
  assert.equal(data.demo, true); assert.equal(data.telegram, false);
  assert.deepEqual(data.prefs, { brief: 6, weightFloor: null, place: null, hrMax: null, hrRest: null });
  assert.equal(data.health.problem, null);
  assert.ok(data.zones.length > 0);
});

test('429 thì dừng và đợi, không tính là lỗi của việc', async () => {
  const s = await start({ GARMIN_API_KEY: MOCK_KEY });
  net.fault = { match: /^(?!.*\/token)/, status: 429, headers: { 'retry-after': '120' } };
  assert.match((await s.sync()).error, /429/);
  assert.match((await s.sync()).error, /chậm lại/);
  assert.equal((s.db.prepare('SELECT max(attempts) n FROM sync_jobs').get() as any).n, 0);
  assert.ok(Number(s.meta('paused_until')) > Date.now() + 100_000);
});

test('hai lượt đồng bộ không chạy chồng nhau', async () => {
  const s = await start({ GARMIN_API_KEY: MOCK_KEY }), h = await s.login();
  const two = await Promise.all([1, 2].map(() => s.req('/api/sync', { method: 'POST', headers: h }).then((r) => r.json())));
  assert.equal(two.filter((r: any) => r.busy).length, 1);
});

test('tải file FIT của một buổi, lần sau lấy từ đĩa', async () => {
  const s = await start({ GARMIN_API_KEY: MOCK_KEY });
  await s.sync();
  const id = (s.db.prepare('SELECT id FROM activities WHERE hr_hist IS NULL LIMIT 1').get() as any).id, h = await s.login();
  const r = await s.req(`/api/activities/${id}/file`, { headers: h });
  assert.equal(r.status, 200);
  assert.ok(parseFit(await unzipFit(await r.arrayBuffer())).length > 600);
  net.fault = { match: /download-service/, status: 500 };
  assert.equal((await s.req(`/api/activities/${id}/file`, { headers: h })).status, 200, 'đã lưu trên đĩa');
  assert.equal((await s.req('/api/activities/abc/file', { headers: h })).status, 404);
});

const importer = async (s: Awaited<ReturnType<typeof start>>) => {
  const h = await s.login();
  return async (file: Buffer) => { const r = await s.req('/api/import', { method: 'POST', headers: h, json: { data: file.toString('base64') } }); return { status: r.status, ...(await r.json()) as any }; };
};

test('nhập file FIT: đọc đúng số liệu, nhập lại không nhân đôi, nhận .fit.gz và .zip, từ chối file khác', async () => {
  const s = await start(), add = await importer(s), h = await s.login();
  // 05:30 ngày 10/12 giờ Việt Nam là 22:30 ngày 9/12 giờ UTC: ngày phải tính theo giờ địa phương.
  const at0 = +at('2026-12-10', '05:30') / 1000, fit = buildFit([{ start: at0, seconds: 1800, speed: 2.5, hr: 140 }]);
  assert.equal((await s.req('/api/import', { method: 'POST', json: { data: '' } })).status, 401);
  const r = await add(fit);
  assert.equal(r.status, 200, r.error); assert.equal(r.added, 1);
  const a = s.db.prepare('SELECT * FROM activities').get() as any;
  assert.deepEqual([a.day, a.start_local, a.type, a.src], ['2026-12-10', '2026-12-10 05:30:00', 'running', 'fit']);
  assert.deepEqual([a.distance, a.duration, a.speed, a.hr, a.hr_max, a.kcal], [4500, 1800, 2.5, 140, 150, 300]);
  assert.deepEqual([a.cadence, a.stride, a.gct, a.vosc], [170, 105, 250, 8.8]);
  assert.deepEqual([a.b400, a.b1000, a.b5000], [160, 400, null]);
  assert.equal(a.hr_hist, '140,1800');

  // Mở lại xem từng giây được, không hỏi Garmin.
  const f = await s.req(`/api/activities/${a.id}/file`, { headers: h });
  assert.equal(parseFit(await unzipFit(await f.arrayBuffer())).length, 361);
  assert.deepEqual([(await add(fit)).added, (await add(gzipSync(fit))).existing, (await add(zip('buoi.fit', fit))).existing], [0, 1, 1]);
  const data = await (await s.req('/api/data', { headers: h })).json() as any;
  assert.ok(data.activities.cols.includes('src'));

  // Giờ địa phương ghi trong file (Nhật, +9) được ưu tiên hơn múi giờ của máy chủ.
  await add(gzipSync(buildFit([{ start: at0 + 86400, seconds: 600, speed: 3, hr: null }], { offset: 9 * 3600 })));
  const jp = s.db.prepare("SELECT * FROM activities WHERE day = '2026-12-11'").get() as any;
  assert.deepEqual([jp.start_local, jp.hr, jp.hr_hist], ['2026-12-11 07:30:00', null, '']);

  for (const [bad, why] of [
    [Buffer.from('<gpx></gpx>'), /file FIT/], [zip('a.gpx', Buffer.from('x')), /\.fit/], [fit.subarray(0, 20), /tổng kết|hỏng/],
    [buildFit([{ start: at0, seconds: 60, speed: 2 }], { type: 5 }), /không phải file ghi buổi tập/], [buildFit([{ start: at0, seconds: 60, speed: 2 }], { session: false }), /tổng kết/],
    [buildFit([{ start: 631065600 + 1000, seconds: 60, speed: 2 }]), /Ngày giờ/], [Buffer.alloc((6 << 20) + 1), /quá lớn/],
  ] as const) { const x = await add(bad); assert.ok(x.status === 400 || x.status === 413, String(why)); assert.match(x.error, why); }
  assert.equal((s.db.prepare('SELECT count(*) n FROM activities').get() as any).n, 2);
  // Chưa đăng nhập thì không được gửi yêu cầu lớn.
  assert.equal((await s.req('/api/import', { method: 'POST', json: { data: 'A'.repeat(2 << 20) } })).status, 413);
});

test('nhập file nhiều môn: tách từng buổi, bỏ quãng chuyển tiếp', async () => {
  const s = await start(), add = await importer(s), t = +at('2026-12-12', '06:00') / 1000;
  const r = await add(buildFit([{ sport: 2, start: t, seconds: 1200, speed: 8, hr: 130, cad: 80 }, { sport: 3, start: t + 1200, seconds: 60, speed: 1, hr: 120 }, { start: t + 1260, seconds: 900, speed: 3, hr: 155 }]));
  assert.equal(r.added, 2, r.error);
  const rows = s.db.prepare('SELECT * FROM activities ORDER BY start_local').all() as any[];
  assert.deepEqual(rows.map((x) => [x.type, x.cadence, x.hr_hist.split(',')[0]]), [['cycling', null, '130'], ['running', 170, '155']]);
  assert.equal((await s.req(`/api/activities/${rows[0].id}/file`, { headers: await s.login() })).status, 404);
});

test('buổi nhập từ file sống chung với Garmin: đồng bộ không xóa, trùng thì gộp, xóa tay được', async () => {
  const s = await start({ GARMIN_API_KEY: MOCK_KEY }), add = await importer(s), h = await s.login();
  const drain = async (force = false) => { for (let i = 0; i < 99; i++) { const r = await s.sync(force && i === 0); assert.equal(r.error, null); if (!r.pending) return; } assert.fail('không xong'); };
  await drain();
  const count = () => (s.db.prepare('SELECT count(*) n FROM activities').get() as any).n, n = count();
  const g = s.db.prepare('SELECT * FROM activities ORDER BY start_local DESC LIMIT 1').get() as any;
  const start0 = +at(g.day, g.start_local.slice(11, 16)) / 1000, twin = buildFit([{ start: start0 + 40, seconds: Math.round(g.duration), speed: 2.5, hr: 140 }]);
  assert.deepEqual([(await add(twin)).existing, count()], [1, n], 'đã đồng bộ rồi thì không nhập lại');

  // Nhập trước, Garmin về sau: giữ bản Garmin, chuyển ghi chú sang.
  s.db.prepare('DELETE FROM activities WHERE id = ?').run(g.id);
  const [id] = (await add(twin)).ids, evening = +at(g.day, '21:00') / 1000;
  await s.req('/api/checkin', { method: 'PUT', headers: h, json: { id: String(id), rpe: 5, note: 'mưa' } });
  const other = await add(buildFit([{ sport: 11, start: evening - 86400, seconds: 900, speed: 1.4, hr: 100 }]));
  await drain(true);
  assert.equal(count(), n + 1, 'buổi chỉ có trong file vẫn còn');
  assert.ok(!s.db.prepare('SELECT 1 FROM activities WHERE id = ?').get(id));
  assert.ok(!existsSync(join(s.dir, 'fit', `${id}.zip`)));
  const c = JSON.parse(s.meta('checkins'));
  assert.deepEqual([c[g.id].rpe, c[g.id].note, c[id]], [5, 'mưa', undefined]);

  const del = (x: number) => s.req(`/api/activities/${x}`, { method: 'DELETE', headers: h });
  assert.equal((await del(g.id)).status, 400, 'buổi của Garmin không xóa ở đây');
  assert.equal((await s.req(`/api/activities/${other.ids[0]}`, { method: 'DELETE' })).status, 401);
  assert.equal((await del(other.ids[0])).status, 200);
  assert.equal(count(), n);
});

test('nhịp tim từng buổi: đọc một lần, 404 thì thôi, lỗi tạm thời thì thử lại', async () => {
  const s = await start({ GARMIN_API_KEY: MOCK_KEY, BACKFILL_FROM: new Date(Date.now() - 20 * 864e5).toISOString().slice(0, 10) });
  net.fault = { match: /download-service/, status: 504 };
  await s.sync(); await s.sync();
  const left = () => s.db.prepare('SELECT count(*) n, max(hr_tries) t FROM activities WHERE hr_hist IS NULL').get() as any;
  const a = left();
  assert.ok(a.n > 5 && a.t === 1, JSON.stringify(a));
  const first = (s.db.prepare('SELECT id FROM activities ORDER BY id').get() as any).id;
  net.fault = { match: /download-service/, status: 404 };
  s.db.prepare('UPDATE activities SET hr_tries = -1 WHERE id = ?').run(first);
  for (let i = 0; i < 5 && s.db.prepare("SELECT hr_hist FROM activities WHERE id = ?").get(first) && (s.db.prepare('SELECT hr_hist FROM activities WHERE id = ?').get(first) as any).hr_hist === null; i++) await s.sync();
  assert.equal((s.db.prepare('SELECT hr_hist FROM activities WHERE id = ?').get(first) as any).hr_hist, '');
  net.fault = null;
  for (let i = 0; i < 9 && (await s.sync()).pending; i++);
  assert.equal(left().n, 0);
  const r = s.db.prepare("SELECT duration, hr_hist FROM activities WHERE hr_hist <> '' LIMIT 1").get() as any;
  const total = r.hr_hist.split(',').slice(1).reduce((x: number, v: string) => x + Number(v), 0);
  assert.ok(Math.abs(total - r.duration) < 3);
  await s.sync(true);
  assert.equal(left().n, 0, 'đồng bộ lại danh sách buổi không xóa kết quả đã đọc');
});

test('token sắp hết hạn: xin sớm, Garmin lỗi thì vẫn dùng token cũ', async () => {
  const s = await start({ GARMIN_API_KEY: MOCK_KEY });
  const old = `x.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 300 })).toString('base64url')}.mock`;
  s.setMeta('token', JSON.stringify({ token: old, exp: Math.floor(Date.now() / 1000) + 300 }));
  net.fault = { match: /\/token/, status: 500 };
  const r = await s.sync();
  assert.equal(r.error, null); assert.ok(r.done > 0); assert.equal(net.tokenAsks, 1, 'chỉ xin một lần, không xin lại mỗi yêu cầu');
  net.fault = null; s.setMeta('token_next_try', '0');
  await s.sync();
  assert.ok(JSON.parse(s.meta('token')).exp > Date.now() / 1000 + 20 * 3600);
});

test('Garmin trả 401: có key thì xin token mới một lần, vẫn 401 thì chỉ tính lỗi cho loại dữ liệu đó', async () => {
  const s = await start({ GARMIN_API_KEY: MOCK_KEY, BACKFILL_FROM: '2026-01-01' });
  const tok = (exp: number) => `old.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.mock`;
  // Token cũ (không rõ lúc xin) bị Garmin từ chối khi lấy HRV.
  s.setMeta('token', JSON.stringify({ token: tok(Math.floor(Date.now() / 1000) + 20 * 3600), exp: Math.floor(Date.now() / 1000) + 20 * 3600 }));
  net.fault = { match: /^\/hrv-service/, status: 401 };
  const r = await s.sync();
  assert.equal(net.tokenAsks, 1, 'xin token mới đúng một lần, không xin lại cho từng việc HRV');
  assert.ok(r.done > 0, 'các loại dữ liệu khác vẫn đồng bộ trong cùng lượt');
  assert.ok(!JSON.parse(s.meta('token')).token.startsWith('old.'), 'đã thay token');
  const hrv = s.db.prepare("SELECT attempts, error FROM sync_jobs WHERE dataset = 'hrv' AND attempts > 0").all() as any[];
  assert.ok(hrv.length > 0 && /từ chối/.test(hrv[0].error), 'lỗi ghi vào việc HRV');
  await s.sync();
  assert.equal(net.tokenAsks, 1, 'token mới xin mà vẫn 401 thì không xin thêm');
});

test('Garmin trả 401 khi token đến từ relay: xóa token để relay gửi token mới', async () => {
  const s = await start({ BACKFILL_FROM: '2026-01-01' });
  const exp = Math.floor(Date.now() / 1000) + 20 * 3600;
  s.setMeta('token', JSON.stringify({ token: `x.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.mock`, exp }));
  net.fault = { match: /^(?!.*\/token)/, status: 401 };
  const r = await s.sync();
  assert.ok(r.error); assert.equal(net.tokenAsks, 0);
  assert.equal(s.meta('token'), null);
});

test('mất mạng khi xin token: thử lại sau 2 phút, không phải 30 phút', async () => {
  const s = await start({ GARMIN_API_KEY: MOCK_KEY, GARMIN_BASE_URL: 'http://127.0.0.1:9/garmin' });
  const r = await s.sync();
  assert.match(r.error, /Không kết nối được Garmin/);
  const wait = Number(s.meta('token_next_try')) - Date.now();
  assert.ok(wait > 60_000 && wait <= 120_000, `chờ ${wait} ms`);
});

test('giáo án: kiểm tra đầu vào, lưu, giữ lần tạm dừng, xóa được', async () => {
  const s = await start(), h = await s.login();
  const put = (json: unknown) => s.req('/api/plan', { method: 'PUT', json, headers: h });
  const t = new Date(), monday = new Date(t.getTime() - ((t.getUTCDay() + 6) % 7) * 864e5).toISOString().slice(0, 10);
  const tuesday = new Date(Date.parse(monday) + 864e5).toISOString().slice(0, 10);
  for (const bad of [{}, { start: tuesday, days: [0, 2] }, { start: monday, days: [0] }, { start: monday, days: [2, 0] }, { start: monday, days: [0, 7] }, { start: '2001-01-01', days: [0, 2] }]) {
    assert.equal((await put(bad)).status, 400, JSON.stringify(bad));
  }
  const saved = async () => (await (await s.req('/api/data', { headers: h })).json()).plan;
  assert.equal((await put({ start: monday, days: [0, 2, 5] })).status, 200);
  assert.deepEqual(await saved(), { start: monday, days: [0, 2, 5], remind: null });
  assert.equal((await put({ start: monday, days: [0, 2, 5], perLevel: 3 })).status, 400);
  assert.equal((await put({ start: monday, days: [0, 2, 5], cap: 90 })).status, 400);
  assert.equal((await put({ start: monday, days: [0, 2, 5], perLevel: 2, cap: 145 })).status, 200);
  assert.deepEqual(await saved(), { start: monday, days: [0, 2, 5], remind: null, perLevel: 2, cap: 145 });
  assert.equal((await s.req('/api/plan/pause', { method: 'POST', json: {}, headers: h })).status, 200);
  assert.equal((await put({ start: monday, days: [0, 2, 4] })).status, 200);
  assert.equal((await saved()).pauses.length, 1, 'đổi cài đặt vẫn giữ lần tạm dừng');
  assert.equal((await put({ start: monday, days: [0, 2, 5], remind: 24 })).status, 400);
  assert.equal((await put({ start: monday, days: [0, 2, 5], remind: 6 })).status, 200);
  assert.equal((await saved()).remind, 6);
  // Giáo án đã bắt đầu hơn 400 ngày vẫn đổi được cài đặt nếu giữ nguyên ngày bắt đầu.
  const oldMonday = '2024-01-01';
  s.setMeta('plan', JSON.stringify({ start: oldMonday, days: [0, 2, 5], remind: null }));
  assert.equal((await put({ start: oldMonday, days: [1, 3, 5], remind: 7 })).status, 200);
  assert.equal((await saved()).remind, 7);
  assert.equal((await s.req('/api/plan', { method: 'DELETE', headers: h })).status, 200);
  assert.equal(await saved(), null);
});

test('nhắc buổi chạy: đúng ngày, đúng giờ địa phương, một lần, thử lại khi gửi hỏng, im lặng khi đã chạy', async () => {
  const s = await start({ GARMIN_API_KEY: MOCK_KEY, TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1' });
  const remind = async (t: Date) => { s.setNow(t); return s.run('remind'); };
  const texts = () => net.calls.filter((c) => c.method === 'sendMessage' && net.telegramStatus === 200).map((c) => c.body.text);
  assert.deepEqual(await remind(at('2026-12-16', '16:00')), { sent: false }, 'chưa có giáo án');
  s.setMeta('plan', JSON.stringify({ start: '2026-12-14', days: [2, 4, 6], remind: 16 }));
  s.setMeta('zones', JSON.stringify([{ sport: 'RUNNING', zone1Floor: 125, zone2Floor: 137, zone3Floor: 149, zone4Floor: 161, zone5Floor: 174 }]));
  assert.deepEqual(await remind(at('2026-12-16', '15:59')), { sent: false });
  assert.deepEqual(await remind(at('2026-12-15', '16:00')), { sent: false }, 'không phải ngày chạy');
  net.telegramStatus = 500;
  assert.match((await remind(at('2026-12-16', '16:00'))).error!, /HTTP 500/);
  net.telegramStatus = 200; net.calls = [];
  assert.deepEqual(await remind(at('2026-12-16', '16:01')), { sent: true });
  assert.deepEqual(await remind(at('2026-12-16', '16:02')), { sent: false });
  assert.match(texts()[0]!, /28 phút:\n5′ đi bộ nhanh, 6 × \(2′ chạy \+ 1′ đi bộ\), 5′ đi bộ\nGiữ nhịp tim không quá 148/);
  assert.deepEqual(await remind(at('2026-12-18', '19:00')), { sent: false }, 'quá muộn');
  s.db.exec("INSERT INTO activities(id, day, start_local, type, duration, hr) VALUES(1, '2026-12-18', '2026-12-18 06:00:00', 'running', 1800, 140)");
  assert.deepEqual(await remind(at('2026-12-18', '16:00')), { sent: false }, 'đã chạy');
  assert.deepEqual(await remind(at('2026-12-20', '16:00')), { sent: true });
  assert.match(texts()[1]!, /buổi chạy dài/);
  s.setMeta('plan', JSON.stringify({ start: '2026-12-14', days: [2, 4, 6], remind: null }));
  assert.deepEqual(await remind(at('2026-12-23', '16:00')), { sent: false }, 'đã tắt');
});

test('hỏi cảm nhận sau buổi chạy, ghi bằng nút bấm, lệnh chỉ từ đúng cuộc trò chuyện', async () => {
  const s = await start({ TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '42' });
  s.setMeta('plan', JSON.stringify({ start: '2026-12-14', days: [0, 2, 5] }));
  s.db.exec("INSERT INTO activities(id, day, start_local, type, duration, hr) VALUES(5, '2026-12-14', '2026-12-14 06:00:00', 'running', 1700, 141)");
  s.setNow(at('2026-12-14', '06:30'));
  assert.deepEqual(await s.run('checkin'), { sent: false }, 'không hỏi trước 7 giờ');
  s.setNow(at('2026-12-14', '08:00'));
  assert.deepEqual(await s.run('checkin'), { sent: true });
  s.setNow(at('2026-12-14', '09:00'));
  assert.deepEqual(await s.run('checkin'), { sent: false }, 'không hỏi lại');
  const ask = net.calls[0]!.body;
  assert.match(ask.text, /T2 14\/12: 28 phút, nhịp tim trung bình 141/);
  assert.deepEqual(ask.reply_markup.inline_keyboard[0].map((b: any) => b.callback_data), ['r:5:3', 'r:5:5', 'r:5:7', 'r:5:9']);

  const press = (data: string, chat = 42) => s.run('update', { update: { callback_query: { id: 'q', data, message: { chat: { id: chat }, message_id: 7, text: ask.text } } } });
  await press('r:5:9', 999);
  assert.equal(s.meta('checkins'), null, 'người lạ bấm thì bỏ qua');
  await press('r:5:9');
  assert.equal(net.calls.at(-2)!.method, 'editMessageText');
  assert.deepEqual(net.calls.at(-2)!.body.reply_markup.inline_keyboard[0].map((b: any) => b.callback_data), ['p:5:0', 'p:5:1', 'p:5:2']);
  await press('p:5:2');
  assert.match(net.calls.at(-2)!.body.text, /Mức mệt: Rất mệt\. Đau rõ\.\n.*lùi một mức/);
  assert.equal(net.calls.at(-1)!.method, 'answerCallbackQuery');
  await press('r:5:99'); await press('x:5:1'); await press('r:abc:5');
  const saved = JSON.parse(s.meta('checkins'));
  assert.deepEqual(Object.keys(saved), ['5']); assert.equal(saved[5].rpe, 9); assert.equal(saved[5].pain, 2);

  const say = (text: string, chat = 42) => s.run('update', { update: { message: { chat: { id: chat }, text } } });
  s.setNow(at('2026-12-16', '10:00'));
  await say('/tamdung', 1);
  assert.equal(JSON.parse(s.meta('plan')).pauses, undefined);
  await say('/tamdung');
  assert.deepEqual(JSON.parse(s.meta('plan')).pauses, [{ from: '2026-12-16' }]);
  assert.match(net.calls.at(-1)!.body.text, /Đã tạm dừng/);
  await say('/tamdung'); assert.match(net.calls.at(-1)!.body.text, /đang tạm dừng rồi/);
  s.setNow(at('2026-12-21', '10:00'));
  await say('/tieptuc');
  assert.deepEqual(JSON.parse(s.meta('plan')).pauses, [{ from: '2026-12-16', to: '2026-12-21' }]);
  await say('xin chào'); assert.match(net.calls.at(-1)!.body.text, /\/bantin/);
  await say('/bantin@bot'); assert.match(net.calls.at(-1)!.body.text, /Bản tin sáng T2 21\/12/);
});

test('bản tin sáng: sẵn sàng, buổi hôm nay, thời tiết, cân nặng nhắc tối đa mỗi tuần', async () => {
  const s = await start({ TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '42' });
  for (let i = 1; i <= 20; i++) {
    const d = new Date(Date.parse('2026-12-16') - i * 864e5).toISOString().slice(0, 10);
    s.db.prepare('INSERT INTO daily(day, rhr, sleep_s) VALUES(?, ?, ?)').run(d, 62 + (i % 3), 25000);
  }
  s.db.exec("INSERT INTO daily(day, weight) VALUES('2026-11-01', 54), ('2026-11-10', 54)");
  s.db.exec("UPDATE daily SET weight = 52 WHERE day = '2026-12-10'");
  s.db.exec("INSERT INTO daily(day, rhr, sleep_s) VALUES('2026-12-16', 72, 20000)");
  s.setMeta('plan', JSON.stringify({ start: '2026-12-14', days: [0, 2, 5] }));
  s.setNow(at('2026-12-16', '05:00'));
  const h = await s.login();
  const prefs = (json: unknown) => s.req('/api/prefs', { method: 'PUT', json, headers: h });
  assert.equal((await prefs({ brief: 25 })).status, 400);
  assert.equal((await prefs({ weightFloor: 10 })).status, 400);
  assert.equal((await prefs({ place: 'x'.repeat(81) })).status, 400);
  assert.deepEqual((await (await prefs({ place: 'Ha Dong', brief: 6 })).json()).place, { name: 'Hà Đông, Hà Nội', lat: 20.97, lon: 105.78 });

  const preview = await (await s.req('/api/brief', { method: 'POST', headers: h })).json();
  assert.equal(preview.sent, true);
  const b = preview.text;
  assert.match(b, /🔴 Nên nghỉ/, 'nhịp tim nghỉ cao hơn mức thường 9 nhịp');
  assert.match(b, /Nhịp tim nghỉ 72 \(mức thường 63, \+9\), ngủ 5 giờ 33 phút/);
  assert.match(b, /Hôm nay: 5′ đi bộ nhanh/);
  assert.match(b, /sáng 5–8h cảm giác 20°C.*chiều 17–20h cảm giác 33°C.*\nMát hơn vào buổi sáng\./);
  assert.match(b, /⚖️ Cân nặng đang giảm/);

  s.setNow(at('2026-12-16', '05:59'));
  assert.deepEqual(await s.run('brief'), { sent: false });
  s.setNow(at('2026-12-16', '06:00'));
  assert.deepEqual(await s.run('brief'), { sent: true });
  assert.match(net.calls.filter((c) => c.method === 'sendMessage').at(-1)!.body.text, /⚖️/);
  s.setNow(at('2026-12-16', '06:30'));
  assert.deepEqual(await s.run('brief'), { sent: false }, 'mỗi ngày một lần');
  s.setNow(at('2026-12-17', '06:00'));
  assert.deepEqual(await s.run('brief'), { sent: true });
  assert.doesNotMatch(net.calls.filter((c) => c.method === 'sendMessage').at(-1)!.body.text, /⚖️/, 'cân nặng không nhắc lại ngay hôm sau');
  await prefs({ brief: null });
  s.setNow(at('2026-12-18', '06:00'));
  assert.deepEqual(await s.run('brief'), { sent: false }, 'đã tắt');

  // Cảm nhận qua web.
  const checkin = (json: unknown) => s.req('/api/checkin', { method: 'PUT', json, headers: h });
  assert.equal((await checkin({ id: '5', rpe: 4 })).status, 400);
  assert.equal((await checkin({ id: 5, rpe: 5 })).status, 400);
  assert.equal((await checkin({ id: '5' })).status, 400);
  assert.equal((await checkin({ id: '5', rpe: 5, pain: 0 })).status, 200);
  const data = await (await s.req('/api/data', { headers: h })).json();
  assert.equal(data.checkins[5].rpe, 5); assert.equal(data.prefs.brief, null); assert.equal(data.telegram, true);
});

test('cảnh báo: báo một lần, nhắc sau 24 giờ, báo khi ổn lại', async () => {
  const s = await start({ GARMIN_API_KEY: MOCK_KEY, TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1' });
  const t0 = Date.now();
  const alert = (t: number) => { s.setNow(t); return s.run('alert'); };
  s.setMeta('last_sync', String(t0));
  assert.deepEqual(await alert(t0 + 5 * H), { sent: false });
  net.telegramStatus = 500;
  assert.ok((await alert(t0 + 7 * H)).error, 'gửi hỏng thì lượt sau phải thử lại');
  net.telegramStatus = 200;
  assert.deepEqual(await alert(t0 + 8 * H), { sent: true });
  assert.deepEqual(await alert(t0 + 9 * H), { sent: false });
  assert.deepEqual(await alert(t0 + 33 * H), { sent: true });
  s.setMeta('last_sync', String(t0 + 34 * H));
  assert.deepEqual(await alert(t0 + 34 * H), { sent: true });
  assert.match(net.calls.at(-1)!.body.text, /trở lại/);
  assert.deepEqual(await alert(t0 + 35 * H), { sent: false });
});

test('sao lưu mỗi ngày: đọc lại được, không chứa token, chỉ giữ 14 bản', async () => {
  const s = await start();
  s.db.exec("INSERT INTO daily(day, steps) VALUES('2026-01-01', 7)");
  s.setMeta('token', JSON.stringify({ token: 'SECRET-TOKEN-VALUE', exp: 1 }));
  const out = join(s.dir, 'backups');
  for (let i = 1; i <= 16; i++) { s.setNow(at(`2026-01-${String(i).padStart(2, '0')}`, '12:00')); await s.run('hourly'); }
  await s.run('hourly');
  const files = readdirSync(out).sort();
  assert.equal(files.length, 14); assert.equal(files[0], '2026-01-03.db'); assert.equal(files.at(-1), '2026-01-16.db');
  const copy = new DatabaseSync(join(out, '2026-01-16.db'));
  assert.equal((copy.prepare('SELECT steps FROM daily').get() as any).steps, 7);
  copy.close();
  assert.ok(!readFileSync(join(out, '2026-01-16.db')).includes('SECRET-TOKEN-VALUE'));
});

test('thời tiết lúc chạy: chỉ khi đã đặt nơi ở, mỗi năm một lần gọi, đổi nơi ở thì lấy lại', async () => {
  const s = await start({ GARMIN_API_KEY: MOCK_KEY });
  s.db.exec(`INSERT INTO activities(id, day, start_local, type, duration) VALUES
    (1, '2025-03-02', '2025-03-02 06:00:00', 'running', 1800), (2, '2025-07-01', '2025-07-01 11:30:00', 'running', 3600),
    (3, '2026-02-01', '2026-02-01 12:00:00', 'running', 1200), (4, '${today()}', '${today()} 05:00:00', 'running', 1800)`);
  assert.deepEqual(await s.run('weather'), { filled: 0 }, 'chưa đặt nơi ở');
  assert.equal(net.weatherCalls.length, 0);
  const h = await s.login();
  await s.req('/api/prefs', { method: 'PUT', json: { place: 'Ha Dong' }, headers: h });
  assert.deepEqual(await s.run('weather'), { filled: 4 });
  assert.equal(net.weatherCalls.filter((c) => c.startsWith('/v1/archive')).length, 2, 'mỗi năm cũ một lần');
  assert.ok(net.weatherCalls.some((c) => c.startsWith('/v1/forecast')), '60 ngày gần nhất lấy từ API dự báo');
  const wx = (id: number) => s.db.prepare('SELECT wx_temp t, wx_dew d FROM activities WHERE id = ?').get(id) as any;
  assert.deepEqual({ ...wx(1) }, { t: 22, d: 18 }, 'giữa buổi 06:15 là ban đêm');
  assert.deepEqual({ ...wx(2) }, { t: 30, d: 24 }, 'giữa buổi 12:00 là ban ngày');
  net.weatherCalls = [];
  assert.deepEqual(await s.run('weather'), { filled: 0 }); assert.equal(net.weatherCalls.length, 0, 'đủ rồi thì không gọi nữa');
  const data = await (await s.req('/api/data', { headers: h })).json();
  assert.ok(data.activities.cols.includes('wx_temp'));
  // Đổi nơi ở: xóa số cũ và lấy lại.
  net.weatherCalls = [];
  await s.req('/api/prefs', { method: 'PUT', json: { place: 'Ha Noi' }, headers: h });
  s.setMeta('prefs', JSON.stringify({ place: { name: 'Hà Nội', lat: 21.03, lon: 105.85 } }));
  assert.deepEqual(await s.run('weather'), { filled: 4 }); assert.ok(net.weatherCalls.length > 0);
});

test('ETag / 304 cho /api/data và ghi chú buổi chạy', async () => {
  const s = await start(), h = await s.login();
  const r1 = await s.req('/api/data', { headers: h });
  assert.equal(r1.status, 200);
  const tag = r1.headers.get('etag');
  assert.ok(tag && tag.startsWith('"'));
  const r2 = await s.req('/api/data', { headers: { ...h, 'If-None-Match': tag } });
  assert.equal(r2.status, 304);
  // Ghi chú buổi chạy làm đổi ETag; ghi chuỗi rỗng thì xóa ghi chú.
  assert.equal((await s.req('/api/checkin', { method: 'PUT', json: { id: '42', note: '  Đau nhẹ ống đồng km 4  ' }, headers: h })).status, 200);
  const r3 = await s.req('/api/data', { headers: { ...h, 'If-None-Match': tag } });
  assert.equal(r3.status, 200);
  assert.equal((await r3.json()).checkins['42'].note, 'Đau nhẹ ống đồng km 4');
  assert.equal((await s.req('/api/checkin', { method: 'PUT', json: { id: '42', note: '' }, headers: h })).status, 200);
  assert.equal((await (await s.req('/api/data', { headers: h })).json()).checkins['42'].note, undefined);
  assert.equal((await s.req('/api/checkin', { method: 'PUT', json: { id: '42', note: 'x'.repeat(281) }, headers: h })).status, 400);
});

test('tổng kết tuần tối Chủ nhật và lệnh /tuan trên Telegram', async () => {
  const s = await start({ TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1' });
  s.setMeta('plan', JSON.stringify({ start: '2026-12-14', days: [0, 2, 5] }));
  s.db.exec(`INSERT INTO activities(id, day, start_local, type, duration, distance, hr, z1, z2) VALUES
    (10, '2026-12-14', '2026-12-14 06:00:00', 'running', 1800, 4200, 140, 600, 1200),
    (11, '2026-12-16', '2026-12-16 06:00:00', 'running', 2100, 5000, 142, 700, 1400)`);
  // Thứ Bảy không gửi; Chủ nhật 19h chưa tới giờ; Chủ nhật 20h gửi đúng một lần.
  s.setNow(at('2026-12-19', '20:30'));
  assert.deepEqual(await s.run('weekly'), { sent: false });
  s.setNow(at('2026-12-20', '19:30'));
  assert.deepEqual(await s.run('weekly'), { sent: false });
  s.setNow(at('2026-12-20', '20:30'));
  assert.deepEqual(await s.run('weekly'), { sent: true });
  assert.deepEqual(await s.run('weekly'), { sent: false }, 'không gửi lặp trong cùng Chủ nhật');
  const txt = net.calls.at(-1)!.body.text;
  assert.match(txt, /Tổng kết tuần 14\/12–20\/12/);
  assert.match(txt, /2 buổi, 9,2 km/);
  assert.match(txt, /Giáo án mức 1: hoàn thành 2\/3 buổi/);
  assert.match(txt, /Tuần tới \(mức 2\)/);
  // Lệnh /tuan trả ngay tổng kết tuần.
  await s.run('update', { update: { message: { chat: { id: 1 }, text: '/tuan' } } });
  assert.match(net.calls.at(-1)!.body.text, /Tổng kết tuần/);
});

test('giày chạy, xuất CSV, nhịp tim trên web và nút tạm dừng nhanh từ bản tin sáng', async () => {
  const s = await start({ TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1' });
  const h = await s.login();
  // Lưu danh sách giày và gán giày cho buổi chạy
  assert.equal((await s.req('/api/shoes', { method: 'PUT', json: [{ id: 'bad id', name: 'X', from: '2026-01-01' }], headers: h })).status, 400);
  assert.equal((await s.req('/api/shoes', { method: 'PUT', json: [{ id: 'peg41', name: 'Pegasus 41', from: '2026-01-01', limit: 600, retired: false }], headers: h })).status, 200);
  // Cho nghỉ: máy chủ ghi ngày, lần lưu sau giữ ngày đó; dùng lại thì bỏ.
  const peg = { id: 'peg41', name: 'Pegasus 41', from: '2026-01-01', limit: 600, retired: true };
  const saveShoe = async (x: any) => (await (await s.req('/api/shoes', { method: 'PUT', json: [x], headers: h })).json())[0];
  assert.match((await saveShoe(peg)).to, /^\d{4}-\d\d-\d\d$/);
  assert.equal((await saveShoe({ ...peg, to: '2026-05-01' })).to, '2026-05-01');
  assert.equal((await s.req('/api/shoes', { method: 'PUT', json: [{ ...peg, to: 'hôm qua' }], headers: h })).status, 400);
  assert.equal((await saveShoe({ ...peg, to: '2026-05-01', retired: false })).to, undefined);
  assert.equal((await s.req('/api/checkin', { method: 'PUT', json: { id: '50', shoe: 'peg41', note: 'Chạy thử, êm' }, headers: h })).status, 200);
  // Nhịp tim tối đa / nghỉ trên web
  assert.equal((await s.req('/api/prefs', { method: 'PUT', json: { hrMax: 130, hrRest: 80 }, headers: h })).status, 400);
  assert.equal((await s.req('/api/prefs', { method: 'PUT', json: { hrMax: 188, hrRest: 52 }, headers: h })).status, 200);
  const data = await (await s.req('/api/data', { headers: h })).json();
  assert.equal(data.shoes.length, 1); assert.equal(data.checkins['50'].shoe, 'peg41');
  assert.equal(data.prefs.hrMax, 188); assert.equal(data.prefs.hrRest, 52);
  // Xuất CSV (có BOM, escape dấu phẩy trong ghi chú)
  s.db.exec("INSERT INTO activities(id, day, start_local, name, type, distance, duration) VALUES(50, '2026-12-15', '2026-12-15 06:00:00', 'Chạy sáng', 'running', 5000, 1800)");
  const csvRes = await s.req('/api/export.csv', { headers: h });
  assert.equal(csvRes.status, 200);
  assert.match(csvRes.headers.get('content-type')!, /text\/csv/);
  const csvBytes = new Uint8Array(await csvRes.arrayBuffer());
  assert.deepEqual([...csvBytes.slice(0, 3)], [0xef, 0xbb, 0xbf], 'có UTF-8 BOM cho Excel');
  const csv = new TextDecoder().decode(csvBytes);
  assert.ok(csv.startsWith('id,day,'));
  assert.match(csv, /"Chạy thử, êm"/);
  // Nút tạm dừng giáo án qua callback_query plan:pause
  s.setMeta('plan', JSON.stringify({ start: '2026-12-14', days: [0, 2, 5] }));
  s.setNow(at('2026-12-16', '06:30'));
  await s.run('update', { update: { callback_query: { id: 'cb1', data: 'plan:pause', message: { chat: { id: 1 }, message_id: 9, text: 'Bản tin sáng' } } } });
  assert.equal(JSON.parse(s.meta('plan')).pauses.length, 1);
});

test('lệnh relay thuần Rust: từ chối APP_URL http giả dạng localhost', async () => {
  const r = await new Promise<{ status: number | null; stderr: string }>((ok) => {
    const p = spawn(BIN, ['relay'], { env: { PATH: process.env.PATH!, APP_URL: 'http://localhost.vidu.com', RELAY_SECRET: RELAY, GARMIN_API_KEY: MOCK_KEY } });
    let stderr = '';
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('exit', (status) => ok({ status, stderr }));
  });
  assert.equal(r.status, 1); assert.match(r.stderr, /https/);
});

test('lệnh relay thuần Rust: gửi token lên server và bỏ qua khi còn > 12 giờ', async () => {
  const s = await start();
  const runRelay = (extraArgs: string[] = []) => new Promise<{ status: number | null; stdout: string; stderr: string }>((ok) => {
    const p = spawn(BIN, ['relay', ...extraArgs], {
      env: {
        PATH: process.env.PATH!,
        APP_URL: s.url,
        RELAY_SECRET: RELAY,
        GARMIN_API_KEY: MOCK_KEY,
        GARMIN_BASE_URL: `${netUrl}/garmin`,
      },
    });
    let stdout = '', stderr = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('exit', (status) => ok({ status, stdout, stderr }));
  });
  const r1 = await runRelay();
  assert.equal(r1.status, 0, r1.stderr);
  assert.match(r1.stdout, /Đã gửi token mới/);
  const exp1 = JSON.parse(s.meta('token')).exp;
  assert.ok(exp1 > Date.now() / 1000 + 20 * 3600);
  // Chạy lại khi token còn > 12 giờ: không xin token mới.
  const asks = net.tokenAsks;
  const r2 = await runRelay();
  assert.equal(r2.status, 0, r2.stderr);
  assert.match(r2.stdout, /chưa cần làm mới/);
  assert.equal(net.tokenAsks, asks);
});
