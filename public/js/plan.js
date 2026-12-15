/**
 * Giáo án chạy lại sau khi nghỉ dài. Hàm thuần: cùng lịch sử buổi chạy (và cảm nhận sau buổi) thì luôn ra cùng giáo án,
 * nên chỉ cần lưu ngày bắt đầu, các thứ trong tuần, số tuần mỗi mức, trần nhịp tim và các lần tạm dừng.
 */
import { addDays, diffDays, isRun, sum, weekOf } from './analytics.js';

/** Mỗi mức: [số lần, phút chạy, phút đi bộ] cho buổi thường và buổi dài. Đi bộ 0 nghĩa là chạy liên tục. */
const LEVELS = [
  { easy: [6, 2, 1], long: [7, 2, 1] },
  { easy: [5, 3, 1], long: [6, 3, 1] },
  { easy: [4, 4, 1], long: [5, 4, 1] },
  { easy: [4, 5, 1], long: [5, 5, 1] },
  { easy: [3, 7, 1], long: [4, 7, 1] },
  { easy: [2, 10, 1], long: [3, 10, 1] },
  { easy: [1, 25, 0], long: [2, 16, 1] },
  { easy: [1, 30, 0], long: [1, 40, 0] },
];
export const TOP = LEVELS.length;
/** Giờ nhắc mặc định. */
export const REMIND_AT = 16;
const WARM = 5; // phút đi bộ trước và sau mỗi buổi
const HOT = 1 / 3; // quá một phần ba thời gian trên trần nhịp tim thì chưa tăng mức
const MIN_RUN = 10 * 60; // buổi ngắn hơn 10 phút không được tính
/** Cảm nhận sau buổi: mức mệt (thang 1–10) và đau. */
export const RPE = [[3, 'Dễ'], [5, 'Vừa'], [7, 'Mệt'], [9, 'Rất mệt']];
export const PAIN = [[0, 'Không đau'], [1, 'Hơi đau'], [2, 'Đau rõ']];
export const HARD = 9; // từ mức này trở lên là "rất mệt"
/** Trần nhịp tim: số người dùng tự đặt, không thì hết vùng 2 của họ. */
export const capFor = (plan, floors) => plan?.cap ?? (floors ? floors[2] - 1 : null);
/** Ngày `day` có nằm trong một lần tạm dừng không. Lần tạm dừng chưa kết thúc có `to` rỗng. */
/** @param {{ from: string, to?: string }[]} pauses @param {string} day */
export const pausedOn = (pauses = [], day) => pauses.some((p) => day >= p.from && (!p.to || day < p.to));

export function session(level, long) {
  const [n, run, walk] = LEVELS[level - 1][long ? 'long' : 'easy'];
  return { long, run: n * run, minutes: n * (run + walk) + 2 * WARM,
    text: `${WARM}′ đi bộ nhanh, ${walk ? `${n} × (${run}′ chạy + ${walk}′ đi bộ)` : `${run}′ chạy liên tục`}, ${WARM}′ đi bộ` };
}

/** Tỷ lệ thời gian của các buổi nằm trên trần nhịp tim; null nếu không buổi nào có nhịp tim. */
export function shareOver(runs, cap) {
  let over = 0, total = 0;
  for (const a of runs) {
    if (a.hr_hist) {
      const [lo, ...sec] = a.hr_hist.split(',').map(Number);
      total += sum(sec); over += sum(sec.filter((_, i) => lo + i > cap));
    } else if (a.hr > 0) { total += a.duration; over += a.hr > cap ? a.duration : 0; }
  }
  return cap && total ? over / total : null;
}

const counted = (acts) => acts.filter((a) => isRun(a) && a.duration >= MIN_RUN);
/** Số buổi tối thiểu để được tăng mức: cho phép lỡ một buổi, nhưng không dưới 2. */
const needed = (days) => Math.max(2, days.length - 1);

/** Ghép buổi đã chạy vào lịch: cùng ngày trước, còn dư thì lấp buổi sớm nhất chưa có. Không bắt chạy bù. */
function match(sessions, runs, today) {
  const left = [...runs];
  const take = (s, i) => { if (i >= 0) s.act = left.splice(i, 1)[0]; };
  for (const s of sessions) take(s, left.findIndex((a) => a.day === s.day));
  for (const s of sessions) if (!s.act && left.length) take(s, 0);
  for (const s of sessions) s.state = s.act ? 'done' : s.day < today ? 'missed' : s.day === today ? 'today' : 'next';
  return sessions;
}

/**
 * `checkins` là cảm nhận sau buổi theo id hoạt động: { rpe, pain }. Đau rõ thì lùi một mức; hơi đau hoặc rất mệt thì giữ mức.
 * Tuần có ngày tạm dừng không được chấm; tạm dừng từ 3 tuần thì mỗi 3 tuần lùi một mức khi chạy lại.
 * @param {{ start: string, days: number[], perLevel?: number, pauses?: { from: string, to?: string }[] }} plan
 * @param {any[]} acts @param {string} today @param {number | null} cap @param {Record<string, { rpe?: number, pain?: number }>} [checkins]
 */
export function buildPlan({ start, days, perLevel = 1, pauses = [] }, acts, today, cap, checkins = {}) {
  const runs = counted(acts), thisWeek = weekOf(today), weeks = [];
  let level = 1, why = 'start', empty = 0, streak = 0, held = 0, finished = null;
  for (let w = start; ; w = addDays(w, 7)) {
    const phase = w < thisWeek ? 'past' : w === thisWeek ? 'now' : 'next';
    const touched = Array.from({ length: 7 }, (_, d) => addDays(w, d)).some((d) => pausedOn(pauses, d));
    if (!touched && held) { const drop = Math.floor(held / 3); level = Math.max(1, level - drop); why = drop ? 'resumeDown' : 'resume'; held = 0; streak = 0; }
    const mine = runs.filter((a) => weekOf(a.day) === w);
    /** @type {any[]} */
    const plan = days.map((d, i) => ({ day: addDays(w, d), ...session(level, i === days.length - 1) }));
    match(plan.filter((s) => !pausedOn(pauses, s.day)), mine, today);
    for (const s of plan) if (pausedOn(pauses, s.day)) s.state = 'paused';
    const feel = mine.map((a) => checkins[a.id]).filter(Boolean), pain = Math.max(0, ...feel.map((f) => f.pain ?? 0)), hard = feel.some((f) => f.rpe >= HARD);
    const share = shareOver(mine, cap), row = { week: w, level, why, phase, sessions: plan, runs: mine.length, minutes: sum(mine.map((a) => a.duration)) / 60, share, paused: touched, pain, hard };
    weeks.push(row);
    if (touched) {
      held++; empty = 0; why = 'paused';
      // Đang tạm dừng mà chưa hẹn ngày chạy lại: không vẽ lộ trình phía trước.
      if (phase !== 'past' && pauses.some((p) => !p.to)) break;
      continue;
    }
    // Tuần chưa qua thì giả định chạy đủ, để vẽ được lộ trình phía trước.
    const ok = phase !== 'past' || (mine.length >= needed(days) && !(share > HOT) && !pain && !hard);
    empty = phase === 'past' && !mine.length ? empty + 1 : 0;
    if (phase === 'past' && pain >= 2) { why = 'pain'; level = Math.max(1, level - 1); streak = 0; }
    else if (ok) {
      if (level === TOP) { if (phase === 'past') finished ??= w; else break; }
      streak++;
      if (level === TOP) why = 'keep';
      else if (streak >= perLevel) { why = 'up'; level++; streak = 0; }
      else why = 'again';
    } else {
      streak = 0;
      if (empty >= 4) { why = 'restart'; level = 1; }
      else if (empty) { why = 'missed'; level = Math.max(1, level - 1); }
      else why = mine.length < needed(days) ? 'few' : share > HOT ? 'hot' : 'hard';
    }
  }
  const all = weeks.flatMap((x) => x.sessions);
  return { weeks, now: weeks.find((x) => x.phase === 'now') ?? null, finished, paused: pausedOn(pauses, today), next: all.find((s) => s.state === 'today' || s.state === 'next') ?? null };
}

export const WHY = {
  start: 'Tuần đầu, bắt đầu ngắn và nhẹ.',
  up: 'Tăng một mức vì tuần trước đủ buổi và nhịp tim ổn.',
  again: 'Tuần trước đạt; theo cài đặt mỗi mức 2 tuần, tuần này giữ mức để cơ thể quen dần.',
  hard: 'Giữ nguyên mức vì tuần trước có buổi bạn thấy rất mệt hoặc hơi đau.',
  pain: 'Lùi một mức vì tuần trước bạn báo đau rõ. Nếu vẫn còn đau, hãy tạm dừng giáo án và đi khám.',
  paused: 'Giáo án đang tạm dừng.',
  resume: 'Chạy lại sau khi tạm dừng, giữ mức cũ.',
  resumeDown: 'Chạy lại sau khi tạm dừng từ 3 tuần trở lên nên lùi mức.',
  keep: 'Đã tới mức cao nhất của giáo án, giữ nguyên.',
  hot: 'Giữ nguyên mức vì hơn một phần ba thời gian tuần trước vượt trần nhịp tim. Hãy chạy chậm lại hoặc đi bộ sớm hơn.',
  few: 'Giữ nguyên mức vì tuần trước chưa đủ buổi. Không cần chạy bù.',
  missed: 'Lùi một mức vì tuần trước không chạy.',
  restart: 'Bắt đầu lại từ mức 1 vì đã 4 tuần không chạy.',
};

/** Ba ngày hay chạy nhất mà không liền nhau, tính từ 2 năm gần đây. 0 là thứ Hai. */
export function suggestDays(acts, today) {
  const n = Array(7).fill(0);
  for (const a of counted(acts)) if (a.day > addDays(today, -730)) n[diffDays(weekOf(a.day), a.day)]++;
  let best = [1, 3, 5], score = n[1] + n[3] + n[5];
  for (let a = 0; a < 7; a++) for (let b = a + 2; b < 7; b++) for (let c = b + 2; c < 7; c++) {
    if (a + 7 - c >= 2 && n[a] + n[b] + n[c] > score) { best = [a, b, c]; score = n[a] + n[b] + n[c]; }
  }
  return best;
}
/** Tuần này nếu chưa lỡ buổi nào, không thì thứ Hai tới. */
export const startFor = (days, today) => (addDays(weekOf(today), days[0]) >= today ? weekOf(today) : addDays(weekOf(today), 7));

/** Những lần chạy lại sau ít nhất `gap` ngày nghỉ, và giữ được mấy tuần liền có từ 2 buổi. */
export function comebacks(acts, cap, today, gap = 21) {
  const runs = acts.filter(isRun), out = [];
  runs.forEach((a, i) => {
    const rest = i ? diffDays(runs[i - 1].day, a.day) : 0;
    if (rest < gap) return;
    let kept = 0;
    while (new Set(runs.filter((r) => { const k = diffDays(a.day, r.day); return k >= kept * 7 && k < kept * 7 + 7; }).map((r) => r.day)).size >= 2) kept++;
    out.push({ id: a.id, day: a.day, rest, minutes: a.duration / 60, hr: a.hr, over: shareOver([a], cap), kept, open: diffDays(a.day, today) < (kept + 1) * 7 });
  });
  return out;
}
