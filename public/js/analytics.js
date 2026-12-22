/** Các phép phân tích. Hàm thuần, không đụng DOM, kiểm thử bằng `npm test`. */

const DAY = 864e5;
export const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
export const diffDays = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
/** Thứ Hai của tuần chứa ngày d. */
export const weekOf = (d) => addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));

const num = (x) => typeof x === 'number' && Number.isFinite(x);
export const sum = (a) => a.reduce((s, x) => s + x, 0);
export const mean = (a) => (a.length ? sum(a) / a.length : null);
export const sd = (a) => { if (a.length < 2) return null; const m = mean(a); return Math.sqrt(sum(a.map((x) => (x - m) ** 2)) / (a.length - 1)); };
export const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), i = s.length >> 1; return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2; };

export const unpack = ({ cols, rows }) => rows.map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i]])));
export const isRun = (a) => /run/.test(a.type ?? '');
const zones = (a) => [a.z1, a.z2, a.z3, a.z4, a.z5].map((z) => z ?? 0);

// ---------- Tải tập luyện ----------

/** TRIMP Edwards: số phút trong mỗi vùng nhân hệ số 1–5. */
export const edwards = (a) => sum(zones(a).map((z, i) => (z / 60) * (i + 1)));
// Có file mà mọi vùng bằng 0 nghĩa là cả buổi dưới vùng 1, không phải thiếu số liệu.
export const noZones = (a) => a.hr > 0 && a.duration > 0 && !a.hr_known && !sum(zones(a));
/** Buổi có nhịp tim nhưng thiếu thời gian vùng: coi cả buổi nằm ở vùng của nhịp tim trung bình. */
export function edwardsOrEstimate(a, floors) {
  if (!noZones(a) || !floors) return edwards(a);
  return (a.duration / 60) * floors.filter((f) => a.hr >= f).length;
}
export function zoneFloors(config) {
  const z = config?.find((c) => c.sport === 'RUNNING') ?? config?.find((c) => c.sport === 'DEFAULT') ?? config?.[0];
  const f = z && [1, 2, 3, 4, 5].map((i) => z[`zone${i}Floor`]);
  return f?.every((x) => x > 0) ? f : null;
}

/**
 * Nhịp tim nghỉ thật: trung vị của 30 đêm gần nhất có ngủ từ 3 giờ, dữ liệu đã qua `trustRhr`.
 * Đêm đeo đồng hồ có thể thưa nên lấy theo số đêm, không theo số ngày. Dưới 7 đêm thì chưa đủ tin.
 */
export function restingHr(daily) {
  const n = daily.filter((d) => num(d.rhr) && d.sleep_s >= 3 * 3600).slice(-30);
  return n.length >= 7 ? { hr: Math.round(median(n.map((d) => d.rhr))), nights: n.length, from: n[0].day, to: n.at(-1).day } : null;
}

const RESERVE = [0.5, 0.6, 0.7, 0.8, 0.9];
/**
 * Vùng theo dự trữ nhịp tim (Karvonen), cùng các mốc 50–90% như Garmin nhưng dùng nhịp tim nghỉ đo lúc ngủ.
 * Không đủ đêm hoặc không có nhịp tối đa thì giữ vùng của Garmin. Một bộ vùng cho cả lịch sử để các năm so được với nhau.
 */
export function personalZones(config, daily, set = {}) {
  // `set`: nhịp tối đa / nhịp nghỉ người dùng tự nhập (bản desktop), thay cho số của Garmin và số đo lúc ngủ.
  const garmin = zoneFloors(config), max = set.max ?? config?.find((c) => c.maxHeartRateUsed > 0)?.maxHeartRateUsed ?? null;
  const rest = set.rest ? { hr: set.rest, set: true } : restingHr(daily), mine = { max: set.max != null, rest: !!set.rest };
  if (!rest || !max || max - rest.hr < 60) return { floors: garmin, own: false, garmin, max, rest, mine };
  return { floors: RESERVE.map((p) => Math.round(rest.hr + p * (max - rest.hr))), own: true, garmin, max, rest, mine };
}

/** Chia lại thời gian từng vùng từ số giây ở mỗi mức nhịp tim. */
export function zoneTimes(hist, floors) {
  if (!hist) return null;
  const [lo, ...sec] = hist.split(',').map(Number), z = [0, 0, 0, 0, 0];
  sec.forEach((s, i) => { const k = floors.filter((f) => lo + i >= f).length; if (k) z[k - 1] += s; });
  return z;
}
/** Mốc cường độ ngưỡng của Daniels (88% nhịp tối đa). Không dùng ranh giới vùng, để đổi vùng không đổi tập buổi được so sánh. */
const HARD = 0.88;
function shareAbove(hist, hr) {
  if (!hist) return null;
  const [lo, ...sec] = hist.split(',').map(Number), t = sum(sec);
  return t ? sum(sec.filter((_, i) => lo + i >= hr)) / t : null;
}
/**
 * Gắn thời gian vùng theo bộ vùng đang dùng. Khi vùng là của app, số của Garmin bị bỏ vì chia theo mốc khác:
 * buổi chưa có file được coi là thiếu vùng, không trộn hai cách chia.
 */
export const applyZones = (acts, { floors, own, max = null }) => (floors ? acts.map((a) => {
  const z = zoneTimes(a.hr_hist, floors) ?? (own ? [null, null, null, null, null] : null);
  return z ? { ...a, hr_known: !!a.hr_hist, hard: max ? shareAbove(a.hr_hist, HARD * max) : null, z1: z[0], z2: z[1], z3: z[2], z4: z[3], z5: z[4] } : a;
}) : acts);

/**
 * Tải theo phần trăm nhịp tim tối đa: cùng hệ số 1–5 của Edwards (50% → 1, 90% → 5) nhưng nội suy liên tục
 * từ nhịp tim trung bình. Không phụ thuộc cách chia vùng trên Garmin, và chỉ cần nhịp tim trung bình.
 */
export const hrMaxLoad = (a, max) => (a.hr > 0 && a.duration > 0 ? (a.duration / 60) * Math.min(5, Math.max(0, (a.hr / max - 0.4) * 10)) : 0);

/**
 * Chọn MỘT thang đo cho toàn bộ lịch sử: trộn nhiều thang sẽ tạo bước nhảy giả trong CTL.
 * Ưu tiên tải của Garmin, rồi thời gian vùng tim, mỗi loại phải có ở ≥ 90% số buổi; còn lại dùng % nhịp tim tối đa.
 * Với vùng riêng (`own`) cũng dùng % nhịp tim tối đa: Edwards cho 0 điểm dưới vùng 1 nên bỏ sót đi bộ và chạy rất nhẹ,
 * và tải không bị nhảy mỗi khi nhịp tim nghỉ thay đổi.
 */
export function pickLoad(acts, floors = null, hrMax = null, own = false) {
  const withHr = acts.filter((a) => a.hr), share = (f) => (withHr.length ? withHr.filter(f).length / withHr.length : 0);
  const max = hrMax || Math.max(0, ...withHr.map((a) => a.hr_max ?? 0)) || 190;
  const source = share((a) => num(a.load)) >= 0.9 ? 'garmin' : !own && share((a) => !noZones(a)) >= 0.9 ? 'edwards' : 'hrmax';
  // Buổi nhập từ file không có tải của Garmin: quy đổi từ % nhịp tối đa theo tỷ lệ thường gặp ở các buổi có cả hai.
  const k = source === 'garmin' ? median(withHr.filter((a) => a.load > 0 && hrMaxLoad(a, max) > 0).map((a) => a.load / hrMaxLoad(a, max))) ?? 1 : 1;
  const imported = (a) => a.src === 'fit' && !num(a.load);
  const of = { garmin: (a) => a.load ?? (imported(a) ? k * hrMaxLoad(a, max) : 0), edwards: (a) => edwardsOrEstimate(a, floors), hrmax: (a) => hrMaxLoad(a, max) }[source];
  return { source, of, max, estimated: source === 'edwards' && floors ? acts.filter(noZones).length : source === 'garmin' ? withHr.filter(imported).length : 0, missing: acts.filter((a) => !a.hr && !num(a.load)).length };
}

/**
 * CTL (42 ngày) và ATL (7 ngày) là trung bình mũ của tải ngày; TSB = CTL − ATL của hôm trước.
 * 42 ngày đầu chưa đủ lịch sử nên đánh dấu `warmup`.
 */
export function loadSeries(acts, loadOf, today) {
  if (!acts.length) return [];
  const byDay = new Map();
  for (const a of acts) byDay.set(a.day, (byDay.get(a.day) ?? 0) + loadOf(a));
  const start = acts.reduce((m, a) => (a.day < m ? a.day : m), today);
  const out = [];
  let ctl = 0, atl = 0;
  const kc = 1 - Math.exp(-1 / 42), ka = 1 - Math.exp(-1 / 7);
  for (let d = start, i = 0; d <= today; d = addDays(d, 1), i++) {
    const load = byDay.get(d) ?? 0, tsb = ctl - atl;
    ctl += (load - ctl) * kc; atl += (load - atl) * ka;
    out.push({ day: d, load, ctl, atl, tsb, warmup: i < 42 });
  }
  return out;
}

/** Tỷ lệ tải 7 ngày / 28 ngày, độ đơn điệu và strain (Foster) tính tới `day`. */
export function loadBalance(series, day) {
  const i = series.findIndex((s) => s.day === day);
  if (i < 27) return null;
  const l7 = series.slice(i - 6, i + 1).map((s) => s.load), l28 = series.slice(i - 27, i + 1).map((s) => s.load);
  const m7 = mean(l7), m28 = mean(l28), s7 = sd(l7);
  return { week: sum(l7), ratio: m28 > 0 ? m7 / m28 : null, monotony: s7 > 0 ? m7 / s7 : null, strain: s7 > 0 ? sum(l7) * (m7 / s7) : null };
}

export function weekly(acts, from, to) {
  const map = new Map();
  for (let w = weekOf(from); w <= to; w = addDays(w, 7)) map.set(w, { week: w, km: 0, hours: 0, runs: 0, elev: 0, long: 0, z: [0, 0, 0, 0, 0] });
  for (const a of acts) {
    const w = map.get(weekOf(a.day));
    if (!w) continue;
    const km = (a.distance ?? 0) / 1000;
    w.km += km; w.hours += (a.duration ?? 0) / 3600; w.runs++; w.elev += a.elev_gain ?? 0; w.long = Math.max(w.long, km);
    zones(a).forEach((z, i) => { w.z[i] += z / 3600; });
  }
  return [...map.values()];
}

/** Tỷ lệ thời gian dễ (Z1–2) / vừa (Z3) / nặng (Z4–5). */
export function intensity(acts) {
  const z = [0, 0, 0, 0, 0];
  for (const a of acts) zones(a).forEach((s, i) => { z[i] += s; });
  const t = sum(z);
  return t ? { easy: (z[0] + z[1]) / t, mid: z[2] / t, hard: (z[3] + z[4]) / t, hours: t / 3600, z: z.map((s) => s / t) } : null;
}

// ---------- Phong độ ----------

/**
 * Hệ số hiệu quả: mét đi được mỗi nhịp tim. Ưu tiên tốc độ đã quy đổi độ dốc.
 * Chỉ lấy buổi chạy đều, ≥ 20 phút, không phải máy chạy bộ, vì biến tốc và GPS trong nhà làm sai lệch.
 */
// Quy ước phổ biến cho người chạy: cộng nhiệt độ và điểm sương (°F); trên 100 thì pace chậm đi theo bảng này (%).
const HEAT = [[100, 0], [110, 0.5], [120, 1], [130, 2], [140, 3], [150, 4.5], [160, 6], [170, 8], [180, 10], [190, 12]];
/** Phần trăm chậm đi vì nóng ẩm so với trời mát; null nếu thiếu số. */
export function heatCost(temp, dew) {
  if (!num(temp) || !num(dew)) return null;
  const f = ((temp + dew) * 9) / 5 + 64;
  if (f <= HEAT[0][0]) return 0;
  const i = HEAT.findIndex(([x]) => x >= f);
  if (i < 0) return HEAT.at(-1)[1];
  const [x0, y0] = HEAT[i - 1], [x1, y1] = HEAT[i];
  return y0 + ((f - x0) / (x1 - x0)) * (y1 - y0);
}

export function efficiency(acts) {
  return acts.filter((a) => isRun(a) && !/treadmill|indoor|virtual/.test(a.type) && a.hr > 60 && a.speed > 0 && a.duration >= 1200)
    .filter((a) => { if (num(a.hard)) return a.hard < 0.25; const z = zones(a), t = sum(z); return !t || (z[3] + z[4]) / t < 0.25; })
    .map((a) => {
      const ef = ((a.gap_speed || a.speed) * 60) / a.hr, heat = heatCost(a.wx_temp, a.wx_dew);
      // Nhiệt độ: ưu tiên số của trạm thời tiết; cảm biến đồng hồ bị thân nhiệt kéo lên.
      const temp = num(a.wx_temp) ? a.wx_temp : num(a.temp_max) && num(a.temp_min) ? (a.temp_max + a.temp_min) / 2 : null;
      return { id: a.id, day: a.day, name: a.name, ef, heat, ef_cool: heat == null ? null : ef * (1 + heat / 100), hr: a.hr, speed: a.speed, temp };
    });
}

/** Trung vị trượt theo ngày lịch. `pts` phải xếp theo ngày: cửa sổ chỉ trượt tới nên không quét lại từ đầu. */
export function rollingMedian(pts, key, days, min = 3) {
  let lo = 0, hi = 0;
  return pts.map((p) => {
    const after = addDays(p.day, -days);
    while (hi < pts.length && pts[hi].day <= p.day) hi++;
    while (pts[lo].day <= after) lo++;
    return { day: p.day, v: hi - lo >= min ? median(pts.slice(lo, hi).map((q) => q[key])) : null };
  });
}

// Công thức Daniels & Gilbert; v tính bằng m/phút, t bằng phút.
const vo2At = (v) => -4.6 + 0.182258 * v + 0.000104 * v * v;
const pctAt = (t) => 0.8 + 0.1894393 * Math.exp(-0.012778 * t) + 0.2989558 * Math.exp(-0.1932605 * t);
export const vdot = (meters, seconds) => { const t = seconds / 60; return vo2At(meters / t) / pctAt(t); };
export function predict(vd, meters) {
  let lo = meters / 10, hi = meters / 1; // giây
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (vdot(meters, mid) > vd) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}
/** Tốc độ (m/phút) ứng với một phần VDOT. */
const speedFor = (vd, pct) => (-0.182258 + Math.sqrt(0.182258 ** 2 + 4 * 0.000104 * (4.6 + vd * pct))) / (2 * 0.000104);
export function trainingPaces(vd) {
  const p = (pct) => 60000 / speedFor(vd, pct); // giây/km
  return [
    { key: 'E', name: 'Chạy nhẹ', slow: p(0.62), fast: p(0.7) },
    { key: 'M', name: 'Marathon', slow: predict(vd, 42195) / 42.195, fast: predict(vd, 42195) / 42.195 },
    { key: 'T', name: 'Ngưỡng', slow: p(0.86), fast: p(0.88) },
    { key: 'I', name: 'Biến tốc', slow: p(0.95), fast: p(1) },
  ];
}

export const DISTANCES = [[400, '400 m'], [1000, '1 km'], [1609, '1 dặm'], [5000, '5 km'], [10000, '10 km'], [21098, 'Bán marathon'], [42195, 'Marathon']];
export function bests(acts, from = '') {
  return DISTANCES.map(([m, label]) => {
    const a = acts.filter((x) => isRun(x) && x.day >= from && x[`b${m}`] > 0).sort((x, y) => x[`b${m}`] - y[`b${m}`])[0];
    return { m, label, time: a?.[`b${m}`] ?? null, day: a?.day ?? null, id: a?.id ?? null };
  });
}

/** VDOT cao nhất từ đoạn nhanh nhất ≥ 5 km trong `days` ngày. Chạy tập thường cho kết quả thấp hơn khả năng thi đấu. */
export function currentVdot(acts, today, days = 90) {
  const c = bests(acts, addDays(today, -days)).filter((b) => b.time && b.m >= 5000).map((b) => ({ ...b, vdot: vdot(b.m, b.time) }));
  const best = c.sort((a, b) => b.vdot - a.vdot)[0];
  // Ít chạy dài gần đây: lùi về một năm, kèm `days` để giao diện nói rõ là số cũ.
  return best ? { ...best, days } : days < 365 ? currentVdot(acts, today, 365) : null;
}

// ---------- Hồi phục ----------

/**
 * Không đeo đồng hồ khi ngủ thì "nhịp tim nghỉ" của Garmin lấy từ lúc thức, cao hơn thật nhiều nhịp.
 * Chỉ giữ giá trị của ngày có dữ liệu ngủ; số gốc chuyển sang `rhr_awake`.
 */
export const trustRhr = (daily) => daily.map((d) => (d.sleep_s > 0 || d.rhr == null ? d : { ...d, rhr: null, rhr_awake: d.rhr }));
/** Chênh lệch giữa hai loại ngày, khi đủ số liệu để so. */
export function rhrBias(daily) {
  const night = daily.map((d) => d.rhr).filter(num), awake = daily.map((d) => d.rhr_awake).filter(num);
  return night.length >= 10 && awake.length >= 10 ? { night: median(night), awake: median(awake), nights: night.length } : null;
}

/** So trung bình 7 ngày gần nhất với nền 60 ngày trước đó, tính bằng số độ lệch chuẩn. */
export function vsBaseline(daily, key, today, transform = (x) => x) {
  const pick = (a, b) => daily.filter((d) => d.day > a && d.day <= b && num(d[key])).map((d) => d[key]);
  const recent = pick(addDays(today, -7), today), base = pick(addDays(today, -67), addDays(today, -7));
  if (recent.length < 4 || base.length < 30) return null;
  const s = sd(base.map(transform));
  return { recent: mean(recent), base: mean(base), z: s > 0 ? (mean(recent.map(transform)) - mean(base.map(transform))) / s : 0, n: base.length };
}

// ---------- Tương quan ----------

const ranks = (a) => {
  const idx = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]), r = [];
  for (let i = 0; i < idx.length;) {
    let j = i;
    while (j < idx.length && idx[j][0] === idx[i][0]) j++;
    for (let k = i; k < j; k++) r[idx[k][1]] = (i + j - 1) / 2;
    i = j;
  }
  return r;
};
/** Spearman kèm khoảng tin cậy 95% (biến đổi Fisher). */
export function spearman(pairs) {
  const p = pairs.filter(([x, y]) => num(x) && num(y)), n = p.length;
  if (n < 20) return { n, r: null };
  const x = ranks(p.map((q) => q[0])), y = ranks(p.map((q) => q[1])), mx = mean(x), my = mean(y);
  const den = Math.sqrt(sum(x.map((v) => (v - mx) ** 2)) * sum(y.map((v) => (v - my) ** 2)));
  if (!den) return { n, r: null };
  const r = sum(x.map((v, i) => (v - mx) * (y[i] - my))) / den;
  const z = Math.atanh(Math.max(-0.999, Math.min(0.999, r))), se = 1.06 / Math.sqrt(n - 3);
  return { n, r, lo: Math.tanh(z - 1.96 * se), hi: Math.tanh(z + 1.96 * se) };
}

export function relations(acts, daily, series) {
  const d = new Map(daily.map((x) => [x.day, x])), load = new Map(series.map((s) => [s.day, s.load]));
  const ef = efficiency(acts);
  // Trừ trung vị 42 ngày để xét "hôm đó tốt hay kém hơn bình thường", tách khỏi xu hướng thể lực dài hạn.
  const base = rollingMedian(ef, 'ef', 42, 5);
  const dev = ef.map((e, i) => ({ ...e, dev: base[i].v ? e.ef / base[i].v - 1 : null }));
  const row = (label, hint, pairs) => ({ label, hint, ...spearman(pairs) });
  const night = daily.filter((x) => num(x.rhr)), nb = rollingMedian(night, 'rhr', 42, 5);
  const rdev = night.map((x, i) => ({ day: x.day, sleep: x.sleep_s, dev: nb[i].v ? x.rhr - nb[i].v : null }));
  return [
    row('Tải hôm trước → nhịp tim nghỉ', 'Tập nặng có làm nhịp tim nghỉ tăng không', rdev.map((x) => [load.get(addDays(x.day, -1)), x.dev])),
    row('Số giờ ngủ → nhịp tim nghỉ', 'Ngủ nhiều có đi cùng nhịp tim nghỉ thấp không', rdev.map((x) => [x.sleep, x.dev])),
    row('Số giờ ngủ → hiệu quả buổi chạy', 'Ngủ nhiều có giúp chạy hiệu quả hơn không', dev.map((e) => [d.get(e.day)?.sleep_s, e.dev])),
    row('Tải hôm trước → HRV đêm đó', 'Tập nặng có làm HRV giảm không', daily.map((x) => [load.get(addDays(x.day, -1)), x.hrv])),
    row('Số giờ ngủ → HRV', 'Ngủ nhiều có đi cùng HRV cao không', daily.map((x) => [x.sleep_s, x.hrv])),
    row('HRV sáng → hiệu quả buổi chạy', 'HRV có báo trước buổi chạy tốt không', dev.map((e) => [d.get(e.day)?.hrv, e.dev])),
    row('Điểm ngủ → hiệu quả buổi chạy', 'Ngủ ngon có giúp chạy hiệu quả hơn không', dev.map((e) => [d.get(e.day)?.sleep_score, e.dev])),
    row('Nhiệt độ → hiệu quả buổi chạy', 'Trời nóng ảnh hưởng thế nào (theo trạm thời tiết nếu đã đặt nơi ở, không thì cảm biến đồng hồ)', dev.map((e) => [e.temp, e.dev])),
  ];
}

// ---------- Nhận định ----------

const f1 = (x) => x.toFixed(1).replace('.', ',');
/** Mỗi nhận định kèm con số và ngưỡng đã dùng, để người đọc tự kiểm tra được. */
/**
 * Cân nặng: trung bình các lần cân 2 tuần gần nhất so với 4–8 tuần trước. Cảnh báo khi giảm từ 2% hoặc dưới mức tự đặt.
 * Cân thưa nên so trung bình theo khoảng, không so từng lần.
 * @param {any[]} daily @param {string} today @param {number | null} [floor]
 */
export function weightTrend(daily, today, floor = null) {
  const w = daily.filter((d) => num(d.weight) && d.day <= today);
  if (!w.length) return null;
  const avg = (a, b) => mean(w.filter((d) => d.day > addDays(today, -a) && d.day <= addDays(today, -b)).map((d) => d.weight));
  const recent = avg(14, 0), past = avg(56, 28), change = recent != null && past != null ? recent - past : null, last = w.at(-1);
  let alert = null, title = null;
  if (floor && recent != null && recent < floor) { title = 'Cân nặng dưới mức bạn đặt'; alert = `Trung bình 2 tuần qua ${f1(recent)} kg, dưới mức ${f1(floor)} kg.`; }
  else if (change != null && change / past <= -0.02) { title = 'Cân nặng đang giảm'; alert = `Giảm ${f1(-change)} kg (${f1((-change / past) * 100)}%) so với 1–2 tháng trước: ${f1(past)} → ${f1(recent)} kg.`; }
  else if (floor && diffDays(last.day, today) > 30) { title = 'Lâu chưa cân'; alert = `Lần cân gần nhất ngày ${last.day.split('-').reverse().join('/')} (${f1(last.weight)} kg).`; }
  return { last: last.weight, lastDay: last.day, recent, past, change, title, alert };
}

/**
 * Xác định đôi giày dùng cho buổi chạy: ưu tiên giày chọn tay, không thì đôi có ngày bắt đầu gần nhất <= ngày chạy.
 * Đôi đã nghỉ vẫn giữ các buổi tới hết ngày cho nghỉ (`to`), để số km đã chạy không mất hay nhảy sang đôi khác.
 */
export function shoeFor(act, shoes = [], checkins = {}) {
  if (!shoes.length || !isRun(act)) return null;
  const manual = checkins?.[act.id]?.shoe;
  if (manual && shoes.some((s) => s.id === manual)) return manual;
  const active = shoes.filter((s) => s.from <= act.day && !(s.retired && s.to && act.day > s.to)).sort((a, b) => (a.from < b.from ? 1 : -1));
  return active[0]?.id ?? null;
}

/** Tổng quãng đường (km) và số buổi chạy của từng đôi giày. */
export function shoeStats(acts, shoes = [], checkins = {}) {
  const byId = new Map(shoes.map((s) => [s.id, { ...s, km: 0, runs: 0 }]));
  for (const a of acts) {
    const id = shoeFor(a, shoes, checkins);
    const s = id && byId.get(id);
    if (s) { s.km += (a.distance ?? 0) / 1000; s.runs++; }
  }
  return [...byId.values()];
}

/**
 * Huy hiệu vui ("thành tích ngược") khuyến khích chạy bền, nghe cơ thể thay vì so kè pace.
 * @param {{ acts: any[], plan?: any, checkins?: Record<string, any>, shoes?: any[] }} o
 */
export function badges({ acts = [], plan = null, checkins = {}, shoes = [] }) {
  const runs = acts.filter(isRun);
  const hasComeback = runs.some((a, i) => i > 0 && diffDays(runs[i - 1].day, a.day) >= 14);
  const easyRun = runs.filter((a) => {
    if (a.duration < 1200) return false;
    const z = zones(a), t = sum(z);
    return t > 0 && (z[0] + z[1]) / t >= 0.8;
  }).length;
  const paused = !!(plan?.pauses?.length || Object.values(checkins).some((c) => (c?.pain ?? 0) >= 2));
  const checkCount = Object.keys(checkins).length;
  const weeks = new Map();
  for (const a of runs) if (a.duration >= 600) { const w = weekOf(a.day); weeks.set(w, (weeks.get(w) ?? 0) + 1); }
  const goodWeeks = [...weeks.entries()].filter(([, n]) => n >= 2).map(([w]) => w).sort();
  let bestStreak = 0, curStreak = 0;
  for (let i = 0; i < goodWeeks.length; i++) {
    curStreak = i > 0 && diffDays(goodWeeks[i - 1], goodWeeks[i]) === 7 ? curStreak + 1 : 1;
    bestStreak = Math.max(bestStreak, curStreak);
  }
  const totalKm = sum(runs.map((a) => (a.distance ?? 0) / 1000));
  const topShoeKm = Math.max(0, ...shoeStats(runs, shoes, checkins).map((s) => s.km));
  return [
    { id: 'comeback', icon: 'run', title: 'Xỏ giày ra cửa thành công', desc: 'Quay lại chạy sau ít nhất 14 ngày nghỉ.', done: hasComeback },
    { id: 'zone2', icon: 'heart', title: 'Kiên nhẫn đi bộ', desc: `Chạy ≥ 20 phút với ≥ 80% thời gian ở vùng 1–2 (${easyRun} buổi).`, done: easyRun > 0 },
    { id: 'paused', icon: 'pause', title: 'Biết dừng đúng lúc', desc: 'Tạm dừng giáo án hoặc chọn nghỉ khi cơ thể báo đau.', done: paused },
    { id: 'streak3', icon: 'calendar', title: 'Không bỏ cuộc giữa chừng', desc: `Giữ từ 2 buổi/tuần liền 3 tuần (kỷ lục: ${bestStreak} tuần).`, done: bestStreak >= 3 },
    { id: 'checkin5', icon: 'check', title: 'Nghe cơ thể hơn nhìn pace', desc: `Ghi cảm nhận hoặc ghi chú cho ít nhất 5 buổi (${checkCount}/5).`, done: checkCount >= 5 },
    { id: 'shoe100', icon: 'route', title: 'Giày hết bám bụi', desc: shoes.length ? `Một đôi giày đạt ≥ 100 km (cao nhất: ${Math.round(topShoeKm)} km).` : `Tích lũy tổng ≥ 100 km chạy bộ (hiện tại: ${Math.round(totalKm)} km).`, done: shoes.length ? topShoeKm >= 100 : totalKm >= 100 },
  ];
}

/**
 * Lời nhắc hài hước kiểu Duolingo khi người dùng nghỉ chạy từ 14 ngày trở lên.
 * Trả về null nếu chưa đủ 14 ngày hoặc chưa từng có buổi chạy nào.
 */
export function runNudge(acts, today, shoes = []) {
  const lastRun = acts.findLast(isRun), gap = lastRun ? diffDays(lastRun.day, today) : 0;
  if (gap < 14) return null;
  const activeShoe = shoes.find((s) => !s.retired)?.name;
  const shoe = activeShoe ? `Đôi ${activeShoe}` : 'Đôi giày chạy';
  const plain = { title: `Đã ${gap} ngày chưa chạy`, text: 'Khi quay lại, nên bắt đầu ngắn và nhẹ hơn mức trước khi nghỉ.' };
  if (gap >= 60) {
    return { gap, plain, title: `${gap} ngày chưa xỏ giày — ${shoe} sắp hóa cổ vật trưng bày rồi đấy!`,
      text: 'Mạng nhện giăng từ mũi giày sang kệ dép rồi kìa. Đừng chờ "đầu tuần sau" hay "đủ hứng" nữa — hôm nay đi bộ nhanh 10 phút + chạy lững thững vài đoạn, bỏ qua pace, không chạy bù!' };
  }
  if (gap >= 30) {
    return { gap, plain, title: `${gap} ngày vắng bóng — cô bán xôi đầu ngõ tưởng bạn chuyển nhà rồi!`,
      text: 'Đồng hồ Garmin sắp nghĩ bạn đổi hẳn sang bộ môn nằm điều hòa chuyên nghiệp. Không sao, ai chẳng có mùa lười — xỏ giày làm nhẹ 15 phút chạy xen đi bộ, chậm hơn người đi dạo cũng chẳng sao!' };
  }
  return { gap, plain, title: `Đã ${gap} ngày rồi — ${shoe} ngoài hiên bắt đầu "giận tím người" kìa!`,
    text: 'Chả cần chạy nhanh hay lập PR gì đâu. Xỏ giày ra đi bộ vòng công viên 15 phút cho đỡ quên đường ra khỏi nhà nhé!' };
}

/** @param {{ acts: any[], daily: any[], series: any[], today: string, zones: any, prefs?: any, shoes?: any[], checkins?: Record<string, any> }} o */
export function insights({ acts, daily, series, today, zones: config, prefs = null, shoes = [], checkins = {} }) {
  const out = [];
  const add = (level, title, text) => out.push({ level, title, text });
  const hrv = vsBaseline(daily, 'hrv', today, Math.log), rhr = vsBaseline(daily, 'rhr', today), sleep = vsBaseline(daily, 'sleep_s', today);
  if (hrv) {
    if (hrv.z <= -0.75) add('warning', 'HRV thấp hơn nền của bạn', `Trung bình 7 ngày là ${Math.round(hrv.recent)} ms, nền 60 ngày là ${Math.round(hrv.base)} ms (${f1(hrv.z)} độ lệch chuẩn, ngưỡng −0,75).`);
    else add('good', 'HRV trong vùng bình thường', `Trung bình 7 ngày là ${Math.round(hrv.recent)} ms, nền 60 ngày là ${Math.round(hrv.base)} ms.`);
  }
  if (rhr && rhr.z >= 1 && rhr.recent - rhr.base >= 3) add('warning', 'Nhịp tim nghỉ đang cao', `Trung bình 7 ngày là ${f1(rhr.recent)}, nền 60 ngày là ${f1(rhr.base)} nhịp/phút (+${f1(rhr.z)} độ lệch chuẩn; báo khi cao hơn từ 3 nhịp và từ 1 độ lệch chuẩn).`);
  if (sleep && sleep.recent < 7 * 3600) add('warning', 'Ngủ dưới 7 giờ', `Trung bình 7 đêm gần nhất là ${f1(sleep.recent / 3600)} giờ.`);

  const nights = daily.filter((d) => d.day > addDays(today, -30) && d.sleep_s > 0).length, worn = daily.filter((d) => d.day > addDays(today, -30) && num(d.steps)).length;
  if (worn >= 5 && nights < 10) add('warning', 'Ít đeo đồng hồ khi ngủ', `${nights} đêm có dữ liệu trong 30 ngày qua. Chưa đủ để theo dõi nhịp tim nghỉ, giấc ngủ và hồi phục.`);
  const bias = rhrBias(daily), used = config?.find((c) => c.restingHeartRateUsed && c.trainingMethod === 'HR_RESERVE')?.restingHeartRateUsed;
  if (bias && used && used - bias.night >= 8) add('warning', 'Vùng nhịp tim trên Garmin có thể bị đặt quá cao', `Garmin đang dùng nhịp tim nghỉ ${used} để chia vùng, trong khi những đêm bạn đeo đồng hồ đo được khoảng ${restingHr(daily)?.hr ?? Math.round(bias.night)}. App đã tự dùng vùng riêng; để cảnh báo trên đồng hồ cũng đúng, hãy nhập tay nhịp tim nghỉ trong Garmin Connect.`);

  const wt = weightTrend(daily, today, prefs?.weightFloor);
  if (wt?.alert) add('warning', wt.title, `${wt.alert}${wt.title === 'Lâu chưa cân' ? '' : ' Nếu không chủ ý giảm cân, nên hỏi bác sĩ.'}`);

  for (const sh of shoeStats(acts, shoes, checkins)) {
    if (!sh.retired && sh.limit && sh.km >= sh.limit) {
      add('warning', `Giày “${sh.name}” đã chạy ${Math.round(sh.km)} km`, `Vượt mức ${sh.limit} km bạn đặt (${sh.runs} buổi). Nên kiểm tra độ êm đế giày để tránh chấn thương.`);
    }
  }

  const nudge = runNudge(acts, today, shoes);
  if (nudge) out.push({ level: 'warning', kind: 'nudge', gap: nudge.gap, title: nudge.title, text: nudge.text, plain: nudge.plain });

  const last = series.at(-1), bal = last && loadBalance(series, today);
  // Dưới khoảng 10 điểm CTL, vài phút chạy cũng làm các tỷ lệ nhảy mạnh nên không nhận định.
  if (last && !last.warmup && Math.max(last.ctl, series.at(-29)?.ctl ?? 0) >= 10) {
    const month = series.at(-29);
    if (bal?.ratio > 1.3) add('warning', 'Tải tăng nhanh', `Tải 7 ngày bằng ${f1(bal.ratio)} lần mức trung bình 28 ngày (ngưỡng 1,3).`);
    if (bal?.monotony > 2) add('warning', 'Các ngày tập quá giống nhau', `Độ đơn điệu ${f1(bal.monotony)} (ngưỡng 2). Xen kẽ ngày nặng và ngày nhẹ rõ hơn.`);
    const pct = last.ctl > 0 ? last.tsb / last.ctl : 0;
    if (pct < -0.3) add('warning', 'Mệt mỏi tích lũy cao', `TSB ${Math.round(last.tsb)}, bằng ${Math.round(pct * 100)}% thể lực nền (ngưỡng −30%).`);
    if (month && !month.warmup && month.ctl > 0) {
      const ch = last.ctl / month.ctl - 1;
      add(ch < -0.1 ? 'warning' : 'good', ch >= 0.03 ? 'Thể lực nền đang tăng' : ch <= -0.03 ? 'Thể lực nền đang giảm' : 'Thể lực nền ổn định', `CTL ${Math.round(last.ctl)}, ${ch >= 0 ? '+' : '−'}${Math.abs(Math.round(ch * 100))}% so với 4 tuần trước.`);
    }
  }
  const mix = intensity(acts.filter((a) => isRun(a) && a.day > addDays(today, -28)));
  if (mix && mix.hours >= 3) {
    if (mix.easy < 0.7) add('warning', 'Ít thời gian chạy nhẹ', `${Math.round(mix.easy * 100)}% thời gian 4 tuần qua ở vùng 1–2 (mốc thường dùng: khoảng 80%).`);
    else add('good', 'Phân bổ cường độ hợp lý', `${Math.round(mix.easy * 100)}% thời gian 4 tuần qua ở vùng 1–2.`);
  }
  const ef = efficiency(acts), nowRows = ef.filter((e) => e.day > addDays(today, -28)), beforeRows = ef.filter((e) => e.day <= addDays(today, -28) && e.day > addDays(today, -84));
  if (nowRows.length >= 4 && beforeRows.length >= 6) {
    const useCool = nowRows.filter((e) => e.ef_cool != null).length >= nowRows.length / 2 && beforeRows.filter((e) => e.ef_cool != null).length >= beforeRows.length / 2;
    const pickEf = (e) => (useCool ? e.ef_cool ?? e.ef : e.ef);
    const ch = median(nowRows.map(pickEf)) / median(beforeRows.map(pickEf)) - 1;
    if (Math.abs(ch) >= 0.015) add(ch > 0 ? 'good' : 'warning', ch > 0 ? 'Chạy hiệu quả hơn' : 'Hiệu quả chạy giảm', `Cùng một nhịp tim, quãng đường mỗi nhịp ${ch > 0 ? 'tăng' : 'giảm'} ${f1(Math.abs(ch) * 100)}% so với 8 tuần trước đó${useCool ? ' (đã quy đổi về trời mát)' : ''}.`);
  }
  return out.sort((a, b) => (a.level === 'warning' ? 0 : 1) - (b.level === 'warning' ? 0 : 1));
}
