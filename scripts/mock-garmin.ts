/**
 * Garmin giả lập để chạy thử và kiểm thử cả luồng đồng bộ mà không cần tài khoản.
 * Trả dữ liệu tổng hợp theo đúng tên trường trong đặc tả OpenAPI; KHÔNG phải số liệu của ai.
 */
import { createServer } from 'node:http';
import { deflateRawSync, crc32 } from 'node:zlib';

export const MOCK_KEY = 'mock-key';
const DAY = 864e5;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

function rng(seed: number) { // mulberry32: cùng ngày luôn ra cùng số
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r());

interface Run { id: number; kind: string; km: number; pace: number; hr: number; zones: number[] }
/** Thể lực giả định tăng dần theo từng khối 16 tuần, có tuần giảm tải. */
const fitness = (d: number) => 0.5 + 0.35 * Math.sin((d / (16 * 7)) * Math.PI * 2 - 1) + (d % 730) / 2400;

function runOn(dateStr: string): Run | null {
  const d = Math.floor(Date.parse(dateStr) / DAY);
  const dow = new Date(d * DAY).getUTCDay();
  const r = rng(d);
  if ([1, 5].includes(dow) || r() < 0.12) return null;
  const f = fitness(d);
  const easy = 375 - 45 * f;
  const deload = Math.floor(d / 7) % 4 === 3 ? 0.65 : 1;
  const n = gauss(r);
  const [kind, km, pace, hr, zones] = dow === 0 ? ['Long run', (16 + 10 * f) * deload, easy + 6, 146, [12, 68, 17, 3, 0]]
    : dow === 2 ? ['Interval', 9 * deload, easy - 38, 160, [12, 28, 17, 27, 16]]
    : dow === 4 ? ['Tempo', 10 * deload, easy - 28, 158, [8, 25, 32, 32, 3]]
    : ['Easy run', (7 + 3 * r()) * deload, easy, 139, [24, 70, 6, 0, 0]];
  return { id: 10_000_000 + d, kind: kind as string, km: (km as number) * (1 + 0.05 * n), pace: (pace as number) + 5 * gauss(r), hr: (hr as number) + 2.5 * gauss(r), zones: zones as number[] };
}

function activity(dateStr: string, run: Run) {
  const r = rng(run.id);
  const dur = run.km * run.pace;
  const speed = 1000 / run.pace;
  const hard = run.kind === 'Interval' ? 0.8 : run.kind === 'Tempo' ? 0.88 : 0.97;
  const best = (m: number) => (run.km * 1000 >= m ? (m / 1000) * run.pace * hard * (m / 5000) ** 0.05 : undefined);
  const elev = run.km * (3 + 6 * r());
  return {
    activityId: run.id, activityName: run.kind, startTimeLocal: `${dateStr} 05:${30 + Math.floor(r() * 25)}:00`,
    activityType: { typeId: 1, typeKey: 'running' }, eventType: { typeId: 4, typeKey: 'training' }, locationName: 'Dữ liệu mẫu',
    distance: run.km * 1000, duration: dur, movingDuration: dur * 0.99, elapsedDuration: dur * 1.03,
    elevationGain: elev, elevationLoss: elev, averageSpeed: speed, avgGradeAdjustedSpeed: speed * (1 + elev / run.km / 900),
    averageHR: Math.round(run.hr), maxHR: Math.round(run.hr + 18), calories: run.km * 66,
    averageRunningCadenceInStepsPerMinute: 168 + speed * 3 + gauss(r) * 1.5, avgStrideLength: (speed * 60 / 176) * 100,
    avgGroundContactTime: 290 - speed * 14 + gauss(r) * 3, avgVerticalOscillation: 8.8 + gauss(r) * 0.2, avgVerticalRatio: 8.6 - speed * 0.2 + gauss(r) * 0.1,
    avgPower: 80 + speed * 70, aerobicTrainingEffect: 2 + run.km / 12, anaerobicTrainingEffect: run.kind === 'Interval' ? 2.4 : 0.3,
    trainingEffectLabel: run.kind === 'Interval' ? 'VO2MAX' : run.kind === 'Tempo' ? 'LACTATE_THRESHOLD' : 'AEROBIC_BASE',
    activityTrainingLoad: run.zones.reduce((s, z, i) => s + z * [0.4, 1, 2, 3.6, 5.5][i]!, 0) / 100 * (dur / 60),
    vO2MaxValue: Math.round(44 + 8 * fitness(run.id - 10_000_000)), minTemperature: 22, maxTemperature: 29, differenceBodyBattery: -Math.round(run.km), isPR: false,
    ...Object.fromEntries(run.zones.map((z, i) => [`hrTimeInZone_${i + 1}`, (z / 100) * dur])),
    ...Object.fromEntries([400, 1000, 1609, 5000, 10000, 21098].map((m) => [`fastestSplit_${m}`, best(m)])),
  };
}

function strain(d: number) { // tải 3 ngày trước ảnh hưởng HRV/nhịp tim nghỉ
  let s = 0;
  for (let i = 1; i <= 3; i++) { const x = runOn(iso((d - i) * DAY)); if (x) s += (x.km * (x.hr - 100)) / 50 / i; }
  return s;
}
function wellness(dateStr: string) {
  const d = Math.floor(Date.parse(dateStr) / DAY);
  const r = rng(d * 7 + 3);
  const s = strain(d), f = fitness(d);
  const sleep = (6.9 + 0.7 * gauss(r)) * 3600;
  return {
    d, r, sleep, hrv: Math.round(52 + 10 * f - s * 0.55 + (sleep / 3600 - 6.9) * 3 + gauss(r) * 3.5),
    rhr: Math.round(52 - 6 * f + s * 0.14 + gauss(r)), score: Math.round(Math.max(30, Math.min(97, 74 + (sleep / 3600 - 6.9) * 12 + gauss(r) * 4))),
  };
}

// --- File FIT tối thiểu, gói trong ZIP như Garmin trả về ---
export function encodeFit(rec: { t: number; hr: number; dist: number; speed: number; alt: number; cad: number }[]): Buffer {
  const body: Buffer[] = [];
  const fields = [[253, 4, 0x86], [3, 1, 0x02], [5, 4, 0x86], [73, 4, 0x86], [78, 4, 0x86], [4, 1, 0x02]] as const;
  body.push(Buffer.from([0x40, 0, 0, 20, 0, fields.length, ...fields.flat()]));
  for (const x of rec) {
    const b = Buffer.alloc(19);
    b.writeUInt8(0, 0); b.writeUInt32LE(x.t - 631065600, 1); b.writeUInt8(x.hr, 5); b.writeUInt32LE(Math.round(x.dist * 100), 6);
    b.writeUInt32LE(Math.round(x.speed * 1000), 10); b.writeUInt32LE(Math.round((x.alt + 500) * 5), 14); b.writeUInt8(x.cad, 18);
    body.push(b);
  }
  const data = Buffer.concat(body);
  const head = Buffer.alloc(12);
  head.writeUInt8(12, 0); head.writeUInt8(0x20, 1); head.writeUInt16LE(2195, 2); head.writeUInt32LE(data.length, 4); head.write('.FIT', 8);
  return Buffer.concat([head, data, Buffer.alloc(2)]);
}
export function zip(name: string, data: Buffer): Buffer {
  const n = Buffer.from(name), z = deflateRawSync(data), crc = crc32(data);
  const common = Buffer.alloc(26);
  common.writeUInt16LE(20, 0); common.writeUInt16LE(8, 4); common.writeUInt32LE(crc, 10); common.writeUInt32LE(z.length, 14);
  common.writeUInt32LE(data.length, 18); common.writeUInt16LE(n.length, 22);
  const local = Buffer.concat([Buffer.from('PK\x03\x04'), common, n, z]);
  const central = Buffer.concat([Buffer.from('PK\x01\x02\x14\x00'), common, Buffer.alloc(14), n]);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 0, 'latin1'); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(central.length, 12); end.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, central, end]);
}
function fitFor(id: number): Buffer {
  const date = iso((id - 10_000_000) * DAY), run = runOn(date)!;
  const r = rng(id), total = run.km * run.pace, rec = [];
  let dist = 0, hr = 100;
  for (let t = 0; t < total; t++) {
    const p = t / total;
    const fast = run.kind === 'Interval' && p > 0.2 && p < 0.85 && Math.floor(t / 150) % 2 === 0;
    const v = (1000 / run.pace) * (run.kind === 'Interval' ? (fast ? 1.22 : 0.88) : 1) * (1 + 0.025 * Math.sin(t / 40) + 0.01 * gauss(r));
    hr += ((fast ? run.hr + 16 : run.hr - 4) + 9 * p - hr) / 35;
    dist += v;
    rec.push({ t: Date.parse(`${date}T05:30:00Z`) / 1000 + t, hr: Math.round(hr), dist, speed: v, alt: 12 + 8 * Math.sin(dist / 900), cad: 88 });
  }
  return zip(`${id}_ACTIVITY.fit`, encodeFit(rec));
}

function days(a: string, b: string): string[] {
  const out = [];
  for (let t = Date.parse(a); t <= Math.min(Date.parse(b), Date.now() + 7 * 3600_000); t += DAY) // "hôm nay" theo giờ Việt Nam
    out.push(iso(t));
  return out;
}
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

export function startMock(port = 0): Promise<{ url: string; close: () => void; log: string[] }> {
  const log: string[] = [];
  const server = createServer((req, res) => {
    const u = new URL(req.url!, 'http://x'), p = u.pathname, q = u.searchParams;
    log.push(`${req.method} ${p}`);
    const json = (o: unknown) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
    if (p.endsWith('/personal-api-key/token')) {
      if (req.method !== 'POST' || req.headers.authorization !== `ApiKey ${MOCK_KEY}`) { res.statusCode = 401; return res.end(); }
      return res.end(`${b64({ alg: 'none' })}.${b64({ exp: Math.floor(Date.now() / 1000) + 86400 })}.mock`);
    }
    if (!/^Bearer .+\.mock$/.test(req.headers.authorization ?? '')) { res.statusCode = 401; return res.end(); }
    const a = q.get('startDate') ?? p.split('/').at(-2)!, b = q.get('endDate') ?? p.split('/').at(-1)!;
    if (p.includes('/activities/search/')) {
      const all = days(a, b).reverse().flatMap((d) => { const x = runOn(d); return x ? [activity(d, x)] : []; });
      return json(all.slice(Number(q.get('start')), Number(q.get('start')) + Number(q.get('limit'))));
    }
    if (p.startsWith('/download-service/') && !req.headers.accept?.includes('application/x-zip-compressed')) { res.statusCode = 406; return res.end(); }
    if (p.startsWith('/download-service/')) return res.end(fitFor(Number(p.split('/').pop())));
    if (p.includes('/heartRateZones/')) return json([{ trainingMethod: 'HR_MAX', restingHeartRateUsed: 48, maxHeartRateUsed: 190, zone1Floor: 95, zone2Floor: 124, zone3Floor: 147, zone4Floor: 160, zone5Floor: 173, sport: 'DEFAULT' }]);
    if (p.includes('/dailysummaries')) return json({ data: days(a, b).map((d) => { const w = wellness(d); const run = runOn(d);
      return { calendarDate: d, movement: { steps: { value: Math.round(5200 + 2500 * w.r() + (run ? run.km * 1150 : 0)) } }, heartRate: { restingValue: w.rhr, maxValue: run ? Math.round(run.hr + 18) : 118 },
        stress: { avgLevel: Math.round(30 + strain(w.d) * 0.5 + gauss(w.r) * 4) }, bodyBattery: { minValue: Math.round(16 + 8 * w.r()), maxValue: Math.min(100, Math.round(w.score + 8)), chargedValue: 62, drainedValue: 64 },
        intensityMinutes: { moderate: 20, vigorous: run ? Math.round(run.km * 4) : 0 }, calories: { burnedActive: run ? Math.round(run.km * 66) : 180, burnedTotal: 2300 } }; }) });
    if (p.includes('/dailySleepSummariesByDate')) return json(days(a, b).map((d) => { const w = wellness(d); const s = w.sleep;
      return { calendarDate: d, sleepTimeSeconds: Math.round(s), deepSleepSeconds: Math.round(s * 0.18), remSleepSeconds: Math.round(s * 0.21), lightSleepSeconds: Math.round(s * 0.61), awakeSleepSeconds: 1300, sleepScores: { overall: { value: w.score } }, avgSleepStress: 18, averageRespirationValue: 14, averageSpO2Value: 95 }; }));
    if (p.includes('/hrv/daily/')) return json({ hrvSummaries: days(a, b).map((d) => { const w = wellness(d); const mid = 52 + 10 * fitness(w.d) - 8;
      return { calendarDate: d, lastNightAvg: w.hrv, weeklyAvg: Math.round(mid), baseline: { balancedLow: Math.round(mid - 8), balancedUpper: Math.round(mid + 9) }, status: 'BALANCED' }; }) });
    if (p.includes('/maxmet/daily/')) return json(days(a, b).filter((d) => runOn(d)).map((d) => ({ generic: { calendarDate: d, vo2MaxPreciseValue: 44 + 8 * fitness(Date.parse(d) / DAY) } })));
    if (p.includes('/weight/range/')) return json({ dailyWeightSummaries: days(a, b).filter((_, i) => i % 7 === 0).map((d) => ({ summaryDate: d, latestWeight: { weight: 66 - 2 * fitness(Date.parse(d) / DAY), bodyFat: 15 } })) });
    res.statusCode = 404; res.end();
  });
  return new Promise((ok) => server.listen(port, '127.0.0.1', () => ok({ url: `http://127.0.0.1:${(server.address() as any).port}`, close: () => { server.closeAllConnections(); server.close(); }, log })));
}
