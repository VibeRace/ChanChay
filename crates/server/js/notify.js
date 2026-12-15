/**
 * Nội dung tin nhắn Telegram (nhắc buổi chạy, bản tin sáng, hỏi cảm nhận), chạy trong QuickJS bên trong máy chủ Rust.
 * Dùng đúng các tệp tính giáo án, mức sẵn sàng và vùng nhịp tim của giao diện, nên tin nhắn luôn khớp với trang web.
 * Rust lo đọc cơ sở dữ liệu, gọi mạng và gửi tin; ở đây chỉ có tính toán và câu chữ.
 */
import { addDays, applyZones, intensity, isRun, personalZones, sum, trustRhr, weekOf, weightTrend } from './analytics.js';
import { HARD, PAIN, REMIND_AT, RPE, WHY, buildPlan, capFor, shareOver } from './plan.js';
import { MARK, VERDICT, readiness, rhrTrend } from './ready.js';

export const WINDOW = 3; // giờ; máy chủ tắt lâu hơn mức này thì bỏ qua, không gửi muộn
export const WEEKLY_AT = 20; // 20h tối Chủ nhật
export const consts = () => ({ RPE, PAIN, REMIND_AT, WEEKLY_AT, WINDOW });

const DOW = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];
const dowOf = (d) => DOW[(new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7];
const dm = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const label = (list, v) => list.find(([x]) => x === v)?.[1];
export const valid = (kind, v) => !!label(kind === 'r' ? RPE : PAIN, v);

/** Từ số liệu thô Rust đọc ra, tính đúng như trình duyệt: vùng nhịp tim riêng, trần nhịp tim của giáo án. */
function state(raw) {
  const daily = trustRhr(raw.daily);
  const zones = personalZones(raw.zones ?? [], daily, { max: raw.prefs?.hrMax ?? undefined, rest: raw.prefs?.hrRest ?? undefined });
  const cap = capFor(raw.plan, zones.floors);
  return { plan: raw.plan, acts: applyZones(raw.acts, zones), daily, zones, cap, checkins: raw.checkins ?? {}, prefs: raw.prefs, day: raw.day };
}
const planOf = (s) => (s.plan ? buildPlan(s.plan, s.acts, s.day, s.cap, s.checkins) : null);
const capText = (cap) => (cap ? `Giữ nhịp tim không quá ${cap}; vượt thì chậm lại hoặc đi bộ.` : 'Chạy chậm đến mức vẫn nói được trọn câu.');

/** Nội dung nhắc cho hôm nay; null nếu không có buổi nào, đang tạm dừng, hoặc đã chạy rồi. */
export function reminder(raw) {
  const s = state(raw), day = s.day;
  // Hôm nay đã chạy thì thôi, kể cả khi buổi đó được ghép vào một ngày đã lỡ trong tuần.
  if (!s.plan || s.acts.some((a) => a.day === day && /run/.test(a.type ?? '') && a.duration >= 600)) return null;
  const x = planOf(s).now?.sessions.find((v) => v.state === 'today');
  if (!x) return null;
  const r = readiness({ daily: s.daily, acts: s.acts, checkins: s.checkins, today: day });
  return `🏃 Hôm nay có ${x.long ? 'buổi chạy dài' : 'buổi chạy'}, khoảng ${x.minutes} phút:\n${x.text}\n${capText(s.cap)}` +
    (r.level !== 'go' ? `\n${MARK[r.level]} ${VERDICT[r.level]} ${r.reasons[0] ?? ''}`.trimEnd() : '');
}

/** Tên nơi ở từ kết quả tìm kiếm của Open-Meteo; tọa độ làm tròn còn 2 số lẻ (khoảng 1 km). */
export function placeOf(p) {
  if (!p) return null;
  const round = (x) => Math.round(x * 100) / 100;
  // "Hà Nội" và "Hanoi" là một: chỉ thêm tỉnh khi thật sự khác tên.
  const key = (x = '') => x.normalize('NFD').replace(/[\u0300-\u036f\s]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/thanhpho|tinh|city|province/g, '');
  return { name: [p.name, key(p.admin1) !== key(p.name) ? p.admin1 : null].filter(Boolean).join(', '), lat: round(p.latitude), lon: round(p.longitude) };
}

/** Cảm giác nhiệt, độ ẩm và khả năng mưa cho hai khung giờ hay chạy, từ dự báo theo giờ của Open-Meteo. */
export function weatherLines(place, H) {
  if (!Array.isArray(H?.time)) return 'error';
  const win = (a, b) => {
    const i = H.time.map((t, k) => [Number(t.slice(11, 13)), k]).filter(([h]) => h >= a && h < b).map(([, k]) => k);
    const pick = (key) => i.map((k) => H[key]?.[k]).filter((v) => typeof v === 'number');
    const feels = pick('apparent_temperature'), hum = pick('relative_humidity_2m');
    if (!feels.length || !hum.length) return null;
    return { feel: Math.round(Math.max(...feels)), hum: Math.round(hum.reduce((s, v) => s + v, 0) / hum.length), rain: Math.max(0, ...pick('precipitation_probability')) };
  };
  const am = win(5, 8), pm = win(17, 20);
  if (!am || !pm) return 'error';
  const best = am.feel <= pm.feel ? 'sáng' : 'chiều', cool = best === 'sáng' ? am : pm;
  const fmt = (w) => `cảm giác ${w.feel}°C, ẩm ${w.hum}%, mưa ${w.rain}%`;
  const tip = cool.feel >= 32 ? 'Trời nóng: chạy chậm hơn ~15–25 giây/km để giữ đúng nhịp tim; uống nước trước khi chạy và mang theo nước.'
    : cool.feel >= 27 ? 'Hơi nóng: chạy chậm hơn ~5–15 giây/km so với trời mát; uống nước trước khi chạy.' : '';
  return [`🌤 ${place.name}: sáng 5–8h ${fmt(am)}; chiều 17–20h ${fmt(pm)}.`, `Mát hơn vào buổi ${best}.${cool.rain >= 60 ? ' Khả năng mưa cao.' : ''} ${tip}`.trim()];
}

/**
 * Bản tin sáng. `weather`: các dòng thời tiết, 'error' nếu không lấy được, null nếu chưa đặt nơi ở.
 * `noted`: ngày gần nhất đã báo cân nặng (mỗi tuần báo tối đa một lần).
 */
export function brief(raw, weather, noted) {
  const s = state(raw), day = s.day, r = readiness({ daily: s.daily, acts: s.acts, checkins: s.checkins, today: day });
  const out = [`☀️ Bản tin sáng ${dowOf(day)} ${dm(day)}`, `${MARK[r.level]} ${VERDICT[r.level]}`];
  if (r.known) {
    const sleep = r.sleep ? `ngủ ${Math.floor(r.sleep / 3600)} giờ ${Math.round((r.sleep % 3600) / 60)} phút` : 'không có số liệu giấc ngủ (đeo đồng hồ khi ngủ để chính xác hơn)';
    const hr = r.rhr == null ? 'Chưa có nhịp tim nghỉ' : `Nhịp tim nghỉ ${r.source === 'day' ? 'ban ngày ' : ''}${r.rhr}${r.base ? ` (mức thường ${r.base}${r.diff != null ? `, ${r.diff >= 0 ? '+' : '−'}${Math.abs(r.diff)}` : ''})` : ''}`;
    out.push(`• ${hr}, ${sleep}.`);
  } else out.push('• Chưa có số liệu đêm qua: đồng hồ chưa đồng bộ, hoặc không đeo khi ngủ. Đeo khi ngủ để bản tin chính xác hơn.');
  for (const x of r.reasons) out.push(`• ${x}`);

  const p = planOf(s);
  let markup = null;
  if (p?.paused) out.push('⏸ Giáo án đang tạm dừng. Gửi /tieptuc khi muốn chạy lại.');
  else if (p) {
    const x = p.now?.sessions.find((v) => v.day === day && v.state !== 'missed');
    if (x?.state === 'done') out.push('🏃 Hôm nay đã chạy xong.');
    else if (x) {
      out.push(`🏃 Hôm nay: ${x.text} (${x.minutes} phút). ${capText(s.cap)}`);
      if (r.level === 'rest') markup = { inline_keyboard: [[{ text: '⏸ Tạm dừng giáo án', callback_data: 'plan:pause' }]] };
    }
    else if (p.next) out.push(`🏃 Hôm nay không có buổi chạy. Buổi tiếp theo: ${dowOf(p.next.day)} ${dm(p.next.day)}.`);
  }

  if (weather === 'error') out.push('🌤 Không lấy được dự báo thời tiết.');
  else if (weather) out.push(...weather);

  const wt = weightTrend(s.daily, day, s.prefs.weightFloor);
  const weight = !!wt?.alert && (!noted || noted <= addDays(day, -7));
  if (weight) out.push(`⚖️ ${wt.title}. ${wt.alert}`);
  return { text: out.join('\n'), weight, markup };
}

const keyboard = (kind, id, list) => ({ inline_keyboard: [list.map(([v, l]) => ({ text: String(l), callback_data: `${kind}:${id}:${v}` }))] });

/** Câu hỏi về buổi chạy mới nhất (2 ngày gần đây) chưa được hỏi; kèm các buổi coi như đã hỏi để không gửi dồn. */
export function ask(raw, asked) {
  const s = state(raw), day = s.day;
  if (!s.plan) return null;
  const seen = new Set(asked);
  const fresh = s.acts.filter((a) => isRun(a) && a.duration >= 600 && a.day >= s.plan.start && a.day >= addDays(day, -2) && !s.checkins[a.id] && !seen.has(String(a.id)));
  const a = fresh.at(-1);
  if (!a) return null;
  const over = shareOver([a], s.cap);
  return {
    text: `🏃 Buổi chạy ${dowOf(a.day)} ${dm(a.day)}: ${Math.round(a.duration / 60)} phút${a.hr ? `, nhịp tim trung bình ${Math.round(a.hr)}` : ''}` +
      `${over != null && s.cap ? `, ${Math.round(over * 100)}% thời gian vượt ${s.cap}` : ''}.\nBạn thấy buổi này thế nào?`,
    markup: keyboard('r', a.id, RPE),
    asked: [...asked, ...fresh.map((x) => String(x.id))].slice(-100),
  };
}

/** Lời đáp sau khi ghi đủ cảm nhận: nói rõ giáo án sẽ xử lý thế nào. */
export function feedbackReply(rpe, pain) {
  if (pain >= 2) return 'Hôm nay và ngày mai nên nghỉ. Tuần sau giáo án sẽ lùi một mức. Nếu còn đau, gửi /tamdung để tạm dừng và nên đi khám.';
  if (pain === 1 || (rpe ?? 0) >= HARD) return 'Tuần này giáo án sẽ giữ nguyên mức. Buổi sau chạy chậm hơn hoặc đi bộ nhiều hơn.';
  return 'Tốt, cứ giữ nhịp này.';
}

/** Nội dung mới của tin hỏi cảm nhận sau khi bấm một nút. `base`: đoạn đầu của tin (mô tả buổi chạy). */
export function afterRpe(base, id, v) {
  return { text: `${base}\n\nMức mệt: ${label(RPE, v)}. Có đau ở đâu không?`, markup: keyboard('p', id, PAIN) };
}
export function afterPain(base, rpe, v) {
  return { text: `${base}\n\nMức mệt: ${label(RPE, rpe ?? -1) ?? '–'}. ${label(PAIN, v)}.\n${feedbackReply(rpe, v)}` };
}

/** Tổng kết tuần (Chủ nhật tối hoặc lệnh /tuan): khối lượng, vùng nhịp tim, tiến độ giáo án và hồi phục. */
export function weekly(raw) {
  const s = state(raw), day = s.day, start = weekOf(day), end = addDays(start, 6);
  const runs = s.acts.filter((a) => isRun(a) && a.day >= start && a.day <= end);
  const km = sum(runs.map((a) => (a.distance ?? 0) / 1000));
  const min = Math.round(sum(runs.map((a) => a.duration ?? 0)) / 60);
  const mix = intensity(runs);
  const out = [`📊 Tổng kết tuần ${dm(start)}–${dm(end)}`];
  if (runs.length) {
    out.push(`• Chạy bộ: ${runs.length} buổi, ${km.toFixed(1).replace('.', ',')} km, ${min} phút${mix ? ` (${Math.round(mix.easy * 100)}% ở vùng 1–2)` : ''}.`);
  } else {
    out.push('• Tuần này chưa có buổi chạy nào.');
  }
  const p = planOf(s);
  if (p?.paused) {
    out.push('• Giáo án: đang tạm dừng. Gửi /tieptuc khi sẵn sàng chạy lại.');
  } else if (p?.now) {
    const done = p.now.sessions.filter((x) => x.act).length;
    const over = p.now.share != null && s.cap ? `, ${Math.round(p.now.share * 100)}% vượt trần ${s.cap}` : '';
    out.push(`• Giáo án mức ${p.now.level}: hoàn thành ${done}/${p.now.sessions.length} buổi${over}.`);
    // Xem trước mức của tuần sau (tính với ngày là thứ Hai tuần kế tiếp).
    const nextP = buildPlan(s.plan, s.acts, addDays(start, 7), s.cap, s.checkins);
    if (nextP.now) out.push(`• Tuần tới (mức ${nextP.now.level}): ${WHY[nextP.now.why]}`);
  }
  const tr = rhrTrend(s.daily, day);
  if (tr) out.push(`• Nhịp tim nghỉ 7 ngày: ${tr.week} (${tr.diff >= 0 ? '+' : '−'}${Math.abs(tr.diff)} so với nền ${tr.base}).`);
  const wt = weightTrend(s.daily, day, s.prefs.weightFloor);
  if (wt?.alert) out.push(`• ⚖️ ${wt.title}. ${wt.alert}`);
  return out.join('\n');
}

const HELP = 'Lệnh:\n/bantin – bản tin hôm nay\n/tuan – tổng kết tuần này\n/tamdung – tạm dừng giáo án (ốm, đau, bận)\n/tieptuc – chạy lại giáo án';
/** Lời đáp cho /tamdung và /tieptuc theo kết quả; lệnh khác thì hướng dẫn. */
export function commandReply(cmd, result) {
  if (cmd === '/tamdung') return result === 'none' ? 'Chưa có giáo án để tạm dừng.' : result === 'already' ? 'Giáo án đang tạm dừng rồi. Gửi /tieptuc khi muốn chạy lại.'
    : '⏸ Đã tạm dừng giáo án: không nhắc buổi chạy, các tuần nghỉ không bị tính là bỏ tập. Gửi /tieptuc khi muốn chạy lại.';
  if (cmd === '/tieptuc') return result === 'none' ? 'Chưa có giáo án.' : result === 'notPaused' ? 'Giáo án đang chạy, không cần tiếp tục.'
    : '▶️ Đã tiếp tục giáo án. Nếu đã dừng từ 3 tuần trở lên, mức sẽ được lùi lại cho an toàn. Xem buổi tiếp theo trong /bantin.';
  return HELP;
}
