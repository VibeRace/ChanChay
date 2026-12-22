/**
 * Xét "đơn xin nghỉ chạy" từ câu trả lời của người dùng, không cần Garmin.
 * Giấc ngủ và nhịp tim nghỉ dùng đúng quy tắc của app (`readiness`); ở đây chỉ thêm phần tự khai về cảm giác và chỗ đau.
 * Không có DOM để kiểm thử được bằng Node.
 */
import { addDays } from '../js/analytics.js';
import { LEVELS, VERDICT, readiness } from '../js/ready.js';

/** Mức (0 chạy được, 1 nhẹ thôi, 2 nghỉ) và lý do ghi trên giấy. */
export const FEEL = {
  khoe: { level: 0 },
  luoi: { level: 1, reason: 'Khai thật là chỉ đang lười: chưa đủ điều kiện nghỉ hẳn, nhưng đi bộ cho vui thì duyệt.' },
  met: { level: 1, reason: 'Thấy hơi mệt trong người.' },
  kiet: { level: 2, reason: 'Cả người mệt rã rời.' },
  om: { level: 2, reason: 'Đang ốm: nghỉ tới khi khỏe hẳn rồi hãy chạy lại.' },
};
export const PAIN = {
  khong: { level: 0 },
  hoi: { level: 1, reason: 'Hơi đau: đi nhẹ thôi, đau tăng thì dừng ngay.' },
  ro: { level: 2, reason: 'Đang đau rõ: còn đau thì nghỉ, đau kéo dài thì đi khám.' },
};

/** 4.5 → "4g30", 7 → "7g". */
export const hours = (v) => { const m = Math.round(v * 60); return `${Math.floor(m / 60)}g${m % 60 ? String(m % 60).padStart(2, '0') : ''}`; };

/** Nhịp tim nghỉ chỉ dùng khi có đủ số hôm nay và mức thường, đều trong khoảng hợp lý. */
export function checkHr(rhr, base) {
  if (rhr == null && base == null) return null;
  if (rhr == null || base == null) return 'Cần cả nhịp tim hôm nay và mức bình thường, hoặc để trống cả hai.';
  return [rhr, base].every((v) => v >= 30 && v <= 120) ? null : 'Nhịp tim nghỉ thường nằm trong khoảng 30–120.';
}

/**
 * @param {{ feel: string, pain: string, sleep: number, rhr?: number | null, base?: number | null, today: string }} a
 */
export function assess({ feel, pain, sleep, rhr = null, base = null, today }) {
  const hr = rhr != null && base != null;
  // Dựng 13 đêm trước ở mức bình thường: đủ để app biết "mức thường", chưa đủ để tính xu hướng 2 tháng.
  const prior = hr ? Array.from({ length: 13 }, (_, i) => ({ day: addDays(today, i - 13), rhr: base, sleep_s: 8 * 3600 })) : [];
  const r = readiness({ daily: [...prior, { day: today, sleep_s: sleep * 3600, rhr: hr ? rhr : null }], today });
  const own = [PAIN[pain], FEEL[feel]].filter((x) => x.reason);
  const level = Math.max(LEVELS.indexOf(r.level), ...own.map((x) => x.level));
  return {
    level: LEVELS[level],
    verdict: VERDICT[LEVELS[level]],
    facts: [`Ngủ ${hours(sleep)}`, ...(hr ? [`Nhịp tim nghỉ ${rhr} · thường ${base}`] : [])],
    // Ảnh chỉ đủ chỗ cho hai lý do, nên lý do nặng nhất đứng trước.
    reasons: [...own.filter((x) => x.level === 2).map((x) => x.reason), ...r.reasons, ...own.filter((x) => x.level < 2).map((x) => x.reason)],
  };
}
