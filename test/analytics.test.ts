import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as A from '../public/js/analytics.js';
import { decoupling, hrHistogram, kmSplits, parseFit, parseLaps, resample, runWalk, unzipFit } from '../public/js/fit.js';
import { mayNudge, readiness } from '../public/js/ready.js';
import { encodeFit, zip } from '../scripts/mock-garmin.ts';

const run = (day: string, o = {}): any => ({ id: 1, day, type: 'running', distance: 10000, duration: 3600, hr: 140, speed: 2.78, ...o });
const near = (a: number, b: number, tol: number) => assert.ok(Math.abs(a - b) <= tol, `${a} không gần ${b}`);

test('VDOT khớp bảng Daniels', () => {
  near(A.vdot(5000, 19 * 60 + 57), 50, 0.2); // VDOT 50: 5K 19:57
  near(A.predict(50, 10000), 41 * 60 + 21, 8);
  near(A.predict(50, 21097.5), 91 * 60 + 35, 15);
  near(A.predict(50, 42195), 190 * 60 + 49, 30);
  const t = A.trainingPaces(50).find((p: any) => p.key === 'T')!;
  near(t.fast, 255, 4); // ngưỡng 4:15/km
});

test('CTL/ATL hội tụ về tải đều, TSB dùng số của hôm trước', () => {
  const acts = Array.from({ length: 400 }, (_, i) => run(A.addDays('2025-01-01', i), { load: 50 }));
  const s = A.loadSeries(acts, (a: any) => a.load, A.addDays('2025-01-01', 399));
  near(s.at(-1)!.ctl, 50, 0.1); near(s.at(-1)!.atl, 50, 0.01);
  assert.equal(s[0]!.tsb, 0);
  assert.equal(s[41]!.warmup, true); assert.equal(s[42]!.warmup, false);
});

test('không trộn hai thang tải', () => {
  const z = { z1: 600, z2: 600, z3: 0, z4: 0, z5: 0 };
  assert.equal(A.pickLoad([run('2025-01-01', { load: 80, ...z }), run('2025-01-02', z)]).source, 'edwards');
  assert.equal(A.pickLoad([run('2025-01-01', { load: 80 })]).source, 'garmin');
  assert.equal(A.edwards(run('2025-01-01', z)), 30);
});

test('tuần bắt đầu từ thứ Hai', () => {
  assert.equal(A.weekOf('2026-12-14'), '2026-12-14');
  assert.equal(A.weekOf('2026-12-13'), '2026-12-07');
  const w = A.weekly([run('2026-12-13'), run('2026-12-14')], '2026-12-07', '2026-12-14');
  assert.deepEqual(w.map((x: any) => x.km), [10, 10]);
});

test('hiệu quả bỏ qua buổi biến tốc và máy chạy bộ', () => {
  const hard = { z1: 0, z2: 100, z3: 0, z4: 100, z5: 0 };
  assert.equal(A.efficiency([run('2025-01-01'), run('2025-01-02', hard), run('2025-01-03', { type: 'treadmill_running' })]).length, 1);
});

test('Spearman', () => {
  const up = Array.from({ length: 30 }, (_, i) => [i, i ** 3]);
  near(A.spearman(up).r!, 1, 1e-9);
  assert.equal(A.spearman(up.slice(0, 10)).r, null);
  assert.equal(A.spearman(up.map(([x]) => [x, 5])).r, null);
});

test('nền 60 ngày không gồm 7 ngày gần nhất', () => {
  const daily = Array.from({ length: 67 }, (_, i) => ({ day: A.addDays('2026-12-14', -i), hrv: i < 7 ? 40 : 60 + (i % 2) }));
  const b = A.vsBaseline(daily, 'hrv', '2026-12-14')!;
  assert.equal(b.recent, 40); near(b.base!, 60.5, 0.1); assert.ok(b.z < -5);
});

const records = (n: number, f: (i: number) => object) => {
  let dist = 0;
  return Array.from({ length: n }, (_, i) => { const r: any = { t: 1.8e9 + i, hr: 140, speed: 3, alt: 10, cad: 88, ...f(i) }; dist += r.speed; return { ...r, dist }; });
};

test('FIT: giải nén và đọc lại đúng bản ghi', async () => {
  const z = zip('1.fit', encodeFit(records(3600, () => ({}))));
  const rec: any[] = parseFit(await unzipFit(z.buffer.slice(z.byteOffset, z.byteOffset + z.length)));
  assert.equal(rec.length, 3600);
  assert.equal(rec[0].hr, 140); near(rec[0].alt, 10, 0.2); near(rec.at(-1).dist, 10800, 0.1);
  const sp = kmSplits(rec);
  assert.equal(sp.length, 11); near(sp[0].pace, 333.3, 1);
  near(decoupling(rec)!.pct, 0, 0.01);
});

test('FIT: header thời gian nén, trường nhà phát triển, big-endian', () => {
  const base = 1_000_000_000 - (1_000_000_000 % 32) + 30;
  const t = Buffer.alloc(4); t.writeUInt32BE(base);
  const body = Buffer.concat([
    Buffer.from([0x61, 0, 1, 0, 20, 2, 253, 4, 0x86, 3, 1, 2, 1, 0, 2, 0]), // có 1 trường dev 2 byte
    Buffer.from([0x01]), t, Buffer.from([120, 9, 9]),
    Buffer.from([0x42, 0, 1, 0, 20, 1, 3, 1, 2]),
    Buffer.from([0x80 | (2 << 5) | 1, 121]), // offset 1 < 30: quay vòng, tức +3 giây
  ]);
  const head = Buffer.alloc(12); head[0] = 12; head.writeUInt32LE(body.length, 4); head.write('.FIT', 8);
  const f = Buffer.concat([head, body, Buffer.alloc(2)]);
  const rec = parseFit(f.buffer.slice(f.byteOffset, f.byteOffset + f.length));
  assert.deepEqual(rec.map((r: any) => [r.t - base, r.hr]), [[0, 120], [3, 121]]);
});

test('trôi nhịp tim và tạm dừng', () => {
  const rec = records(3600, (i) => ({ hr: i < 1800 ? 140 : 147 }));
  near(decoupling(rec)!.pct, (1 - 140 / 147) * 100, 0.1);
  const paused = rec.map((r, i) => (i > 500 ? { ...r, t: r.t + 600 } : r));
  near(kmSplits(paused)[1].pace, 333.3, 2); // 10 phút nghỉ không tính vào pace
});

test('buổi thiếu thời gian vùng được ước tính từ nhịp tim trung bình', () => {
  const floors = A.zoneFloors([{ sport: 'DEFAULT', zone1Floor: 100, zone2Floor: 120, zone3Floor: 140, zone4Floor: 160, zone5Floor: 180 }]);
  const none = { z1: 0, z2: 0, z3: 0, z4: 0, z5: 0 }, a = run('2025-01-01', { hr: 145, duration: 600, ...none });
  const full = Array.from({ length: 10 }, () => run('2025-01-02', { ...none, z2: 600 }));
  const p = A.pickLoad([...full, a], floors as any);
  assert.equal(p.source, 'edwards'); assert.equal(p.of(a), 30); assert.equal(p.estimated, 1);
});

test('phần lớn buổi thiếu vùng tim: dùng % nhịp tim tối đa cho tất cả, buổi nhẹ vẫn có tải', () => {
  const a = run('2025-01-01', { hr: 100, duration: 3600 }), b = run('2025-01-02', { hr: 180, duration: 3600, z5: 3600 });
  const p = A.pickLoad([a, a, b], null, 200 as any);
  assert.equal(p.source, 'hrmax'); near(p.of(a), 60, 1e-6); near(p.of(b), 300, 1e-6);
  assert.equal(p.of(run('2025-01-03', { hr: 70 })), 0);
});

test('buổi nhập từ file không có tải của Garmin thì quy đổi, không tính là 0', () => {
  const g = Array.from({ length: 19 }, (_, i) => run(`2025-01-${String(i + 1).padStart(2, '0')}`, { hr: 140, duration: 3600, load: 90 }));
  const mine = run('2025-01-20', { hr: 140, duration: 1800, src: 'fit' }), p = A.pickLoad([...g, mine], null, 190 as any);
  assert.equal(p.source, 'garmin'); assert.equal(p.estimated, 1);
  assert.ok(Math.abs(p.of(mine) - 45) < 1e-6);
  assert.equal(p.of(run('2025-01-21', { hr: 140, duration: 1800 })), 0, 'buổi Garmin thiếu tải giữ cách tính cũ');
});

test('nhịp tim nghỉ chỉ tin ngày có đeo khi ngủ', () => {
  const d = A.trustRhr(Array.from({ length: 40 }, (_, i) => ({ day: A.addDays('2026-12-14', -i), steps: 1, rhr: i % 2 ? 82 : 62, sleep_s: i % 2 ? null : 25000 })));
  assert.equal(d[1].rhr, null); assert.equal(d[1].rhr_awake, 82); assert.equal(d[0].rhr, 62);
  assert.deepEqual(A.rhrBias(d), { night: 62, awake: 82, nights: 20 });
  const notes = A.insights({ acts: [], daily: d, series: [], today: '2026-12-14', zones: [{ trainingMethod: 'HR_RESERVE', restingHeartRateUsed: 84 }] } as any);
  assert.ok(notes.some((n: any) => /quá cao/.test(n.title)));
});

test('vùng riêng dùng nhịp tim nghỉ ban đêm, thiếu đêm thì giữ vùng Garmin', () => {
  const config: any = [{ sport: 'RUNNING', maxHeartRateUsed: 184, zone1Floor: 136, zone2Floor: 145, zone3Floor: 155, zone4Floor: 166, zone5Floor: 177 }];
  const nights = (n: number) => A.trustRhr(Array.from({ length: n * 2 }, (_, i) => ({ day: A.addDays('2026-01-01', i), rhr: i % 2 ? 64 : 84, sleep_s: i % 2 ? 25000 : null })));
  const own = A.personalZones(config, nights(10));
  assert.deepEqual(own.floors, [124, 136, 148, 160, 172]); assert.equal(own.own, true);
  assert.deepEqual(A.personalZones(config, nights(6)).floors, [136, 145, 155, 166, 177]);
  assert.equal(A.restingHr([...Array(9)].map((_, i) => ({ day: `2026-01-0${i + 1}`, rhr: 60, sleep_s: 3600 }))), null);
});

test('thời gian vùng từ file: đúng mốc, bỏ lúc tạm dừng, không trộn số của Garmin', () => {
  const rec = [0, 5, 10, 15, 115, 120].map((t, i) => ({ t: 1e9 + t, hr: [100, 123, 124, 160, 160, 200][i] }));
  const hist = hrHistogram(rec);
  assert.equal(hist.split(',').length, 1 + 200 - 123 + 1);
  const z = { floors: [124, 136, 148, 160, 172], own: true };
  assert.deepEqual(A.zoneTimes(hist, z.floors), [5, 0, 0, 5, 5]);
  assert.equal(hrHistogram([{ t: 1 }, { t: 2 }]), '');
  const [a, b, c] = A.applyZones([run('2026-01-01', { hr_hist: hist }), run('2026-01-02', { z1: 999, hr_hist: null }), run('2026-01-03', { hr_hist: '90,600' })], z);
  assert.equal(a.z1, 5);
  assert.equal(b.z1, null); assert.equal(A.noZones(b), true);
  assert.equal(A.noZones(c), false); assert.equal(A.edwardsOrEstimate(c, z.floors), 0);
});

test('đổi vùng không làm đổi tải và không đổi tập buổi chạy đều', () => {
  const acts = [run('2026-01-01', { hr: 105, hr_hist: '105,3600' }), run('2026-01-02', { hr: 160, hr_hist: '160,3600' }), run('2026-01-03', { hr: 160, hr_hist: `140,1800${',0'.repeat(29)},1800` })];
  const result = [[125, 137, 149, 161, 174], [120, 130, 140, 150, 160]].map((floors) => {
    const a = A.applyZones(acts, { floors, own: true, max: 186 } as any), p = A.pickLoad(a, floors as any, 186 as any, true);
    assert.equal(p.source, 'hrmax'); assert.ok(p.of(a[0]) > 50, 'buổi dưới vùng 1 vẫn có tải');
    return [a.map(p.of), A.efficiency(a).map((e: any) => e.day)];
  });
  assert.deepEqual(result[0], result[1]);
  assert.deepEqual(result[0]![1], ['2026-01-01', '2026-01-02']);
});

test('trung vị trượt: đúng như tính trực tiếp, kể cả nhiều buổi một ngày', () => {
  const pts = Array.from({ length: 300 }, (_, i) => ({ day: A.addDays('2025-01-01', Math.floor(i * i / 150)), v: (i * 7919) % 101 }));
  const slow = pts.map((p) => { const w = pts.filter((q) => q.day <= p.day && q.day > A.addDays(p.day, -28)).map((q) => q.v); return { day: p.day, v: w.length >= 3 ? A.median(w) : null }; });
  assert.deepEqual(A.rollingMedian(pts, 'v', 28), slow);
});

test('cân nặng: giảm từ 2% hoặc dưới mức đặt thì cảnh báo, so theo trung bình khoảng', () => {
  const T = '2026-06-30', at = (k: number, weight: number) => ({ day: A.addDays(T, -k), weight });
  const steady = [at(40, 52), at(30, 52.2), at(10, 51.9), at(2, 52.1)];
  assert.equal(A.weightTrend(steady, T)!.alert, null);
  const drop = [at(40, 53), at(30, 53), at(10, 51.8), at(2, 51.8)];
  assert.equal(A.weightTrend(drop, T)!.title, 'Cân nặng đang giảm');
  assert.equal(A.weightTrend(steady, T, 52.5)!.title, 'Cân nặng dưới mức bạn đặt');
  assert.equal(A.weightTrend([at(45, 52)], T, 50)!.title, 'Lâu chưa cân');
  assert.equal(A.weightTrend([at(45, 52)], T)!.alert, null, 'không đặt mức thì không nhắc cân');
  assert.equal(A.weightTrend([], T), null);
});

test('sẵn sàng: nhịp tim nghỉ cao, đau, rất mệt, ngủ ít', async () => {
  const { readiness } = await import('../public/js/ready.js');
  const T = '2026-06-30', nights = Array.from({ length: 20 }, (_, i) => ({ day: A.addDays(T, -20 + i), rhr: 62 + (i % 3), sleep_s: 7 * 3600 }));
  const today = (o: any) => [...nights, { day: T, sleep_s: 7 * 3600, rhr: 63, ...o }];
  const r = (o = {}, extra = {}) => readiness({ daily: today(o), today: T, ...extra });
  assert.equal(r().level, 'go'); assert.equal(r().base, 63);
  assert.equal(r({ rhr: 68 }).level, 'easy');
  assert.equal(r({ rhr: 71 }).level, 'rest');
  assert.equal(r({ sleep_s: 5 * 3600 }).level, 'easy');
  assert.equal(readiness({ daily: nights, today: T }).known, false, 'chưa có số liệu đêm qua');
  const acts = [{ id: 1, day: A.addDays(T, -1) }];
  assert.equal(r({}, { acts, checkins: { 1: { rpe: 5, pain: 2 } } }).level, 'rest');
  assert.equal(r({}, { acts, checkins: { 1: { rpe: 9, pain: 0 } } }).level, 'easy');
  assert.equal(r({}, { acts: [{ id: 1, day: A.addDays(T, -5) }], checkins: { 1: { rpe: 9, pain: 2 } } }).level, 'go', 'cảm nhận cũ không tính');
});

test('sẵn sàng không cần đêm có ngủ: dùng nhịp tim ban ngày, chỉ khuyên tập nhẹ; xu hướng 7 ngày', async () => {
  const { readiness, rhrTrend } = await import('../public/js/ready.js');
  const T = '2026-06-30';
  // 70 ngày không đeo khi ngủ: nhịp tim nghỉ chỉ có số ban ngày (trustRhr chuyển sang rhr_awake).
  const days = (f: (i: number) => number) => A.trustRhr(Array.from({ length: 71 }, (_, i) => ({ day: A.addDays(T, -70 + i), rhr: f(i) })));
  const flat = days(() => 60);
  const r0 = readiness({ daily: flat, today: T });
  assert.equal(r0.known, true); assert.equal(r0.source, 'day'); assert.equal(r0.rhr, 60); assert.equal(r0.base, 60); assert.equal(r0.level, 'go');
  const high = days((i) => (i === 70 ? 75 : 60));
  const r1 = readiness({ daily: high, today: T });
  assert.equal(r1.level, 'easy', 'ban ngày cao 15 nhịp vẫn chỉ khuyên tập nhẹ');
  assert.match(r1.reasons[0], /đo lúc thức/);
  // 7 ngày gần nhất cao dần 4 nhịp: hôm nay bình thường nhưng xu hướng đáng chú ý.
  const rising = days((i) => (i >= 64 && i < 70 ? 64 : 60));
  assert.deepEqual(rhrTrend(rising, T), { week: 63.4, base: 60, diff: 3.4 });
  const r2 = readiness({ daily: rising, today: T });
  assert.equal(r2.level, 'easy'); assert.match(r2.reasons.join(' '), /7 ngày qua/);
  assert.equal(rhrTrend(flat.slice(-10), T), null, 'chưa đủ 14 ngày nền');
  // Đêm có ngủ thì 52, ngày không đeo khi ngủ thì Garmin báo 60: hôm nay 60 lúc thức là bình thường, không phải cao 8 nhịp.
  const mixed = A.trustRhr(Array.from({ length: 71 }, (_, i) => (i % 2 ? { day: A.addDays(T, -70 + i), rhr: 52, sleep_s: 25000 } : { day: A.addDays(T, -70 + i), rhr: 60 })));
  const r3 = readiness({ daily: mixed, today: T });
  assert.equal(r3.source, 'day'); assert.equal(r3.base, 60); assert.equal(r3.diff, 0); assert.equal(r3.level, 'go');
  assert.equal(rhrTrend(mixed, T)!.diff, 0, 'xu hướng không bị lệch vì xen kẽ hai loại ngày');
});

test('nóng ẩm: 0% khi mát, tăng dần theo nhiệt độ + điểm sương', () => {
  assert.equal(A.heatCost(null, 10), null);
  assert.equal(A.heatCost(15, 5), 0);
  const hn = A.heatCost(30, 24)!; // trưa hè Hà Nội: 86 + 75 = 161 °F
  assert.ok(hn > 6 && hn < 6.5, String(hn));
  assert.ok(A.heatCost(20, 14)! < 2);
  assert.equal(A.heatCost(40, 35), 12, 'trên bảng thì giữ mức cao nhất');
  const [e] = A.efficiency([{ id: 1, day: '2026-06-01', type: 'running', hr: 140, speed: 2.5, duration: 1800, wx_temp: 30, wx_dew: 24 }]);
  assert.ok(Math.abs(e.ef_cool / e.ef - (1 + hn / 100)) < 1e-9); assert.equal(e.temp, 30);
});

test('chạy xen đi bộ: tách theo nhịp bước, gộp đoạn ngắn, thiếu nhịp bước thì theo tốc độ', () => {
  // 5 phút đi bộ, rồi 3 × (2 phút chạy + 1 phút đi bộ), mỗi giây một bản ghi; giữa đoạn chạy có 5 giây chậm lại.
  const rec: any[] = [];
  let t = 0, dist = 0;
  const add = (sec: number, v: number, cad: number | undefined) => { for (let i = 0; i < sec; i++) { t++; dist += v; rec.push({ t, dist, cad }); } };
  const plan = (cadRun?: number, cadWalk?: number) => {
    rec.length = 0; t = 0; dist = 0; rec.push({ t: 0, dist: 0 });
    add(300, 1.4, cadWalk);
    for (let k = 0; k < 3; k++) { add(60, 2.4, cadRun); add(5, 1.5, cadWalk); add(55, 2.4, cadRun); add(60, 1.4, cadWalk); }
    return runWalk(rec)!;
  };
  const a = plan(82, 55);
  assert.equal(a.hasCadence, true); assert.equal(a.bouts, 3);
  assert.ok(Math.abs(a.run.sec - 360) <= 3 * 5 + 2, String(a.run.sec)); assert.ok(Math.abs(a.walk.sec - 480) <= 20, String(a.walk.sec));
  assert.ok(Math.abs(a.run.spm! - 164) < 5); assert.ok(Math.abs(a.longest - 120) <= 6);
  const b = plan(undefined, undefined);
  assert.equal(b.hasCadence, false); assert.equal(b.bouts, 3); assert.equal(b.run.spm, null);
});

test('FIT: đọc lap (hiệp) và giữ độ cao trong resample', () => {
  const body: number[] = [
    0x40, 0, 0, 19, 0, 4,
    8, 4, 6, 9, 4, 6, 15, 1, 2, 16, 1, 2,
  ];
  const u32le = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
  body.push(0x00, ...u32le(300_000), ...u32le(100_000), 150, 162);
  body.push(0x00, ...u32le(240_000), ...u32le(100_000), 165, 174);
  const head = [14, 0x20, 0, 8, ...u32le(body.length), 0x2e, 0x46, 0x49, 0x54, 0, 0];
  const buf = new Uint8Array([...head, ...body, 0, 0]).buffer;
  const laps = parseLaps(buf);
  assert.equal(laps.length, 2);
  assert.equal(laps[0].duration, 300); assert.equal(laps[0].dist, 1000); assert.equal(laps[0].hr, 150); assert.equal(laps[0].hrMax, 162);
  assert.equal(Math.round(laps[1].pace!), 240);

  const rec = Array.from({ length: 40 }, (_, i) => ({ t: i, dist: i * 3, hr: 140, alt: 10 + i * 0.5 }));
  const pts = resample(rec, 10);
  assert.ok(pts.length > 0 && pts.every((p) => typeof p.alt === 'number'));
  assert.ok(pts.at(-1)!.alt! > pts[0].alt!);
});

test('giày chạy: cộng km tự động theo ngày, ưu tiên chọn tay và cảnh báo quá mức', () => {
  const shoes = [
    { id: 's1', name: 'Pegasus', from: '2026-01-01', limit: 15, retired: false },
    { id: 's2', name: 'Novablast', from: '2026-06-01', limit: 600, retired: false },
  ];
  const acts = [
    run('2026-02-01', { id: 1, distance: 10000 }),
    run('2026-03-01', { id: 2, distance: 8000 }),
    run('2026-07-01', { id: 3, distance: 12000 }),
    run('2026-07-05', { id: 4, distance: 5000 }), // gán tay về s1
  ];
  const checkins = { 4: { shoe: 's1' } };
  const stats = A.shoeStats(acts, shoes, checkins);
  assert.equal(stats[0].km, 23); assert.equal(stats[0].runs, 3);
  assert.equal(stats[1].km, 12); assert.equal(stats[1].runs, 1);
  const notes = A.insights({ acts, daily: [], series: [], today: '2026-07-10', zones: [], shoes, checkins });
  assert.ok(notes.some((x) => x.level === 'warning' && x.title.includes('Pegasus')));
});

test('cho giày nghỉ: giữ nguyên số km đã chạy, buổi sau đó sang đôi khác', () => {
  const old = { id: 's0', name: 'Đôi xưa', from: '2025-01-01', limit: null, retired: false };
  const s1 = { id: 's1', name: 'Pegasus', from: '2026-01-01', limit: null, retired: true, to: '2026-03-01' };
  const acts = [run('2026-02-01', { id: 1 }), run('2026-03-01', { id: 2 }), run('2026-03-02', { id: 3 })];
  assert.deepEqual(A.shoeStats(acts, [old, s1]).map((x: any) => x.km), [10, 20]);
  assert.deepEqual(A.shoeStats(acts, [s1]).map((x: any) => x.km), [20], 'không còn đôi nào thì buổi sau để trống');
  // Dữ liệu cũ chưa có ngày cho nghỉ: vẫn không được mất km.
  assert.equal(A.shoeStats(acts.slice(0, 2), [{ ...s1, to: undefined }])[0].km, 20);
});

test('huy hiệu Chán Chạy (thành tích ngược)', () => {
  const acts = [
    run('2026-01-05', { id: 1, duration: 1500, z1: 600, z2: 800, z3: 100 }),
    run('2026-01-26', { id: 2, duration: 1500 }), // nghỉ 21 ngày -> comeback (T2)
    run('2026-01-29', { id: 3, duration: 1500 }), // T5
    run('2026-02-02', { id: 4, duration: 1500 }),
    run('2026-02-05', { id: 5, duration: 1500 }),
    run('2026-02-09', { id: 6, duration: 1500 }),
    run('2026-02-12', { id: 7, duration: 1500 }),
  ];
  const checkins = { 1: { rpe: 3 }, 2: { rpe: 5 }, 3: { rpe: 5 }, 4: { rpe: 3 }, 5: { pain: 2 } };
  const got = Object.fromEntries(A.badges({ acts, plan: { pauses: [{ from: '2026-02-15' }] }, checkins }).map((b) => [b.id, b.done]));
  assert.deepEqual(got, { comeback: true, zone2: true, paused: true, streak3: true, checkin5: true, shoe100: false });
});

test('không rủ ra chạy khi hôm nay nên nghỉ hoặc giáo án đang tạm dừng', () => {
  const today = '2026-12-16';
  const nights = (last: object) => Array.from({ length: 40 }, (_, i) => ({ day: A.addDays(today, i - 39), rhr: 50, sleep_s: 7 * 3600, ...(i === 39 ? last : {}) }));
  assert.equal(mayNudge(readiness({ daily: nights({ rhr: 62 }), today }).level), false);
  assert.equal(mayNudge(readiness({ daily: nights({}), today }).level), true);
  assert.equal(mayNudge('go', true), false);
});

test('nhắc nhở kiểu Duolingo theo số ngày chưa chạy', () => {
  assert.equal(A.runNudge([run('2026-12-10')], '2026-12-16'), null);
  const n15 = A.runNudge([run('2026-12-01')], '2026-12-16', [{ id: 's1', name: 'Pegasus 41', from: '2026-01-01', retired: false }]);
  assert.equal(n15?.gap, 15);
  assert.match(n15?.title ?? '', /Pegasus 41/);
  const n70 = A.runNudge([run('2026-10-07')], '2026-12-16');
  assert.equal(n70?.gap, 70);
  assert.match(n70?.title ?? '', /cổ vật/);
});
