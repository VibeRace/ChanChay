/**
 * Mức sẵn sàng buổi sáng, không cần HRV: nhịp tim nghỉ hôm nay so với mức thường của bạn, xu hướng 7 ngày so với
 * 2 tháng trước, giấc ngủ, và cảm nhận sau các buổi gần đây. Đêm không đeo đồng hồ khi ngủ thì dùng nhịp tim nghỉ
 * Garmin đo ban ngày, nhưng chỉ dùng để khuyên tập nhẹ, không khuyên nghỉ.
 * Quy tắc cố định, cố ý thận trọng vì đang chạy lại sau thời gian nghỉ; không phải tư vấn y tế.
 */
import { addDays, median, restingHr, rhrBias } from './analytics.js';
import { HARD } from './plan.js';

/**
 * Nhịp tim nghỉ của từng ngày quy về thang đo lúc ngủ: ngày không đeo khi ngủ, Garmin đo lúc thức nên cao hơn;
 * trừ đi mức chênh điển hình của chính bạn (`rhrBias`) để so được với nhau.
 */
function scale(daily) {
  const b = rhrBias(daily), offset = b ? b.awake - b.night : 0;
  return { offset, of: (d) => (d?.rhr > 0 ? d.rhr : d?.rhr_awake > 0 ? d.rhr_awake - offset : null) };
}
const valuesIn = (daily, of, from, to) => daily.filter((d) => d.day >= from && d.day <= to).map(of).filter((v) => v != null);

/** Xu hướng: trung bình 7 ngày gần nhất (cần 3 ngày) so với trung vị 60 ngày trước đó (cần 14 ngày), theo thang lúc ngủ. */
export function rhrTrend(daily, today) {
  const { of } = scale(daily);
  const week = valuesIn(daily, of, addDays(today, -6), today), before = valuesIn(daily, of, addDays(today, -66), addDays(today, -7));
  if (week.length < 3 || before.length < 14) return null;
  const w = week.reduce((a, b) => a + b, 0) / week.length, b = median(before);
  return { week: Math.round(w * 10) / 10, base: Math.round(b), diff: Math.round((w - b) * 10) / 10 };
}

export const LEVELS = ['go', 'easy', 'rest'];
/** @type {Record<string, string>} */
export const VERDICT = {
  go: 'Có thể tập như dự định.',
  easy: 'Nên tập nhẹ hơn: rút ngắn buổi hoặc đi bộ nhiều hơn.',
  rest: 'Nên nghỉ hoặc chỉ đi bộ nhẹ hôm nay.',
};
/** @type {Record<string, string>} */
export const MARK = { go: '🟢', easy: '🟡', rest: '🔴' };

/** Có nên rủ ra chạy không: không rủ khi hôm nay nên nghỉ, hoặc giáo án đang tạm dừng (ốm, đau, bận). */
export const mayNudge = (level, paused = false) => level !== 'rest' && !paused;

export function readiness({ daily, acts = [], checkins = {}, today }) {
  const night = daily.find((d) => d.day === today), slept = night?.sleep_s > 0, prior = daily.filter((d) => d.day < today);
  // Mức thường theo thang lúc ngủ; hôm nay chỉ có số đo lúc thức thì so với mức thường lúc thức (cộng lại mức chênh).
  const { offset, of } = scale(daily), asleep = slept && night.rhr > 0, rhr = asleep ? night.rhr : night?.rhr_awake > 0 ? night.rhr_awake : null;
  const any = valuesIn(prior, of, addDays(today, -60), addDays(today, -1));
  const nightBase = restingHr(prior)?.hr ?? (any.length >= 14 ? median(any) : null);
  const base = nightBase == null ? null : Math.round(asleep ? nightBase : nightBase + offset);
  const diff = rhr != null && base != null ? rhr - base : null, trend = rhrTrend(daily, today);
  const felt = (from) => acts.filter((a) => a.day >= addDays(today, -from) && checkins[a.id]).map((a) => checkins[a.id]);
  const pain = Math.max(0, ...felt(2).map((f) => f.pain ?? 0)), hard = felt(1).some((f) => f.rpe >= HARD);
  let level = 0;
  const reasons = [], add = (l, text) => { level = Math.max(level, l); reasons.push(text); };
  if (asleep && diff >= 8) add(2, `Nhịp tim nghỉ đêm qua ${rhr}, cao hơn mức thường (${base}) ${diff} nhịp: có thể đang mệt, thiếu ngủ hoặc sắp ốm.`);
  else if (asleep && diff >= 5) add(1, `Nhịp tim nghỉ đêm qua ${rhr}, cao hơn mức thường (${base}) ${diff} nhịp.`);
  else if (!asleep && diff >= 6) add(1, `Nhịp tim nghỉ hôm nay ${rhr}, cao hơn mức thường lúc thức (${base}) ${diff} nhịp (đo lúc thức nên kém chính xác hơn lúc ngủ).`);
  if (trend && trend.diff >= 3) add(1, `Nhịp tim nghỉ 7 ngày qua trung bình ${trend.week}, cao hơn 2 tháng trước (${trend.base}) ${trend.diff} nhịp: cơ thể có thể chưa hồi phục hết.`);
  if (pain >= 2) add(2, 'Bạn báo đau rõ sau buổi chạy gần đây. Còn đau thì nghỉ, đau kéo dài thì đi khám.');
  else if (pain) add(1, 'Bạn báo hơi đau sau buổi chạy gần đây.');
  if (hard) add(1, 'Buổi chạy gần nhất bạn thấy rất mệt.');
  if (slept && night.sleep_s < 6 * 3600) {
    const min = Math.round((night.sleep_s % 3600) / 60);
    add(1, `Đêm qua chỉ ngủ ${Math.floor(night.sleep_s / 3600)} giờ${min ? ` ${min} phút` : ''}.`);
  }
  return { level: LEVELS[level], rhr, base, diff, sleep: slept ? night.sleep_s : null, known: rhr != null || slept, source: rhr == null ? null : asleep ? 'night' : 'day', trend, reasons };
}
