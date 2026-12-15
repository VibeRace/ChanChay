import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addDays } from '../public/js/analytics.js';
import * as P from '../public/js/plan.js';

const MON = '2026-12-14', days = [0, 2, 5], CAP = 148;
let id = 0;
const run = (day: string, o = {}): any => ({ id: ++id, day, type: 'running', duration: 1800, hr: 140, ...o });
const week = (k: number, o = {}, which = days) => which.map((d) => run(addDays(MON, k * 7 + d), o));
const plan = (acts: any[], today: string) => P.buildPlan({ start: MON, days }, acts, today, CAP);
const levels = (acts: any[], k: number) => { const p = plan(acts, addDays(MON, k * 7)); return [p.now!.level, p.now!.why]; };

test('chạy đủ thì mỗi tuần một mức, xong ở mức cao nhất', () => {
  const p = plan([], MON);
  assert.deepEqual(p.weeks.map((w: any) => w.level), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(p.next!.state, 'today'); assert.equal(p.finished, null);
  const all = Array.from({ length: 9 }, (_, k) => week(k)).flat();
  assert.equal(plan(all, addDays(MON, 63)).finished, addDays(MON, 49));
  assert.deepEqual(levels(all, 9), [8, 'keep']);
});

test('thời lượng không giảm, không mức nào nhảy quá 25%', () => {
  const total = Array.from({ length: P.TOP }, (_, i) => 2 * P.session(i + 1, false).run + P.session(i + 1, true).run);
  // Mức 6 giữ nguyên tổng số phút chạy, chỉ kéo dài từng đoạn.
  for (let i = 1; i < total.length; i++) assert.ok(total[i]! >= total[i - 1]!, `mức ${i + 1}: ${total}`);
  const minutes = Array.from({ length: P.TOP }, (_, i) => 2 * P.session(i + 1, false).minutes + P.session(i + 1, true).minutes);
  for (let i = 1; i < minutes.length; i++) assert.ok(minutes[i]! / minutes[i - 1]! <= 1.25, `mức ${i + 1}: ${minutes}`);
});

test('điều chỉnh: lỡ một buổi vẫn tăng, ít buổi hoặc nhịp cao thì giữ, tuần trống thì lùi, 4 tuần thì làm lại', () => {
  assert.deepEqual(levels(week(0, {}, [0, 2]), 1), [2, 'up']);
  assert.deepEqual(levels(week(0, {}, [2]), 1), [1, 'few']);
  assert.deepEqual(levels(week(0, { hr: 160 }), 1), [1, 'hot']);
  const three = [week(0), week(1), week(2)].flat();
  assert.deepEqual(levels(three, 4), [3, 'missed']);
  assert.deepEqual(levels(three, 7), [1, 'restart']);
  assert.deepEqual(levels(week(0, { duration: 300 }), 1), [1, 'missed'], 'buổi dưới 10 phút không tính');
  assert.deepEqual(levels(week(0, { type: 'walking' }), 1), [1, 'missed']);
});

test('tỷ lệ vượt trần lấy từ nhịp tim chi tiết', () => {
  assert.equal(P.shareOver([run(MON, { hr: 200, hr_hist: '148,300,100' })], CAP), 0.25);
  assert.equal(P.shareOver([run(MON, { hr: null })], CAP), null);
  assert.equal(P.shareOver([run(MON)], null), null);
});

test('ghép buổi: đúng ngày trước, chạy lệch ngày vẫn tính, buổi đã qua không chạy bù', () => {
  const s = (acts: any[], today: string) => plan(acts, today).now!.sessions.map((x: any) => x.state);
  assert.deepEqual(s([run('2026-12-16')], '2026-12-17'), ['missed', 'done', 'next']);
  assert.deepEqual(s([run('2026-12-15')], '2026-12-15'), ['done', 'next', 'next']);
});

test('ngày bắt đầu và gợi ý ngày chạy', () => {
  assert.equal(P.startFor([0, 2, 5], MON), MON);
  assert.equal(P.startFor([0, 2, 5], '2026-12-15'), '2026-12-21');
  assert.equal(P.startFor([2, 5], '2026-12-16'), MON);
  assert.deepEqual(P.suggestDays([], MON), [1, 3, 5]);
  assert.deepEqual(P.suggestDays([run('2026-12-07'), run('2026-12-09'), run('2026-12-11'), run('2026-11-30')], MON), [0, 2, 4]);
  // Bắt đầu tuần sau: chưa có tuần hiện tại nhưng vẫn có buổi tiếp theo.
  const p = P.buildPlan({ start: '2026-12-21', days }, [], '2026-12-15', CAP);
  assert.equal(p.now, null); assert.equal(p.next!.day, '2026-12-21');
});

test('các lần chạy lại', () => {
  const b = P.comebacks([run('2026-01-01'), run('2026-02-01'), run('2026-02-03'), run('2026-02-10')], CAP, MON);
  assert.deepEqual(b.map((x: any) => [x.day, x.rest, x.kept, x.open]), [['2026-02-01', 31, 1, false]]);
});

test('mỗi mức 2 tuần: đạt hai tuần liền mới tăng', () => {
  const p = (acts: any[], k: number) => { const x = P.buildPlan({ start: MON, days, perLevel: 2 }, acts, addDays(MON, k * 7), CAP).now!; return [x.level, x.why]; };
  assert.deepEqual(p(week(0), 1), [1, 'again']);
  assert.deepEqual(p([week(0), week(1)].flat(), 2), [2, 'up']);
  assert.deepEqual(p([week(0), week(1, {}, [2])].flat(), 2), [1, 'few'], 'tuần thứ hai thiếu buổi thì đếm lại');
  assert.deepEqual(P.buildPlan({ start: MON, days, perLevel: 2 }, [], MON, CAP).weeks.map((w: any) => w.level), [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8]);
});

test('cảm nhận sau buổi: đau rõ thì lùi, hơi đau hoặc rất mệt thì giữ', () => {
  const w0 = week(0), two = w0.concat(week(1));
  const at = (acts: any[], k: number, checkins: any) => { const x = P.buildPlan({ start: MON, days }, acts, addDays(MON, k * 7), CAP, checkins).now!; return [x.level, x.why]; };
  assert.deepEqual(at(w0, 1, {}), [2, 'up']);
  assert.deepEqual(at(w0, 1, { [w0[0]!.id]: { rpe: 5, pain: 0 } }), [2, 'up'], 'cảm nhận bình thường không đổi gì');
  assert.deepEqual(at(w0, 1, { [w0[0]!.id]: { rpe: 9 } }), [1, 'hard']);
  assert.deepEqual(at(w0, 1, { [w0[1]!.id]: { rpe: 5, pain: 1 } }), [1, 'hard']);
  assert.deepEqual(at(two, 2, { [two[4]!.id]: { rpe: 5, pain: 2 } }), [1, 'pain'], 'đang mức 2, tuần đó đau rõ thì về mức 1');
});

test('tạm dừng: tuần có ngày dừng không chấm, quá 3 tuần thì lùi mức', () => {
  const two = [week(0), week(1)].flat();
  const at = (pauses: any[], k: number, acts = two) => { const p = P.buildPlan({ start: MON, days, pauses }, acts, addDays(MON, k * 7), CAP); return [p.now?.level, p.now?.why, p.paused]; };
  // Dừng từ tuần 3 và chưa hẹn ngày: tuần đang dừng giữ mức 3, không vẽ tiếp.
  assert.deepEqual(at([{ from: addDays(MON, 14) }], 2), [3, 'up', true]);
  assert.equal(P.buildPlan({ start: MON, days, pauses: [{ from: addDays(MON, 14) }] }, two, addDays(MON, 14), CAP).next, null);
  // Dừng 1 tuần rồi chạy lại: giữ mức 3; 4 tuần trống trong lúc dừng không bị coi là bỏ tập.
  assert.deepEqual(at([{ from: addDays(MON, 14), to: addDays(MON, 21) }], 3), [3, 'resume', false]);
  assert.deepEqual(at([{ from: addDays(MON, 14), to: addDays(MON, 42) }], 6), [2, 'resumeDown', false]);
  assert.deepEqual(at([{ from: addDays(MON, 14), to: addDays(MON, 77) }], 11), [1, 'resumeDown', false]);
  // Dừng giữa tuần: buổi trước ngày dừng vẫn hiện bình thường, buổi sau là "tạm dừng".
  const mid = P.buildPlan({ start: MON, days, pauses: [{ from: addDays(MON, 1) }] }, [run(MON)], addDays(MON, 1), CAP);
  assert.deepEqual(mid.now!.sessions.map((s: any) => s.state), ['done', 'paused', 'paused']);
});

test('trần nhịp tim: số tự đặt thắng vùng', () => {
  assert.equal(P.capFor({ cap: 140 }, [120, 130, 149, 160, 170]), 140);
  assert.equal(P.capFor({}, [120, 130, 149, 160, 170]), 148);
  assert.equal(P.capFor(null, null), null);
});
