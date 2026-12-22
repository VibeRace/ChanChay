import * as A from './analytics.js';
import { barChart, card as baseCard, dataTable, empty, forest, lineChart } from './charts.js';
import { ico, typeIcon } from './icons.js';
import { clock, dm, dmy, h, hm, n, s, signed } from './dom.js';
import * as P from './plan.js';
import * as R from './ready.js';
import { decoupling, kmSplits, parseFit, parseLaps, resample, runWalk, unzipFit } from './fit.js';
import { shareTodayCard } from './share.js';

const root = document.getElementById('app');
const pace = (v) => `${clock(v)}/km`;
const paceOf = (ms) => (ms > 0 ? 1000 / ms : null);
const ZONE = [1, 2, 3, 4, 5].map((z) => ({ name: `Vùng ${z}`, color: `var(--z${z})` }));
const RANGES = [[42, '6 tuần'], [84, '12 tuần'], [182, '6 tháng'], [365, '1 năm'], [0, 'Tất cả']];
// [đường dẫn, tên, trang, tên ngắn trên thanh menu điện thoại, icon]
const PAGES = [
  ['tong-quan', 'Tổng quan', overview, 'Tổng quan', 'home'],
  ['giao-an', 'Giáo án', planPage, 'Giáo án', 'calendar'],
  ['tai', 'Tải tập luyện', loadPage, 'Tải', 'bars'],
  ['phong-do', 'Phong độ', formPage, 'Phong độ', 'trend'],
  ['hoi-phuc', 'Hồi phục', recoveryPage, 'Hồi phục', 'heart'],
  ['hoat-dong', 'Hoạt động', listPage, 'Hoạt động', 'list'],
  ['du-lieu', 'Dữ liệu', dataPage, 'Dữ liệu', 'sync'],
  ['cai-dat', 'Cài đặt', settingsPage, 'Cài đặt', 'gear'],
];
/** Trang hiện trên menu: bản web không có Cài đặt; bản desktop bỏ các trang người dùng đã ẩn. */
const pages = () => PAGES.filter((p) => (D?.desktop ? !D.settings.hiddenPages?.includes(p[0]) : p[0] !== 'cai-dat'));

let D = null;
let range = null;
let loadedAt = 0;
/** Trạng thái của trang Hoạt động, giữ lại khi mở một buổi rồi quay về. */
const list = { q: '', type: '', limit: 50 };

// Yêu cầu ghi gửi JSON (khớp kiểm tra Origin + SameSite=Strict của server). Yêu cầu đọc giữ mặc định để khớp với preload trong index.html.
async function api(path, opts = {}) {
  const r = await fetch(`/api/${path}`, opts.method ? { ...opts, headers: { 'Content-Type': 'application/json' }, body: opts.body && JSON.stringify(opts.body) } : {});
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== 'login') { login(); throw new Error('Chưa đăng nhập'); }
  if (!r.ok) throw new Error(j.error ?? `Lỗi HTTP ${r.status}`);
  return j;
}

async function load() {
  // Đọc thẳng để biết số liệu đến từ mạng hay từ bản service worker lưu trên máy (khi mất mạng).
  const r = await fetch('/api/data');
  if (r.status === 401) { login(); throw new Error('Chưa đăng nhập'); }
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? `Lỗi HTTP ${r.status}`);
  const raw = await r.json(), saved = r.headers.get('x-offline') ? Number(r.headers.get('x-saved-at')) : 0;
  const set = raw.settings ?? {}, prefs = raw.prefs ?? {}, daily = A.trustRhr(A.unpack(raw.daily));
  const hrz = A.personalZones(raw.zones, daily, { max: set.hrMax ?? prefs.hrMax ?? undefined, rest: set.hrRest ?? prefs.hrRest ?? undefined }), acts = A.applyZones(A.unpack(raw.activities), hrz);
  const metric = A.pickLoad(acts, hrz.floors, hrz.max, hrz.own);
  // Chạy thưa thì 6 tháng gần như trống: mở sẵn toàn bộ lịch sử. Lựa chọn của người dùng được giữ.
  range ??= acts.filter((a) => A.isRun(a) && a.day > A.addDays(raw.today, -182)).length < 12 ? 0 : 182;
  D = { today: raw.today, demo: raw.demo, zones: raw.zones, hrz, plan: raw.plan, checkins: raw.checkins ?? {}, shoes: raw.shoes ?? [], prefs, telegram: raw.telegram, health: raw.health, desktop: !!raw.desktop, settings: set, acts, daily, metric, series: A.loadSeries(acts, metric.of, raw.today), saved };
  loadedAt = saved ? 0 : Date.now();
}

const from = () => {
  const first = [D.acts[0]?.day, D.daily[0]?.day].filter(Boolean).sort()[0] ?? D.today;
  const f = range ? A.addDays(D.today, -range + 1) : first;
  return f < first ? first : f;
};
const inRange = (a) => a.filter((x) => x.day >= from());
const dayList = () => { const o = []; for (let d = from(); d <= D.today; d = A.addDays(d, 1)) o.push(d); return o; };
const pick = (rows, key, days) => { const m = new Map(rows.map((r) => [r.day, r[key]])); return days.map((d) => m.get(d) ?? null); };
const rolling = (vals, w, min) => vals.map((_, i) => { const a = vals.slice(Math.max(0, i - w + 1), i + 1).filter((v) => v != null); return a.length >= min ? A.mean(a) : null; });
const lastOf = (a) => a.findLast((v) => v != null) ?? null;

/** Icon cho tiêu đề thẻ và ô số liệu, tra theo tên để không phải sửa từng chỗ gọi. */
const CARD_ICON = { 'Điều đáng chú ý hôm nay': 'bell', 'Buổi gần nhất': 'list', 'Thể lực nền và mệt mỏi': 'trend', 'Quãng đường mỗi tuần': 'bars', 'Vùng nhịp tim của bạn': 'heartPulse',
  'Cách chạy': 'run', 'Lộ trình': 'route', 'Những lần chạy lại trước đây': 'clock', 'Độ sung sức (TSB)': 'gauge', 'Tải mỗi tuần': 'zap', 'Thời gian trong từng vùng nhịp tim': 'heartPulse',
  'Hiệu quả chạy': 'trend', 'Dự đoán thành tích': 'trophy', 'Pace tập gợi ý': 'timer', 'Đoạn nhanh nhất': 'zap', 'HRV ban đêm': 'wave', 'Giấc ngủ theo giai đoạn': 'moon', 'Điều gì đi cùng điều gì': 'layers',
  'Thời gian trong vùng nhịp tim': 'heartPulse', 'Trôi nhịp tim': 'heartPulse', 'Pace': 'timer', 'Nhịp tim': 'heartPulse', 'Từng km': 'route', 'Bản tin sáng và cân nặng': 'sun', 'Đồng bộ Garmin': 'sync',
  'Tải thêm lịch sử': 'calendar', 'Đổi giáo án': 'calendar', 'Chọn ngày chạy và giờ nhắc': 'calendar', 'Tuần này': 'calendar',
  'Chạy và đi bộ': 'walk', 'Nhịp bước': 'run', 'Guồng chân': 'run', 'Độ cao': 'mountain', 'Từng hiệp (Lap)': 'timer', 'Ghi chú buổi tập': 'list', 'Cảm nhận & ghi chú': 'heart', 'Giày chạy': 'run', 'Huy hiệu Chán Chạy': 'trophy' };
const card = (o) => baseCard({ icon: CARD_ICON[o.title], ...o });
const TILE_ICON = { '7 ngày qua': 'route', 'Thể lực nền (CTL)': 'trend', 'Độ sung sức (TSB)': 'gauge', 'HRV 7 ngày': 'wave', 'Nhịp tim nghỉ': 'heartPulse', 'Dự đoán 10 km': 'trophy',
  'Mức hiện tại': 'target', 'Tuần này': 'calendar', 'Trần nhịp tim': 'heartPulse', 'Tải 7 ngày': 'zap', 'Tải 7 ngày / 28 ngày': 'trend', 'Độ đơn điệu': 'layers', 'Thời gian vùng 1–2': 'heart', 'Thời gian vùng 4–5': 'zap',
  'Ngủ mỗi đêm': 'moon', 'Điểm ngủ': 'moon', 'Body Battery cao nhất': 'battery', 'Stress': 'gauge', 'Quãng đường': 'route', 'Thời gian': 'clock', 'Pace': 'timer', 'Nhịp tim': 'heartPulse', 'Tải': 'zap', 'HRV đêm trước': 'wave' };
const tile = (l, v, unit, d) => h('div', { class: 'tile' }, h('div', { class: 'l' }, TILE_ICON[l] ? ico(TILE_ICON[l]) : null, l), h('div', { class: 'v' }, v, unit ? h('small', {}, unit) : null), d ? h('div', { class: 'd' }, d) : null);
const tiles = (...t) => h('section', { class: 'tiles' }, t.filter(Boolean));
const icon = (level) => s('svg', { class: 'ico', viewBox: '0 0 20 20', 'aria-label': level === 'warning' ? 'Cần chú ý' : 'Ổn', role: 'img' },
  level === 'warning' ? [s('path', { d: 'M10 2 19 18H1Z', fill: 'var(--warning)', stroke: 'var(--warning)', 'stroke-width': 1.5, 'stroke-linejoin': 'round' }), s('path', { d: 'M10 8v4.5M10 15v.6', stroke: '#0b0b0b', 'stroke-width': 2, 'stroke-linecap': 'round' })]
    : [s('circle', { cx: 10, cy: 10, r: 9, fill: 'var(--good)' }), s('path', { d: 'm6 10.3 2.8 2.7L14 7.6', fill: 'none', stroke: '#fff', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })]);

const has = (key, rows = D.daily) => rows.some((r) => r[key] != null);
/** Biểu đồ đường theo ngày từ một trường của bảng daily, kèm trung bình 7 ngày. */
function dailyTrend({ key, title, sub, cls = 'half', d = 0, unit = '', band }) {
  if (!has(key)) return null; // đồng hồ không cung cấp số liệu này
  const days = dayList(), vals = pick(D.daily, key, days), avg = rolling(vals, 7, 3), fmt = (v) => `${n(v, d)}${unit}`;
  return card({ title, sub, cls, body: lineChart({ label: title, days, fmt, band: band?.(days),
    series: [{ name: 'Từng ngày', color: 'var(--neutral)', values: vals, dots: true }, { name: 'Trung bình 7 ngày', color: 'var(--s1)', values: avg }] }),
    table: { head: ['Ngày', 'Giá trị', 'TB 7 ngày'], rows: days.map((x, i) => [dmy(x), fmt(vals[i]), fmt(avg[i])]).filter((r) => r[1] !== `–${unit}`).reverse() } });
}

// ---------- Trang ----------

const zoneRange = (f, i) => (!f ? '–' : i === 4 ? `từ ${n(f[4])}` : `${n(f[i])}–${n(f[i + 1] - 1)}`);
const FEEL = ['Rất nhẹ', 'Nhẹ', 'Vừa', 'Nặng', 'Rất nặng'];
function zonesCard(cls) {
  const { floors, own, garmin, rest, max } = D.hrz;
  if (!floors) return null;
  return card({ title: 'Vùng nhịp tim của bạn', cls,
    sub: own ? `Tính theo dự trữ nhịp tim: nhịp nghỉ ${n(rest.hr)} (${rest.set ? 'bạn tự nhập' : `trung vị ${n(rest.nights)} đêm đeo đồng hồ gần nhất, ${dmy(rest.from)} đến ${dmy(rest.to)}`}) và nhịp tối đa ${n(max)} ${D.hrz.mine?.max ? 'bạn tự nhập' : 'theo Garmin'}. Áp dụng cho toàn bộ lịch sử. Cách tự kiểm tra: ở vùng 2 bạn vẫn nói được trọn câu.`
      : 'Theo cài đặt trên Garmin. Cần ít nhất 7 đêm đeo đồng hồ khi ngủ để app tính vùng riêng.',
    body: dataTable({ head: ['Vùng', 'Nhịp tim', ...(own && garmin ? ['Trên Garmin'] : []), 'Cảm giác'], rows: ZONE.map((z, i) => [z.name, zoneRange(floors, i), ...(own && garmin ? [zoneRange(garmin, i)] : []), FEEL[i]]) }) });
}

function fitnessCard(cls = '') {
  const rows = inRange(D.series);
  return card({ title: 'Thể lực nền và mệt mỏi', cls,
    sub: 'Thể lực (CTL) là trung bình mũ 42 ngày của tải; mệt mỏi (ATL) là 7 ngày. 42 ngày đầu tiên có dữ liệu thường thấp hơn thực tế.',
    body: lineChart({ label: 'Thể lực nền và mệt mỏi', days: rows.map((r) => r.day), zero: true, series: [{ name: 'Mệt mỏi (ATL)', color: 'var(--s2)', values: rows.map((r) => r.atl) }, { name: 'Thể lực (CTL)', color: 'var(--s1)', values: rows.map((r) => r.ctl), area: true }] }),
    table: { head: ['Ngày', 'Tải', 'CTL', 'ATL', 'TSB'], rows: rows.map((r) => [dmy(r.day), n(r.load), n(r.ctl, 1), n(r.atl, 1), signed(r.tsb, 1)]).reverse() } });
}
function weeklyKm(cls = '') {
  const w = A.weekly(D.acts.filter(A.isRun), from(), D.today);
  return card({ title: 'Quãng đường mỗi tuần', sub: 'Chỉ tính chạy bộ. Tuần bắt đầu từ thứ Hai.', cls,
    body: barChart({ label: 'Quãng đường mỗi tuần', cats: w.map((x) => x.week), series: [{ name: 'Quãng đường', color: 'var(--s1)', values: w.map((x) => x.km) }], fmt: (v) => `${n(v, 1)} km`,
      extra: (i) => [{ name: 'Số buổi', value: n(w[i].runs) }, { name: 'Dài nhất', value: `${n(w[i].long, 1)} km` }, { name: 'Leo dốc', value: `${n(w[i].elev)} m` }] }),
    table: { head: ['Tuần', 'km', 'Giờ', 'Số buổi', 'Dài nhất', 'Leo dốc (m)'], rows: w.map((x) => [dmy(x.week), n(x.km, 1), n(x.hours, 1), n(x.runs), n(x.long, 1), n(x.elev)]).reverse() } });
}

function nudgeCard(nudge) {
  if (!nudge) return null;
  const fun = isFunTone();
  const title = fun ? nudge.title : nudge.plain.title;
  const text = fun ? nudge.text : nudge.plain.text;
  const cta = D.plan ? 'Xem giáo án chạy lại' : 'Bắt đầu chạy lại nhẹ nhàng';
  return h('section', { class: 'card nudge', role: 'status' },
    h('div', { class: 'nudge-ic', 'aria-hidden': 'true' }, ico('run')),
    h('div', { class: 'nudge-body' },
      h('p', { class: 'eyebrow' }, `Nhắc nhẹ · ${n(nudge.gap)} ngày chưa chạy`),
      h('p', { class: 'nudge-title' }, title),
      h('p', { class: 'muted' }, text)),
    h('a', { class: 'btn primary nudge-cta', href: '#/giao-an' }, ico('calendar'), cta));
}

const todayReady = () => R.readiness({ daily: D.daily, acts: D.acts, checkins: D.checkins, today: D.today });
const planPaused = () => !!D.plan && P.pausedOn(D.plan.pauses, D.today);

function overview() {
  const t = D.today, runs = D.acts.filter(A.isRun);
  const km = (a, b) => A.sum(runs.filter((x) => x.day > A.addDays(t, -a) && x.day <= A.addDays(t, -b)).map((x) => (x.distance ?? 0) / 1000));
  const now = km(7, 0), prev = km(14, 7), last = D.series.at(-1), vd = A.currentVdot(D.acts, t), hrv = A.vsBaseline(D.daily, 'hrv', t), rhr = A.vsBaseline(D.daily, 'rhr', t);
  const allNotes = A.insights(D), nudge = allNotes.find((x) => x.kind === 'nudge'), notes = allNotes.filter((x) => x.kind !== 'nudge');
  return [
    todayCard(),
    R.mayNudge(todayReady().level, planPaused()) ? nudgeCard(nudge) : null,
    tiles(
      tile('7 ngày qua', n(now, 1), 'km', `${signed(now - prev, 1)} km so với 7 ngày trước`),
      tile('Thể lực nền (CTL)', last ? n(last.ctl) : '–', '', last?.warmup ? 'Chưa đủ 42 ngày' : 'Càng cao càng chịu tải tốt'),
      tile('Độ sung sức (TSB)', last ? signed(last.tsb) : '–', '', 'Thể lực trừ mệt mỏi'),
      has('hrv') ? tile('HRV 7 ngày', hrv ? n(hrv.recent) : '–', 'ms', hrv ? `Nền ${n(hrv.base)} ms` : 'Chưa đủ dữ liệu') : null,
      tile('Nhịp tim nghỉ', rhr ? n(rhr.recent) : '–', 'nhịp/phút', rhr ? `Nền ${n(rhr.base)}` : 'Cần đeo đồng hồ khi ngủ'),
      tile('Dự đoán 10 km', vd ? clock(A.predict(vd.vdot, 10000)) : '–', '', vd ? (vd.days > 90 ? `Từ buổi ngày ${dmy(vd.day)}` : `VDOT ${n(vd.vdot, 1)}`) : 'Cần một buổi ≥ 5 km trong năm qua')),
    card({ title: 'Điều đáng chú ý hôm nay', sub: 'Quy tắc cố định áp lên số liệu của bạn, không phải tư vấn y tế.',
      body: notes.length ? h('ul', { class: 'notes' }, notes.map((x) => h('li', {}, icon(x.level), h('div', {}, h('b', {}, x.title), h('p', {}, x.text))))) : h('div', { class: 'empty' }, 'Chưa đủ dữ liệu để nhận định') }),
    fitnessCard('half'), weeklyKm('half'),
    card({ title: 'Buổi gần nhất', body: activityTable(D.acts.slice(-6).reverse()) }),
  ];
}

// ---------- Giáo án ----------

const DOW = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];
const dow = (d) => DOW[A.diffDays(A.weekOf(d), d)];
const capOf = () => P.capFor(D.plan, D.hrz.floors);
const STATE = { done: 'Đã chạy', missed: 'Đã qua', today: 'Hôm nay', next: 'Sắp tới', paused: 'Tạm dừng' };
const planNow = () => P.buildPlan(D.plan, D.acts, D.today, capOf(), D.checkins);
const capText = () => (capOf() ? `Giữ nhịp tim không quá ${n(capOf())}; vượt thì chậm lại hoặc đi bộ.` : 'Chạy chậm đến mức vẫn nói được trọn câu.');

function sessionItem(x) {
  const over = x.act && P.shareOver([x.act], capOf());
  return h('li', {}, h('div', {}, h('b', {}, `${dow(x.day)} ${dm(x.day)} · ${STATE[x.state]}${x.long ? ' · buổi dài' : ''}`),
    h('p', {}, `${x.text}. Tổng ${n(x.minutes)} phút.`),
    x.act ? h('p', {}, h('a', { href: `#/buoi/${x.act.id}` }, `Đã chạy ${dow(x.act.day)}: ${n(x.act.duration / 60)} phút, nhịp tim ${n(x.act.hr)}`), over != null ? `, ${n(over * 100)}% thời gian vượt ${n(capOf())}.` : '') : null,
    x.act && D.plan ? feelBox(x.act) : null));
}

/** Cảm nhận sau buổi, như nút bấm trên Telegram. `local`: cập nhật ngay tại chỗ không vẽ lại cả trang (dùng ở trang chi tiết buổi). */
function feelBox(a, local = false) {
  const err = h('span', { class: 'err', role: 'alert' });
  const box = h('div', {});
  const draw = () => {
    const c = D.checkins[a.id] ?? {};
    const save = async (key, v) => {
      try {
        D.checkins[a.id] = await api('checkin', { method: 'PUT', body: { id: String(a.id), [key]: v } });
        if (local) { draw(); box.querySelector(`[data-feel="${a.id}:${key}:${v}"]`)?.focus(); }
        else { const y = scrollY; render(); scrollTo(0, y); root.querySelector(`[data-feel="${a.id}:${key}:${v}"]`)?.focus({ preventScroll: true }); }
        toast('Đã ghi cảm nhận');
      } catch (e) { err.textContent = e.message; }
    };
    const group = (label, key, list) => h('div', { class: 'feel', role: 'group', 'aria-label': label }, h('span', { class: 'muted small' }, label),
      list.map(([v, l]) => h('button', { class: 'chip', type: 'button', 'data-feel': `${a.id}:${key}:${v}`, 'aria-pressed': String(c[key] === v), onclick: () => save(key, v) }, l)));
    box.replaceChildren(group('Mức mệt', 'rpe', P.RPE), group('Đau', 'pain', P.PAIN), err);
  };
  draw();
  return box;
}

/** Ghi chú ngắn cho một buổi tập (tối đa 280 ký tự), lưu cùng cảm nhận. */
function noteBox(a) {
  const err = h('span', { class: 'err', role: 'alert' });
  const cur = D.checkins[a.id]?.note ?? '';
  const inp = h('input', { type: 'text', class: 'note-in', maxlength: 280, value: cur, placeholder: 'Ghi chú ngắn (vd: đau nhẹ ống đồng km 4, đổi giày mới…)', 'aria-label': 'Ghi chú buổi tập' });
  const btn = h('button', { class: 'btn', type: 'submit' }, 'Lưu');
  const form = h('form', { class: 'row note-row', onsubmit: async (e) => {
    e.preventDefault(); err.textContent = ''; btn.disabled = true;
    try {
      D.checkins[a.id] = await api('checkin', { method: 'PUT', body: { id: String(a.id), note: inp.value.trim() } });
      inp.value = D.checkins[a.id]?.note ?? '';
      toast(inp.value ? 'Đã lưu ghi chú' : 'Đã xóa ghi chú');
    } catch (x) { err.textContent = x.message; } finally { btn.disabled = false; }
  } }, inp, btn, err);
  return form;
}

/** Chọn giày cho một buổi chạy (mặc định tự gán theo ngày bắt đầu dùng giày). */
function shoePicker(a) {
  if (!D.shoes.length || !A.isRun(a)) return null;
  const autoId = A.shoeFor(a, D.shoes, {});
  const autoName = D.shoes.find((s) => s.id === autoId)?.name;
  const manual = D.checkins[a.id]?.shoe ?? '';
  const err = h('span', { class: 'err', role: 'alert' });
  const sel = h('select', { 'aria-label': 'Giày sử dụng', onchange: async () => {
    err.textContent = '';
    try {
      D.checkins[a.id] = await api('checkin', { method: 'PUT', body: { id: String(a.id), shoe: sel.value } });
      toast('Đã cập nhật giày');
    } catch (e) { err.textContent = e.message; }
  } },
    h('option', { value: '', selected: manual === '' }, autoName ? `Tự động (${autoName})` : 'Chưa gán'),
    ...D.shoes.map((s) => h('option', { value: s.id, selected: manual === s.id }, `${s.name}${s.retired ? ' (đã nghỉ)' : ''}`)));
  return h('div', { class: 'row' }, h('label', { class: 'field' }, 'Giày chạy', sel), err);
}

/** Chế độ giọng văn vui/nhẹ nhàng kiểu bạn thân (lưu cục bộ trên thiết bị, mặc định bật). */
const TONE_KEY = 'rl_tone';
const isFunTone = () => { try { return localStorage.getItem(TONE_KEY) !== 'plain'; } catch { return true; } };
function setFunTone(on) {
  try { localStorage.setItem(TONE_KEY, on ? 'fun' : 'plain'); } catch { /* chế độ riêng tư */ }
  const y = scrollY; render(); scrollTo(0, y);
  toast(on ? 'Đã bật giọng văn vui' : 'Đã chuyển giọng văn nghiêm túc');
}
function funLine(level, known = true) {
  if (!isFunTone()) return null;
  const last = D.acts.findLast(A.isRun), gap = last ? A.diffDays(last.day, D.today) : 0;
  const shoe = D.shoes.find((s) => !s.retired)?.name;
  if (level === 'rest') return 'Cất giày, đắp chăn, mai tính. Khoa học cho phép nghỉ đấy.';
  if (planPaused()) return 'Giáo án đang tạm dừng: cứ nghỉ cho khỏe hẳn, đôi giày đợi được.';
  if (level === 'easy') return 'Chạy chậm cho cô bán xôi đi bộ qua mặt cũng được — miễn nhịp tim đẹp.';
  if (gap >= 14) return `${shoe ? `Đôi ${shoe}` : 'Đôi giày chạy'} ở góc cửa đang nhìn bạn chằm chằm kìa — xỏ vào đi dạo 15 phút thôi!`;
  if (!known) return 'Không có số đo thì nghe cơ thể: thấy ổn thì đi, thấy mệt thì nghỉ.';
  return 'Cơ thể đang ổn áp. Bỏ qua pace, ra hít thở chút gió trời nhé.';
}

/**
 * Thẻ "Hôm nay": mức sẵn sàng (cùng quy tắc với bản tin sáng trên Telegram) và việc cần làm theo giáo án, gộp một chỗ
 * để mở app là thấy ngay câu trả lời cho "hôm nay chạy không, chạy gì".
 */
function todayCard() {
  const r = todayReady();
  // Không có số đo và cũng không có dấu hiệu gì từ cảm nhận: nói thẳng là chưa biết, không báo xanh.
  const blind = !r.known && r.level === 'go';
  const factTexts = [
    r.rhr != null ? `Nhịp tim nghỉ${r.source === 'day' ? ' ban ngày' : ''} ${n(r.rhr)}${r.base ? ` · thường ${n(r.base)}` : ''}` : null,
    r.trend ? `7 ngày qua ${signed(r.trend.diff, 1)} nhịp so với 2 tháng trước` : null,
    r.sleep ? `Ngủ ${hm(r.sleep)}` : 'Không có số liệu giấc ngủ',
  ].filter(Boolean);
  const facts = [
    r.rhr != null ? h('span', {}, ico('heartPulse'), factTexts[0]) : null,
    r.trend ? h('span', {}, ico('trend'), `7 ngày qua ${signed(r.trend.diff, 1)} nhịp so với 2 tháng trước`) : null,
    h('span', {}, ico('moon'), r.sleep ? `Ngủ ${hm(r.sleep)}` : 'Không có số liệu giấc ngủ'),
  ];
  const shareLabel = r.level === 'go' ? 'Xuất thẻ hôm nay' : 'Xuất giấy xin nghỉ';
  const shareBtn = h('button', { class: 'btn share-btn', type: 'button', onclick: async () => {
    try {
      const res = await shareTodayCard({ dateLabel: `${dow(D.today)} ${dm(D.today)}`, level: r.level, verdict: R.VERDICT[r.level], facts: factTexts, reasons: r.reasons, fun: isFunTone(), desktop: D.desktop });
      if (res.status === 'saved') toast('Đã lưu ảnh vào thư mục Tải về', 'download');
      else if (res.status === 'downloaded') toast('Đã tải ảnh thẻ hôm nay', 'download');
      else if (res.status === 'shared') toast('Đã mở chia sẻ', 'send');
    } catch (e) { toast(e.message, 'alert'); }
  } }, ico('download'), shareLabel);
  const quip = funLine(r.level, !blind);
  const plan = planTeaser(r.level);
  return h('section', { class: 'card today' },
    h('div', { class: `ready ${blind ? 'blind' : r.level}` },
      h('div', { class: 'badge', 'aria-hidden': 'true' }, ico(blind ? 'gauge' : { go: 'check', easy: 'gauge', rest: 'moon' }[r.level])),
      h('div', { class: 'ready-body' }, h('p', { class: 'eyebrow' }, `Hôm nay · ${dow(D.today)} ${dm(D.today)}`), h('p', { class: 'verdict' }, blind ? 'Chưa đủ số liệu để đánh giá.' : R.VERDICT[r.level]),
        quip ? h('p', { class: 'muted small' }, quip) : null, h('p', { class: 'facts' }, facts)),
      blind ? null : shareBtn),
    r.reasons.length ? h('ul', { class: 'plain small reasons' }, r.reasons.map((x) => h('li', {}, x))) : null,
    !r.known ? h('p', { class: 'muted small' }, !D.daily.length ? 'App đánh giá bằng giấc ngủ và nhịp tim nghỉ, mà file FIT của buổi tập không có hai số này.' : 'Chưa có số liệu hôm nay: đồng hồ chưa đồng bộ. Đeo đồng hồ khi ngủ để đánh giá chính xác hơn.')
      : r.source !== 'night' ? h('p', { class: 'muted small' }, 'Đêm qua không có số liệu giấc ngủ nên dùng nhịp tim nghỉ đo ban ngày. Đeo đồng hồ khi ngủ để đánh giá chính xác hơn.') : null,
    plan ? h('div', { class: 'plan-part' }, plan) : null);
}

function planTeaser(level = 'go') {
  if (!D.plan) {
    const last = D.acts.findLast(A.isRun);
    if (!last || A.diffDays(last.day, D.today) < 14 || !R.mayNudge(level)) return null;
    return [h('h3', {}, ico('calendar'), 'Sẵn sàng chạy lại?'), h('p', {}, 'App có giáo án 8 mức, tự điều chỉnh theo các buổi bạn đã chạy. ', h('a', { href: '#/giao-an' }, 'Xem giáo án'))];
  }
  const p = planNow(), x = p.next;
  if (p.paused) return [h('h3', {}, ico('pause'), 'Giáo án đang tạm dừng'), h('p', {}, 'Không có buổi chạy nào được nhắc. ', h('a', { href: '#/giao-an' }, 'Tiếp tục khi sẵn sàng'))];
  if (!x) return null;
  const note = h('p', { class: 'err small', role: 'alert' });
  const pauseBtn = level === 'rest' && x.state === 'today'
    ? h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: () => pauseToggle(note) }, ico('pause'), 'Tạm dừng giáo án hôm nay'), note)
    : null;
  return [h('h3', {}, ico('run'), x.state === 'today' ? 'Buổi chạy hôm nay' : `Buổi tiếp theo: ${dow(x.day)} ${dm(x.day)}`),
    h('p', {}, `${x.text}. ${capText()}`), pauseBtn, h('p', {}, h('a', { href: '#/giao-an' }, 'Xem giáo án'))];
}

function planSettings() {
  const days = D.plan?.days ?? P.suggestDays(D.acts, D.today), note = h('p', { role: 'status', class: 'muted small' });
  const boxes = DOW.map((l, i) => h('input', { type: 'checkbox', checked: days.includes(i), value: String(i) }));
  const at = D.plan?.remind === undefined ? P.REMIND_AT : D.plan.remind;
  const per = h('select', { 'aria-label': 'Số tuần mỗi mức' }, [1, 2].map((v) => h('option', { value: String(v), selected: (D.plan?.perLevel ?? 1) === v }, `${v} tuần`)));
  const auto = D.hrz.floors ? D.hrz.floors[2] - 1 : null;
  const cap = h('select', { 'aria-label': 'Trần nhịp tim' }, h('option', { value: '', selected: D.plan?.cap == null }, auto ? `Tự động (${auto})` : 'Tự động'),
    Array.from({ length: 51 }, (_, i) => 125 + i).map((v) => h('option', { value: String(v), selected: D.plan?.cap === v }, String(v))));
  const hour = h('select', { 'aria-label': 'Giờ nhắc' }, h('option', { value: '', selected: at === null }, 'Không nhắc'), Array.from({ length: 24 }, (_, i) => h('option', { value: String(i), selected: at === i }, `${i}:00`)));
  const save = (restart) => async () => {
    const picked = boxes.flatMap((b, i) => (b.checked ? [i] : []));
    if (picked.length < 2 || picked.length > 4) { note.textContent = 'Hãy chọn từ 2 đến 4 ngày.'; return; }
    try { await api('plan', { method: 'PUT', body: { days: picked, remind: hour.value === '' ? null : Number(hour.value), perLevel: Number(per.value), cap: cap.value === '' ? null : Number(cap.value), start: restart ? P.startFor(picked, D.today) : D.plan.start } }); await load(); render(); toast(restart ? 'Đã bắt đầu giáo án' : 'Đã lưu giáo án'); } catch (e) { note.textContent = e.message; }
  };
  const ask = (text, fn) => () => confirmBox(text, fn);
  return card({ title: D.plan ? 'Đổi giáo án' : D.desktop ? 'Chọn ngày chạy' : 'Chọn ngày chạy và giờ nhắc', sub: `Chọn 2–4 ngày, nên cách nhau ít nhất một ngày nghỉ. Ngày cuối trong tuần là buổi dài.${D.plan ? '' : ' Đã chọn sẵn những ngày bạn hay chạy nhất.'}`,
    body: h('div', {}, h('div', { class: 'row days', role: 'group', 'aria-label': 'Ngày chạy trong tuần' }, boxes.map((b, i) => h('label', {}, b, DOW[i]))),
      h('div', { class: 'row days' }, h('label', { class: 'field' }, 'Mỗi mức', per), h('label', { class: 'field' }, 'Trần nhịp tim', cap)),
      D.desktop ? null : h('div', { class: 'row days' }, 'Nhắc qua Telegram lúc', hour, D.telegram ? null : h('span', { class: 'muted small' }, 'Chưa kết nối bot nên chưa có tin nhắn.')),
      h('div', { class: 'row' }, D.plan
        ? [h('button', { class: 'btn primary', onclick: save(false) }, 'Lưu'),
          h('button', { class: 'btn', onclick: () => pauseToggle(note) }, ...(P.pausedOn(D.plan.pauses, D.today) ? [ico('play'), 'Tiếp tục giáo án'] : [ico('pause'), 'Tạm dừng'])),
          h('button', { class: 'btn', onclick: ask('Bắt đầu lại từ mức 1?', save(true)) }, 'Bắt đầu lại'),
          h('button', { class: 'btn', onclick: ask('Bỏ giáo án này? Các buổi đã chạy không bị ảnh hưởng.', async () => { try { await api('plan', { method: 'DELETE' }); await load(); render(); } catch (e) { note.textContent = e.message; } }) }, 'Bỏ giáo án')]
        : h('button', { class: 'btn primary', onclick: save(true) }, 'Bắt đầu giáo án')), note) });
}

async function pauseToggle(note) {
  const was = P.pausedOn(D.plan.pauses, D.today);
  try { await api(`plan/${was ? 'resume' : 'pause'}`, { method: 'POST' }); await load(); render(); toast(was ? 'Đã tiếp tục giáo án' : 'Đã tạm dừng giáo án', was ? 'play' : 'pause'); } catch (e) { note.textContent = e.message; }
}

function planPage() {
  const days = D.plan?.days ?? P.suggestDays(D.acts, D.today), preview = !D.plan;
  const plan = P.buildPlan(D.plan ?? { days, start: P.startFor(days, D.today) }, D.acts, D.today, capOf(), D.checkins), stopped = D.plan?.pauses?.find((x) => !x.to);
  const cur = plan.now ?? plan.weeks[0], back = P.comebacks(D.acts, capOf(), D.today), kept = back.filter((x) => x.kept >= 4).length;
  const road = plan.weeks.filter((w) => w.phase !== 'past').concat(plan.weeks.filter((w) => w.phase === 'past').reverse());
  const result = (w) => (w.paused ? 'Tạm dừng' : w.phase === 'past' || w.runs ? `${n(w.runs)}/${n(w.sessions.length)} buổi, ${n(w.minutes)} phút${w.share != null ? `, ${n(w.share * 100)}% vượt trần` : ''}` : '–');
  return [
    stopped ? card({ title: `Đang tạm dừng từ ${dmy(stopped.from)}`, sub: 'Không nhắc buổi chạy; các tuần dừng không bị tính là bỏ tập. Dừng từ 3 tuần trở lên thì khi chạy lại sẽ lùi mức cho an toàn.',
      body: h('button', { class: 'btn primary', onclick: () => pauseToggle(h('p')) }, ico('play'), 'Tiếp tục giáo án') }) : null,
    preview ? planSettings() : tiles(
      tile('Mức hiện tại', n(cur.level), `/${P.TOP}`, plan.finished ? 'Đã hoàn thành giáo án' : plan.now ? '' : `Bắt đầu ${dmy(cur.week)}`),
      tile('Tuần này', plan.now ? n(plan.now.sessions.filter((x) => x.act).length) : '–', `/${cur.sessions.length} buổi`),
      tile('Trần nhịp tim', n(capOf()), 'nhịp/phút', D.plan?.cap ? 'Bạn tự đặt' : 'Hết vùng 2 của bạn')),
    card({ title: preview ? 'Tuần đầu sẽ như thế này' : plan.now ? 'Tuần này' : `Tuần đầu, từ ${dmy(cur.week)}`, cls: 'half', sub: preview ? '' : P.WHY[cur.why], body: h('ul', { class: 'notes one' }, cur.sessions.map(sessionItem)) }),
    card({ title: 'Cách chạy', cls: 'half', body: h('ul', { class: 'plain' },
      h('li', {}, capText()), h('li', {}, 'Bỏ qua pace. Lúc mới quay lại, chậm hơn trước nhiều là bình thường.'),
      h('li', {}, 'Lỡ buổi thì bỏ qua, không chạy bù. Ghi buổi bằng chế độ Chạy trên đồng hồ để app nhận ra; buổi dưới 10 phút không được tính.'),
      h('li', {}, `Đủ buổi và không quá một phần ba thời gian vượt trần thì ${(D.plan?.perLevel ?? 1) > 1 ? 'sau 2 tuần đạt' : 'tuần sau'} tăng một mức. Không thì giữ nguyên; tuần trống thì lùi một mức.`),
      h('li', {}, 'Sau mỗi buổi, ghi mức mệt và có đau không (ở đây hoặc bằng nút trên Telegram). Rất mệt hoặc hơi đau thì giữ mức; đau rõ thì lùi một mức.'),
      h('li', {}, 'Đau khớp, đau nhói hoặc đang ốm thì nghỉ. Đau ngực, choáng hoặc khó thở bất thường thì dừng ngay và đi khám. Giáo án này không thay tư vấn y tế.')) }),
    card({ title: 'Lộ trình', sub: 'Các tuần phía trước giả định bạn chạy đủ; app tính lại sau mỗi tuần. Số phút đã gồm 10 phút đi bộ.',
      body: dataTable({ head: ['Tuần từ', 'Mức', 'Buổi thường', 'Buổi dài', 'Kết quả'], rows: road.map((w) => { const f = (x) => `${x.text.split(', ')[1]} · ${n(x.minutes)}′`; return [`${dmy(w.week)}${w.phase === 'now' ? ' (này)' : ''}`, n(w.level), f(w.sessions[0]), f(w.sessions.at(-1)), result(w)]; }) }) }),
    back.length ? card({ title: 'Những lần chạy lại trước đây', sub: `${n(back.length)} lần nghỉ từ 21 ngày rồi chạy lại; ${n(kept)} lần giữ được 4 tuần liền có từ 2 buổi mỗi tuần. Giáo án khởi đầu nhẹ và cần ít buổi để dễ duy trì hơn.`,
      body: dataTable({ head: ['Ngày chạy lại', 'Đã nghỉ', 'Buổi đầu', 'Nhịp tim', 'Vượt trần', 'Giữ được'], rows: back.toReversed().map((x) => [dmy(x.day), `${n(x.rest)} ngày`, `${n(x.minutes)} phút`, n(x.hr), x.over == null ? '–' : `${n(x.over * 100)}%`, `${n(x.kept)} tuần${x.open ? ' (đang chạy)' : ''}`]) }) }) : null,
    preview ? null : planSettings(),
  ];
}

function loadPage() {
  const rows = inRange(D.series), acts = inRange(D.acts), bal = A.loadBalance(D.series, D.today), mix = A.intensity(acts), w = A.weekly(D.acts, from(), D.today);
  const wl = new Map(w.map((x) => [x.week, 0]));
  for (const r of D.series) if (wl.has(A.weekOf(r.day))) wl.set(A.weekOf(r.day), wl.get(A.weekOf(r.day)) + r.load);
  const weeks = [...wl];
  return [
    tiles(
      tile('Tải 7 ngày', bal ? n(bal.week) : '–'),
      tile('Tải 7 ngày / 28 ngày', bal?.ratio ? n(bal.ratio, 2) : '–', '', 'Trên 1,3 là tăng nhanh'),
      tile('Độ đơn điệu', bal?.monotony ? n(bal.monotony, 1) : '–', '', 'Trên 2 là thiếu ngày nhẹ'),
      tile('Thời gian vùng 1–2', mix ? `${n(mix.easy * 100)}%` : '–', '', 'Trong khoảng đang xem'),
      tile('Thời gian vùng 4–5', mix ? `${n(mix.hard * 100)}%` : '–', '', 'Trong khoảng đang xem')),
    fitnessCard(),
    card({ title: 'Độ sung sức (TSB)', cls: 'half', sub: 'Âm: đang tích lũy mệt mỏi. Dương: đã hồi phục, phù hợp trước ngày thi đấu.',
      body: lineChart({ label: 'TSB', days: rows.map((r) => r.day), zero: true, fmt: (v) => signed(v, 1), series: [{ name: 'TSB', color: 'var(--s1)', values: rows.map((r) => r.tsb) }] }),
      table: { head: ['Ngày', 'TSB'], rows: rows.map((r) => [dmy(r.day), signed(r.tsb, 1)]).reverse() } }),
    card({ title: 'Tải mỗi tuần', cls: 'half', sub: { garmin: 'Tổng “Training Load” của Garmin, mọi môn.', edwards: 'TRIMP Edwards tính từ thời gian trong từng vùng tim, mọi môn.', hrmax: `Số phút nhân hệ số 0–5 theo nhịp tim trung bình so với nhịp tim tối đa (${n(D.metric.max)}), mọi môn. Cách này tính được cả buổi đi bộ và chạy rất nhẹ dưới vùng 1.` }[D.metric.source],
      body: barChart({ label: 'Tải mỗi tuần', cats: weeks.map((x) => x[0]), series: [{ name: 'Tải', color: 'var(--s1)', values: weeks.map((x) => x[1]) }] }),
      table: { head: ['Tuần', 'Tải'], rows: weeks.map((x) => [dmy(x[0]), n(x[1])]).reverse() } }),
    card({ title: 'Thời gian trong từng vùng nhịp tim', cls: 'half', sub: `${D.hrz.own ? 'Theo vùng riêng của bạn, từ nhịp tim ghi trong từng buổi.' : 'Vùng tim theo cài đặt trên Garmin.'}${((m) => (m ? ` ${n(m)} buổi trong khoảng này không có số liệu vùng nên không hiện ở đây.` : ''))(acts.filter(A.noZones).length)}`,
      body: barChart({ label: 'Thời gian trong vùng nhịp tim', cats: w.map((x) => x.week), series: ZONE.map((z, i) => ({ ...z, values: w.map((x) => x.z[i]) })), fmt: (v) => hm(v * 3600), tickFmt: (v) => `${n(v, v % 1 ? 1 : 0)}g` }),
      table: { head: ['Tuần', ...ZONE.map((z) => z.name)], rows: w.map((x) => [dmy(x.week), ...x.z.map((v) => hm(v * 3600))]).reverse() } }),
    zonesCard('half'),
    weeklyKm(''),
    D.metric.estimated ? h('p', { class: 'muted small' }, `${n(D.metric.estimated)} buổi ${D.metric.source === 'garmin' ? 'nhập từ file nên không có tải của Garmin' : 'có nhịp tim nhưng chưa có thời gian từng vùng'}; tải được ước tính từ nhịp tim trung bình.`) : null,
    D.metric.missing ? h('p', { class: 'muted small' }, `${n(D.metric.missing)} hoạt động không có nhịp tim hoặc tải nên được tính là 0.`) : null,
  ];
}

/**
 * Hiệu quả chạy. Có thời tiết lúc chạy (máy chủ lấy theo nơi ở) thì vẽ thêm đường đã quy đổi về trời mát,
 * để buổi tháng 6 và tháng 12 so được với nhau.
 */
function efficiencyCard(ef, days, efDay, med) {
  const cool = ef.filter((e) => e.ef_cool != null), useCool = cool.length >= Math.max(3, ef.length / 2);
  const medCool = useCool ? new Map(A.rollingMedian(ef.map((e) => ({ ...e, v: e.ef_cool ?? e.ef })), 'v', 28).map((p) => [p.day, p.v])) : null;
  const series = useCool
    ? [{ name: 'Từng buổi, đã quy đổi', color: 'var(--neutral)', dots: true, values: days.map((d) => { const e = efDay.get(d); return e ? (e.ef_cool ?? e.ef) : null; }) },
      { name: 'Trung vị 28 ngày, chưa quy đổi', color: 'var(--s2)', values: days.map((d) => med.get(d) ?? null) },
      { name: 'Trung vị 28 ngày, đã quy đổi', color: 'var(--s1)', values: days.map((d) => medCool.get(d) ?? null) }]
    : [{ name: 'Từng buổi', color: 'var(--neutral)', dots: true, values: days.map((d) => efDay.get(d)?.ef ?? null) }, { name: 'Trung vị 28 ngày', color: 'var(--s1)', values: days.map((d) => med.get(d) ?? null) }];
  const heat = useCool ? 'Đường xanh đã quy đổi về trời mát theo nhiệt độ và điểm sương lúc chạy (quy ước phổ biến, ước lượng).' : D.desktop ? 'Trời nóng có thể kéo chỉ số xuống. Đặt nơi ở ở trang Cài đặt để app quy đổi theo thời tiết lúc chạy.' : 'Trời nóng có thể kéo chỉ số xuống. Đặt nơi ở ở trang Dữ liệu để app quy đổi theo thời tiết lúc chạy.';
  return card({ title: 'Hiệu quả chạy', sub: `Số mét đi được mỗi nhịp tim, ${has('gap_speed', D.acts) ? 'đã quy đổi độ dốc' : 'chưa quy đổi độ dốc vì Garmin không trả về số liệu này'}. Chỉ tính buổi chạy đều từ 20 phút; đi lên nghĩa là nhanh hơn ở cùng nhịp tim. ${heat}`,
    body: lineChart({ label: 'Hiệu quả chạy', days, fmt: (v) => `${n(v, 2)} m/nhịp`, series }),
    table: { head: ['Ngày', 'm/nhịp', ...(useCool ? ['Quy đổi mát', 'Thời tiết'] : []), 'Pace', 'Nhịp tim'],
      rows: inRange(ef).map((e) => [dmy(e.day), n(e.ef, 2), ...(useCool ? [n(e.ef_cool, 2), e.heat == null ? '–' : `${n(e.temp)}°C, +${n(e.heat, 1)}%`] : []), pace(paceOf(e.speed)), n(e.hr)]).reverse() } });
}

function badgesCard() {
  const list = A.badges({ acts: D.acts, plan: D.plan, checkins: D.checkins, shoes: D.shoes });
  const got = list.filter((b) => b.done).length;
  return card({ title: 'Huy hiệu Chán Chạy', cls: 'half', sub: `Thành tích ngược: khen những thứ giúp bạn chạy lâu dài, không so pace (${got}/${list.length}).`,
    body: h('ul', { class: 'badges' }, list.map((b) => h('li', { class: b.done ? 'done' : 'lock' },
      h('span', { class: 'b-ic', 'aria-hidden': 'true' }, ico(b.done ? 'check' : b.icon)),
      h('div', {}, h('b', {}, b.title), h('p', { class: 'muted small' }, b.desc))))) });
}

function formPage() {
  const ef = A.efficiency(D.acts), med = new Map(A.rollingMedian(ef, 'ef', 28).map((p) => [p.day, p.v]));
  const days = dayList(), efDay = new Map(ef.map((e) => [e.day, e])), vd = A.currentVdot(D.acts, D.today), bests = A.bests(D.acts), recent = A.bests(D.acts, A.addDays(D.today, -90));
  const steady = new Set(ef.map((e) => e.id)), dyn = D.acts.filter((a) => steady.has(a.id));
  const dynCard = (key, title, sub, unit, d) => {
    if (!has(key, dyn)) return null;
    const m = new Map(A.rollingMedian(dyn.filter((a) => a[key] != null), key, 28).map((p) => [p.day, p.v])), raw = pick(dyn, key, days);
    return card({ title, sub, cls: 'half', body: lineChart({ label: title, days, height: 180, fmt: (v) => `${n(v, d)} ${unit}`, series: [{ name: 'Từng buổi', color: 'var(--neutral)', dots: true, values: raw }, { name: 'Trung vị 28 ngày', color: 'var(--s1)', values: days.map((x) => m.get(x) ?? null) }] }),
      table: { head: ['Ngày', title], rows: days.map((x, i) => [dmy(x), raw[i]]).filter((r) => r[1] != null).map((r) => [r[0], n(r[1], d)]).reverse() } });
  };
  const link = (b) => (b.id ? h('a', { href: `#/buoi/${b.id}` }, dmy(b.day)) : '–');
  return [
    efficiencyCard(ef, days, efDay, med),
    card({ title: 'Dự đoán thành tích', cls: 'half', sub: vd ? `VDOT ${n(vd.vdot, 1)}, từ đoạn ${vd.label} nhanh nhất ${vd.days > 90 ? '12 tháng' : '90 ngày'} qua (${clock(vd.time)}, ${dmy(vd.day)}). Nếu bạn chưa chạy hết sức, con số này sẽ thấp hơn khả năng thật.` : 'Cần ít nhất một buổi từ 5 km trong 12 tháng qua.',
      body: vd ? dataTable({ head: ['Cự ly', 'Dự đoán', 'Pace', 'Tốt nhất 90 ngày'], rows: [[5000, '5 km'], [10000, '10 km'], [21098, 'Bán marathon'], [42195, 'Marathon']].map(([m, l]) => { const t = A.predict(vd.vdot, m); return [l, clock(t), pace(t / (m / 1000)), clock(recent.find((b) => b.m === m)?.time)]; }) }) : h('div', { class: 'empty' }, 'Chưa có dữ liệu') }),
    card({ title: 'Pace tập gợi ý', cls: 'half', sub: 'Suy ra từ VDOT theo công thức Daniels–Gilbert, cho điều kiện mát và đường bằng.',
      body: vd ? dataTable({ head: ['Loại', 'Pace'], rows: A.trainingPaces(vd.vdot).map((p) => [p.name, p.slow === p.fast ? pace(p.fast) : `${clock(p.fast)}–${pace(p.slow)}`]) }) : h('div', { class: 'empty' }, 'Chưa có dữ liệu') }),
    card({ title: 'Đoạn nhanh nhất', cls: 'half', sub: 'Tính cả đoạn nhanh nhất nằm trong một buổi dài hơn.',
      body: dataTable({ head: ['Cự ly', 'Mọi thời điểm', 'Ngày', '90 ngày qua'], rows: bests.map((b, i) => [b.label, clock(b.time), link(b), clock(recent[i].time)]) }) }),
    badgesCard(),
    dailyTrend({ key: 'vo2max', title: 'VO₂max', sub: 'Ước tính của Garmin.', d: 1 }),
    dynCard('cadence', 'Guồng chân', 'Bước mỗi phút, chỉ tính buổi chạy đều.', 'bước/phút', 0),
    dynCard('gct', 'Thời gian chạm đất', 'Thường giảm khi chạy nhanh hơn hoặc gọn hơn.', 'ms', 0),
    dynCard('vratio', 'Tỷ lệ dao động dọc', 'Dao động dọc chia cho độ dài bước; thấp hơn là tiết kiệm hơn.', '%', 1),
    dynCard('stride', 'Độ dài bước', 'Phụ thuộc nhiều vào tốc độ.', 'cm', 0),
  ];
}

function recoveryPage() {
  const days = dayList(), byDay = new Map(D.daily.map((d) => [d.day, d]));
  const byWeek = days.length > 100;
  const groups = new Map();
  for (const d of days) { const x = byDay.get(d); if (!x?.sleep_s) continue; const k = byWeek ? A.weekOf(d) : d; groups.set(k, [...(groups.get(k) ?? []), x]); }
  const keys = [...groups.keys()], avg = (k, f) => (A.mean(groups.get(k).map((x) => x[f]).filter((v) => v != null)) ?? 0) / 3600;
  const stages = [['deep_s', 'Sâu', 'var(--z5)'], ['rem_s', 'REM', 'var(--z3)'], ['light_s', 'Nhẹ', 'var(--z1)']].map(([f, name, color]) => ({ name, color, values: keys.map((k) => avg(k, f)) }));
  const rel = D.rel ??= A.relations(D.acts, D.daily, D.series).filter((r) => r.n > 0);
  const bias = A.rhrBias(D.daily), missing = [['hrv', 'HRV'], ['sleep_score', 'điểm ngủ'], ['stress', 'stress'], ['bb_max', 'Body Battery']].filter(([k]) => !has(k)).map((x) => x[1]);
  const week = (f) => A.mean(D.daily.filter((d) => d.day > A.addDays(D.today, -7) && d[f] != null).map((d) => d[f]));
  return [
    tiles(
      has('hrv') ? tile('HRV 7 ngày', n(week('hrv')), 'ms') : null, tile('Nhịp tim nghỉ', n(week('rhr')), 'nhịp/phút'),
      tile('Ngủ mỗi đêm', hm(week('sleep_s')), '', 'Trung bình 7 đêm'), has('sleep_score') ? tile('Điểm ngủ', n(week('sleep_score')), '/100') : null,
      tile('Body Battery cao nhất', n(week('bb_max')), '/100', 'Trung bình 7 ngày'), tile('Stress', n(week('stress')), '/100', 'Trung bình 7 ngày')),
    dailyTrend({ key: 'hrv', title: 'HRV ban đêm', cls: '', sub: 'Vùng xám là khoảng cân bằng Garmin tính riêng cho bạn. Xu hướng 7 ngày đáng tin hơn từng đêm.', unit: ' ms',
      band: (ds) => { const lo = pick(D.daily, 'hrv_low', ds), hi = pick(D.daily, 'hrv_high', ds); return lo.some((v) => v != null) ? { name: 'Khoảng cân bằng', lo, hi } : undefined; } }),
    dailyTrend({ key: 'rhr', title: 'Nhịp tim nghỉ', sub: `Chỉ tính ngày có đeo đồng hồ khi ngủ${bias ? `: ngày không đeo, Garmin báo cao hơn khoảng ${n(bias.awake - bias.night)} nhịp vì đo lúc thức` : ''}. Tăng vài nhịp nhiều ngày liền thường đi cùng mệt mỏi hoặc ốm.` }),
    card({ title: 'Giấc ngủ theo giai đoạn', cls: 'half', sub: byWeek ? 'Trung bình mỗi đêm, gộp theo tuần.' : 'Từng đêm.',
      body: barChart({ label: 'Giấc ngủ', cats: keys, tipTitle: byWeek ? undefined : dmy, series: stages, fmt: (v) => hm(v * 3600), tickFmt: (v) => `${n(v)}g` }),
      table: { head: [byWeek ? 'Tuần' : 'Ngày', 'Sâu', 'REM', 'Nhẹ', 'Tổng'], rows: keys.map((k, i) => [dmy(k), ...stages.map((q) => hm(q.values[i] * 3600)), hm(avg(k, 'sleep_s') * 3600)]).reverse() } }),
    dailyTrend({ key: 'bb_max', title: 'Body Battery cao nhất ngày', sub: 'Mức nạp được sau khi ngủ.' }),
    dailyTrend({ key: 'stress', title: 'Stress trung bình ngày', sub: 'Garmin suy ra từ biến thiên nhịp tim.' }),
    missing.length ? h('p', { class: 'muted small' }, `Garmin không trả về ${missing.join(', ')} cho tài khoản này, nên các mục đó được ẩn.`) : null,
    card({ title: 'Điều gì đi cùng điều gì', sub: 'Tương quan Spearman trên toàn bộ lịch sử của bạn. Thanh xám: khoảng tin cậy chứa 0, tức chưa thấy liên hệ rõ. Tương quan không chứng minh nguyên nhân, và các ngày liền nhau phụ thuộc nhau nên khoảng thật rộng hơn.',
      body: rel.some((r) => r.r != null) ? forest({ label: 'Tương quan', rows: rel }) : h('div', { class: 'empty' }, 'Chưa đủ 20 cặp số liệu cho quan hệ nào'), table: { head: ['Quan hệ', 'r', 'KTC 95%', 'Số cặp'], rows: rel.map((r) => [r.label, n(r.r, 2), r.r == null ? '–' : `${n(r.lo, 2)} đến ${n(r.hi, 2)}`, n(r.n)]) } }),
  ];
}

function activityTable(acts) {
  if (!acts.length) return empty('Không có hoạt động nào');
  return h('div', { class: 'scroll full' }, h('table', { class: 'acts' },
    h('thead', {}, h('tr', {}, ['Ngày', 'Tên', 'km', 'Thời gian', 'Pace', 'Nhịp tim', 'Leo dốc', 'Tải'].map((c, i) => h('th', { scope: 'col', class: i === 1 ? 'tl' : [3, 6, 7].includes(i) ? 'wide' : '' }, c)))),
    h('tbody', {}, acts.map((a) => h('tr', { class: 'go', onclick: (e) => { if (e.target.closest('a') || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; location.hash = `#/buoi/${a.id}`; } },
      h('td', {}, `${dm(a.day)}/${a.day.slice(2, 4)}`), h('td', { class: 'tl name' }, h('a', { href: `#/buoi/${a.id}`, title: a.name || typeName(a.type) }, ico(typeIcon(a.type)), h('span', { class: 'ell' }, a.name || typeName(a.type)))), h('td', {}, a.distance ? n(a.distance / 1000, 2) : '–'), h('td', { class: 'wide' }, clock(a.duration)),
      h('td', {}, A.isRun(a) ? clock(paceOf(a.speed)) : '–'), h('td', {}, n(a.hr)), h('td', { class: 'wide' }, a.elev_gain != null ? `${n(a.elev_gain)} m` : '–'), h('td', { class: 'wide' }, n(D.metric.of(a) || null)))))));
}

const TYPES = { running: 'Chạy bộ', treadmill_running: 'Chạy máy', trail_running: 'Chạy địa hình', track_running: 'Chạy sân', walking: 'Đi bộ', hiking: 'Leo núi', cycling: 'Đạp xe', breathwork: 'Tập thở', indoor_cardio: 'Cardio trong nhà', stop_watch: 'Bấm giờ', yoga: 'Yoga', strength_training: 'Tập sức mạnh', lap_swimming: 'Bơi', swimming: 'Bơi', open_water_swimming: 'Bơi ngoài trời', street_running: 'Chạy đường phố', indoor_running: 'Chạy trong nhà', virtual_run: 'Chạy ảo', ultra_run: 'Chạy siêu dài', indoor_cycling: 'Đạp xe trong nhà', rowing: 'Chèo thuyền', other: 'Hoạt động khác' };
const typeName = (t) => (t ? TYPES[t] ?? t.replaceAll('_', ' ') : 'Hoạt động');

function listPage() {
  const types = [...new Set(D.acts.map((a) => a.type).filter(Boolean))].sort();
  const box = h('div', {}), count = h('span', { class: 'muted small', role: 'status' }), q = h('input', { type: 'search', placeholder: 'Tìm theo tên hoặc ghi chú', 'aria-label': 'Tìm theo tên hoặc ghi chú', value: list.q });
  const sel = h('select', { 'aria-label': 'Loại hoạt động' }, h('option', { value: '' }, 'Mọi loại'), types.map((t) => h('option', { value: t, selected: t === list.type }, typeName(t))));
  const draw = () => {
    const kw = q.value.toLowerCase();
    const f = inRange(D.acts).filter((a) => (!sel.value || a.type === sel.value) && ((a.name || typeName(a.type)).toLowerCase().includes(kw) || (D.checkins[a.id]?.note ?? '').toLowerCase().includes(kw))).reverse();
    Object.assign(list, { q: q.value, type: sel.value });
    count.textContent = f.length ? `${n(f.length)} hoạt động, ${n(A.sum(f.map((a) => (a.distance ?? 0) / 1000)))} km` : '';
    box.replaceChildren(activityTable(f.slice(0, list.limit)), ...(f.length > list.limit ? [h('p', { class: 'more' }, h('button', { class: 'btn', onclick: () => { list.limit += 100; draw(); } }, `Xem thêm (còn ${n(f.length - list.limit)})`))] : []));
  };
  q.addEventListener('input', draw); sel.addEventListener('change', draw);
  draw();
  return [h('div', { class: 'row' }, q, sel, count), h('section', { class: 'card' }, box)];
}

function runPage(id) {
  const a = D.acts.find((x) => x.id === id);
  if (!a) return [h('div', { class: 'card empty' }, 'Không tìm thấy buổi này.')];
  const z = [a.z1, a.z2, a.z3, a.z4, a.z5].map((v) => v ?? 0), tz = A.sum(z), d = D.daily.find((x) => x.day === a.day);
  const deep = h('div', { class: 'sk sk-card', role: 'status' }, h('span', { class: 'sr' }, 'Đang tải dữ liệu từng giây…'));
  const showFeel = D.plan && A.isRun(a) && a.duration >= 600 && a.day >= D.plan.start;
  const out = [
    h('div', {}, h('button', { class: 'link back', onclick: () => (trail.length > 1 ? history.back() : (location.hash = '#/hoat-dong')) }, ico('back'), 'Quay lại'), h('h2', { class: 'title' }, ico(typeIcon(a.type)), a.name || typeName(a.type)), h('p', { class: 'muted' }, [dmy(a.day), a.start_local?.slice(11, 16), a.location, a.src === 'fit' ? 'Nhập từ file' : null, weatherText(a)].filter(Boolean).join(' · '))),
    tiles(
      tile('Quãng đường', a.distance ? n(a.distance / 1000, 2) : '–', 'km'), tile('Thời gian', clock(a.duration)),
      tile('Pace', A.isRun(a) ? clock(paceOf(a.speed)) : '–', '/km', [a.gap_speed ? `Quy đổi dốc ${clock(paceOf(a.gap_speed))}` : '', coolPace(a)].filter(Boolean).join(' · ')),
      tile('Nhịp tim', n(a.hr), 'nhịp/phút', `Cao nhất ${n(a.hr_max)}`), tile('Tải', n(D.metric.of(a) || null), '', a.te_aer != null ? `Aerobic ${n(a.te_aer, 1)}, anaerobic ${n(a.te_ana, 1)}` : ''),
      has('hrv') ? tile('HRV đêm trước', n(d?.hrv), 'ms', d?.sleep_s ? `Ngủ ${hm(d.sleep_s)}` : '') : null),
    card({ title: showFeel ? 'Cảm nhận & ghi chú' : 'Ghi chú buổi tập', body: h('div', { class: 'stack' }, showFeel ? feelBox(a, true) : null, noteBox(a), shoePicker(a)) }),
    tz ? card({ title: 'Thời gian trong vùng nhịp tim', body: dataTable({ head: ['Vùng', 'Nhịp tim', 'Thời gian', 'Tỷ lệ'], rows: z.map((v, i) => [ZONE[i].name, zoneRange(D.hrz.floors, i), clock(v), `${n((v / tz) * 100)}%`]) }) }) : null,
    deep,
    a.src === 'fit' ? h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => confirmBox('Xóa buổi này? Cảm nhận và ghi chú của buổi cũng mất. Muốn có lại thì phải nhập lại file.', async () => {
      try { await api(`activities/${id}`, { method: 'DELETE' }); await load(); location.hash = '#/hoat-dong'; toast('Đã xóa buổi tập'); } catch (e) { toast(e.message, 'alert'); }
    }) }, 'Xóa buổi này')) : null,
  ];
  (async () => {
    try {
      const r = await fetch(`/api/activities/${id}/file`);
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? `Lỗi HTTP ${r.status}`);
      const fitBuf = await unzipFit(await r.arrayBuffer()), rec = parseFit(fitBuf), laps = parseLaps(fitBuf), pts = resample(rec), rw = A.isRun(a) ? runWalk(rec) : null;
      if (!pts.length) throw new Error('File không có quãng đường theo từng giây');
      const x = pts.map((p) => `${n(p.min)} phút · ${n(p.km, 2)} km`), dc = A.efficiency([a]).length ? decoupling(rec) : null, sp = kmSplits(rec);
      const tk = (px, W) => {
        if (pts.length < 2) return [{ x: px(0), label: `${n(pts[0].min)}′`, anchor: 'middle' }];
        const k = Math.max(2, Math.min(7, Math.floor(W / 90)));
        return Array.from({ length: k }, (_, i) => Math.round((i * (pts.length - 1)) / (k - 1)))
          .filter((v, i, a) => a.indexOf(v) === i)
          .map((i, j, a) => ({ x: px(i), label: `${n(pts[i].min)}′`, anchor: j === 0 ? 'start' : j === a.length - 1 ? 'end' : 'middle' }));
      };
      // Cắt pace quá chậm (đi bộ, đứng chờ) để thang đo không bị kéo giãn.
      const slow = (A.median(pts.map((p) => p.pace)) ?? 0) * 1.8;
      const line = (title, sub, values, fmt, extra) => card({ title, sub, cls: 'half', body: lineChart({ label: title, days: x, xLabels: tk, fmt, tickFmt: extra?.tickFmt, invert: extra?.invert, series: [{ name: title, color: 'var(--s1)', values, area: extra?.area }] }), table: { head: ['Thời điểm', title], rows: pts.map((p, i) => [x[i], values[i] == null ? '–' : fmt(values[i])]) } });
      const alts = pts.map((p) => p.alt).filter((v) => v != null), showAlt = alts.length >= 2 && Math.max(...alts) - Math.min(...alts) >= 5;
      deep.replaceWith(
        ...(dc ? [card({ title: 'Trôi nhịp tim', sub: 'Mức giảm hiệu quả (tốc độ trên nhịp tim) ở nửa sau so với nửa đầu. Đáng tin nhất với buổi chạy đều từ khoảng 40 phút; dưới 5% thường được xem là nền aerobic tốt cho quãng đó.', body: h('div', { class: 'tile' }, h('div', { class: 'v' }, `${signed(dc.pct, 1)}%`), h('div', { class: 'd' }, `Tính trên ${n(dc.minutes)} phút di chuyển`)) })] : []),
        line('Pace', 'Phía trên là nhanh hơn.', pts.map((p) => (p.pace > slow ? null : p.pace)), pace, { invert: true, tickFmt: clock }),
        line('Nhịp tim', '', pts.map((p) => p.hr), (v) => `${n(v)} nhịp/phút`),
        ...(rw ? [runWalkCard(a, rw)] : []),
        ...(pts.some((p) => p.spm) ? [line('Nhịp bước', 'Bước mỗi phút. Chạy thường từ 150 trở lên, đi bộ khoảng 100–130.', pts.map((p) => p.spm), (v) => `${n(v)} bước/phút`)] : []),
        ...(showAlt ? [line('Độ cao', 'Độ cao so với mực nước biển theo file FIT.', pts.map((p) => p.alt), (v) => `${n(v)} m`, { area: true })] : []),
        ...(laps.length > 1 ? [card({ title: 'Từng hiệp (Lap)', sub: 'Các hiệp được ghi trên đồng hồ (bấm Lap thủ công hoặc tự động).', body: dataTable({ head: ['Hiệp', 'Quãng đường', 'Thời gian', 'Pace', 'Nhịp tim', 'Cao nhất'], rows: laps.map((l) => [l.lap, l.dist ? `${n(l.dist / 1000, 2)} km` : '–', clock(l.duration), l.pace ? clock(l.pace) : '–', n(l.hr), n(l.hrMax)]) }) })] : []),
        card({ title: 'Từng km', body: dataTable({ head: ['km', 'Pace', 'Nhịp tim', 'Leo (m)'], rows: sp.map((k) => [k.meters < 950 ? `${k.km} (${n(k.meters)} m)` : k.km, clock(k.pace), n(k.hr), n(k.up)]) }) }));
    } catch (e) { deep.replaceWith(h('div', { class: 'card empty' }, `Không xem được dữ liệu từng giây: ${e.message}`)); }
  })();
  return out;
}

/** Thời tiết giữa buổi (máy chủ lấy theo nơi ở đã đặt). */
const weatherText = (a) => (a.wx_temp == null ? '' : `${n(a.wx_temp)}°C, điểm sương ${n(a.wx_dew)}°`);
/** Pace tương đương khi trời mát, nếu nóng ẩm làm chậm đi đáng kể. */
function coolPace(a) {
  const heat = A.heatCost(a.wx_temp, a.wx_dew);
  return A.isRun(a) && a.speed > 0 && heat >= 0.5 ? `Trời mát ≈ ${clock(paceOf(a.speed * (1 + heat / 100)))} (nóng ẩm +${n(heat, 1)}%)` : '';
}

/** Chạy và đi bộ thực tế, so với buổi trong giáo án nếu buổi này được tính cho giáo án. */
function runWalkCard(a, rw) {
  const sess = D.plan ? planNow().weeks.flatMap((w) => w.sessions).find((x) => x.act?.id === a.id) : null;
  const min = (s) => `${n(s / 60)} phút`;
  const rows = [
    ['Chạy', min(rw.run.sec), rw.run.pace ? pace(rw.run.pace) : '–', rw.run.spm ? `${n(rw.run.spm)} bước/phút` : '–'],
    ['Đi bộ', min(rw.walk.sec), rw.walk.pace ? pace(rw.walk.pace) : '–', rw.walk.spm ? `${n(rw.walk.spm)} bước/phút` : '–'],
  ];
  const plan = sess ? h('p', { class: 'small' }, ico('calendar'), ` Giáo án hôm đó: ${sess.text} (${sess.run} phút chạy). `,
    rw.run.sec / 60 >= sess.run * 0.9 ? 'Bạn đã chạy đủ.' : `Bạn chạy ${min(rw.run.sec)}, ít hơn giáo án.`) : null;
  // Chạy liên tục: không cần bảng, một dòng là đủ.
  if (rw.walk.sec < 60) return card({ title: 'Chạy và đi bộ', cls: 'half', body: [plan, h('p', {}, `Chạy liên tục ${min(rw.run.sec)}${rw.run.spm ? `, nhịp bước trung bình ${n(rw.run.spm)} bước/phút` : ''}.`)] });
  return card({ title: 'Chạy và đi bộ', cls: 'half',
    sub: `${rw.hasCadence ? 'Tách theo nhịp bước (từ 140 bước/phút là chạy)' : 'Tách theo tốc độ (file không có nhịp bước)'}. ${n(rw.bouts)} đoạn chạy từ 1 phút, đoạn dài nhất ${clock(rw.longest)}.`,
    body: [plan, dataTable({ head: ['', 'Thời gian', 'Pace', 'Nhịp bước'], rows })] });
}

const NAMES = { activities: 'Hoạt động', summary: 'Tổng hợp ngày', sleep: 'Giấc ngủ', hrv: 'HRV', vo2max: 'VO₂max', weight: 'Cân nặng', hr_files: 'Nhịp tim từng buổi' };
let running = false;
async function syncAll(note, bar) {
  if (running) return;
  running = true;
  try {
    let total = 0, stuck = 0;
    for (let first = true; ; first = false) {
      const r = await api(`sync${first ? '?force=1' : ''}`, { method: 'POST' });
      total += r.done;
      bar.hidden = false; bar.max = total + r.pending || 1; bar.value = total;
      note.textContent = r.error ? r.error : r.busy ? 'Một lượt đồng bộ khác đang chạy, đang đợi…' : r.pending ? `Đã tải ${n(total)} phần, còn ${n(r.pending)}. Có thể đóng trang, lịch tự động sẽ làm tiếp.` : 'Đã đồng bộ xong.';
      stuck = r.done ? 0 : stuck + 1;
      if ((!r.pending && !r.busy) || (r.error && !r.done) || stuck > 20) break;
      if (r.busy) await new Promise((ok) => setTimeout(ok, 4000));
    }
    await load();
  } catch (e) { note.textContent = e.message; } finally { running = false; }
}
/** Quản lý giày chạy: theo dõi số km mỗi đôi và nhắc khi tới giới hạn. */
function shoesCard() {
  const note = h('p', { role: 'status', class: 'muted small' });
  const stats = A.shoeStats(D.acts, D.shoes, D.checkins);
  const save = async (next, msg) => {
    note.textContent = '';
    try { D.shoes = await api('shoes', { method: 'PUT', body: next }); const y = scrollY; render(); scrollTo(0, y); toast(msg); }
    catch (e) { note.textContent = e.message; }
  };
  const name = h('input', { type: 'text', placeholder: 'Tên giày (vd: Pegasus 41)', 'aria-label': 'Tên giày', maxlength: 80 });
  const since = h('input', { type: 'date', 'aria-label': 'Bắt đầu dùng từ ngày', max: D.today, value: D.today });
  const limit = h('input', { type: 'number', 'aria-label': 'Giới hạn km', min: 100, max: 2000, step: 50, value: '600', inputmode: 'numeric' });
  const add = h('form', { class: 'row', onsubmit: async (e) => {
    e.preventDefault();
    if (!name.value.trim()) { note.textContent = 'Hãy nhập tên giày.'; return; }
    const id = `s${Date.now().toString(36)}`;
    const lim = limit.value === '' ? null : Number(limit.value);
    await save([...D.shoes, { id, name: name.value.trim(), from: since.value || D.today, limit: lim, retired: false }], 'Đã thêm giày');
  } }, h('label', { class: 'field' }, 'Tên', name), h('label', { class: 'field' }, 'Từ ngày', since), h('label', { class: 'field' }, 'Mức nhắc', limit, 'km'), h('button', { class: 'btn primary', type: 'submit' }, 'Thêm giày'));
  const listEl = stats.length ? h('ul', { class: 'shoes' }, stats.map((sh) => {
    const pct = sh.limit ? Math.min(100, Math.round((sh.km / sh.limit) * 100)) : null;
    const warn = sh.limit && sh.km >= sh.limit;
    return h('li', { class: sh.retired ? 'retired' : warn ? 'warn' : null },
      h('div', { class: 'shoe-top' },
        h('div', {}, h('b', {}, sh.name, sh.retired ? ' · Đã nghỉ' : ''), h('p', { class: 'muted small' }, `Từ ${dmy(sh.from)}${sh.retired && sh.to ? ` đến ${dmy(sh.to)}` : ''} · ${n(sh.runs)} buổi · ${n(sh.km, 1)}${sh.limit ? ` / ${n(sh.limit)}` : ''} km`)),
        h('div', { class: 'row' },
          h('button', { class: 'btn', type: 'button', onclick: () => save(D.shoes.map((x) => (x.id === sh.id ? { ...x, retired: !x.retired } : x)), sh.retired ? 'Đã dùng lại giày' : 'Đã cho giày nghỉ') }, sh.retired ? 'Dùng lại' : 'Cho nghỉ'),
          h('button', { class: 'btn', type: 'button', onclick: () => confirmBox(`Xóa giày “${sh.name}”?`, () => save(D.shoes.filter((x) => x.id !== sh.id), 'Đã xóa giày')) }, 'Xóa'))),
      pct != null ? h('progress', { max: 100, value: pct, class: warn ? 'warn' : null }) : null);
  })) : h('p', { class: 'muted small' }, 'Chưa có đôi giày nào. Các buổi chạy từ ngày bắt đầu sẽ tự cộng vào đôi giày đang dùng; có thể đổi riêng trong từng buổi.');
  return card({ title: 'Giày chạy', sub: 'Theo dõi tổng quãng đường mỗi đôi giày để biết lúc thay đế, giảm nguy cơ chấn thương.',
    body: h('div', { class: 'stack' }, listEl, add, note) });
}

function briefCard() {
  const p = D.prefs, hz = D.hrz, note = h('p', { role: 'status', class: 'muted small' }), out = h('pre', { class: 'brief', hidden: true });
  const hour = h('select', { 'aria-label': 'Giờ gửi bản tin' }, h('option', { value: '', selected: p.brief == null }, 'Không gửi'), Array.from({ length: 24 }, (_, i) => h('option', { value: String(i), selected: p.brief === i }, `${i}:00`)));
  const place = h('input', { type: 'text', 'aria-label': 'Nơi ở', placeholder: 'Ví dụ: Hà Đông', value: p.place?.name ?? '', maxlength: 80, autocomplete: 'address-level2' });
  const floor = h('input', { type: 'number', 'aria-label': 'Cảnh báo khi cân dưới (kg)', placeholder: 'kg', min: 30, max: 150, step: 0.5, value: p.weightFloor ?? '', inputmode: 'decimal' });
  const hrMax = h('input', { type: 'number', 'aria-label': 'Nhịp tim tối đa', min: 120, max: 230, step: 1, value: p.hrMax ?? '', placeholder: hz.mine?.max ? 'tự động' : String(hz.max ?? 'tự động'), inputmode: 'numeric' });
  const hrRest = h('input', { type: 'number', 'aria-label': 'Nhịp tim nghỉ', min: 30, max: 100, step: 1, value: p.hrRest ?? '', placeholder: hz.rest?.set ? 'tự động' : String(hz.rest?.hr ?? 'tự động'), inputmode: 'numeric' });
  const save = async () => {
    note.textContent = 'Đang lưu…';
    try {
      D.prefs = await api('prefs', { method: 'PUT', body: {
        brief: hour.value === '' ? null : Number(hour.value), place: place.value.trim() || null, weightFloor: floor.value === '' ? null : Number(floor.value),
        hrMax: hrMax.value === '' ? null : Number(hrMax.value), hrRest: hrRest.value === '' ? null : Number(hrRest.value),
      } });
      await load(); render(); toast('Đã lưu cài đặt');
    } catch (e) { note.textContent = e.message; }
  };
  const test = async () => {
    note.textContent = 'Đang soạn…';
    try { const r = await api('brief', { method: 'POST' }); out.textContent = r.text; out.hidden = false; note.textContent = r.sent ? '' : 'Chưa kết nối Telegram nên chỉ xem trước ở đây.'; if (r.sent) toast('Đã gửi qua Telegram', 'send'); } catch (e) { note.textContent = e.message; }
  };
  const wt = A.weightTrend(D.daily, D.today, p.weightFloor);
  return card({ title: 'Bản tin sáng và cân nặng', sub: 'Mỗi sáng qua Telegram: mức sẵn sàng, buổi chạy hôm nay, thời tiết. Nơi ở còn dùng để lấy nhiệt độ và độ ẩm lúc bạn chạy (trong vòng một giờ sau khi lưu), để quy đổi pace và hiệu quả chạy về trời mát. Để trống nhịp tim thì app tự tính.',
    body: h('div', { class: 'stack' },
      h('div', { class: 'row' }, h('label', { class: 'field' }, 'Gửi lúc', hour), h('label', { class: 'field' }, 'Nơi ở', place), h('label', { class: 'field' }, 'Cảnh báo khi cân dưới', floor, 'kg')),
      h('div', { class: 'row' }, h('label', { class: 'field' }, 'Nhịp tối đa', hrMax), h('label', { class: 'field' }, 'Nhịp nghỉ', hrRest)),
      wt ? h('p', { class: 'muted small' }, `Lần cân gần nhất ${dmy(wt.lastDay)}: ${n(wt.last, 1)} kg.${wt.change != null ? ` Trung bình 2 tuần qua ${signed(wt.change, 1)} kg so với 1–2 tháng trước.` : ''} Ngoài mức này, app còn báo khi cân giảm từ 2% trong khoảng một tháng.`) : null,
      h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: save }, 'Lưu'), h('button', { class: 'btn', onclick: test }, ico(D.telegram ? 'send' : 'sun'), D.telegram ? 'Gửi thử bản tin' : 'Xem trước bản tin')), note, out) });
}

const MAX_FILE = 6 << 20; // khớp giới hạn trong crates/core/src/import.rs
const base64 = (file) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = () => no(new Error('Không đọc được file')); r.readAsDataURL(file); });

/**
 * Nút chọn file FIT rồi nhập lần lượt từng file; file hỏng không chặn các file còn lại. `before` chạy trước khi nhập,
 * `after(số buổi thêm, số file lỗi)` chạy khi xong. Không đặt `accept`: iPhone làm mờ các đuôi file lạ như .fit nên không chọn được.
 */
function fitPicker({ label = 'Chọn file FIT', before, after } = {}) {
  const note = h('p', { role: 'status', class: 'muted small' }), bar = h('progress', { hidden: true }), errs = h('ul', { class: 'err small', hidden: true });
  const input = h('input', { type: 'file', multiple: true, hidden: true, 'aria-label': label });
  const btn = h('button', { class: 'btn', type: 'button', onclick: () => input.click() }, ico('download'), label);
  input.addEventListener('change', async () => {
    const files = [...input.files], bad = [];
    input.value = '';
    if (!files.length) return;
    let added = 0, had = 0;
    btn.disabled = true; bar.hidden = false; bar.max = files.length; bar.value = 0; errs.hidden = true;
    try {
      await before?.();
      for (const [i, f] of files.entries()) {
        note.textContent = `Đang nhập ${n(i + 1)}/${n(files.length)}…`;
        try {
          if (!/\.(fit|gz|zip)$/i.test(f.name)) throw new Error('không phải file FIT');
          if (f.size > MAX_FILE) throw new Error(`lớn hơn ${MAX_FILE >> 20} MB`);
          const r = await api('import', { method: 'POST', body: { data: await base64(f) } });
          added += r.added; had += r.existing;
        } catch (e) { if (e.message === 'Chưa đăng nhập') throw e; bad.push(`${f.name}: ${e.message}`); }
        bar.value = i + 1;
      }
      if (added) await load();
      note.textContent = [added ? `Đã thêm ${n(added)} buổi.` : 'Không có buổi mới.', had ? `${n(had)} buổi đã có từ trước.` : '', bad.length ? `${n(bad.length)} file không nhập được:` : ''].filter(Boolean).join(' ');
      errs.replaceChildren(...bad.slice(0, 20).map((t) => h('li', {}, t)), ...(bad.length > 20 ? [h('li', {}, `và ${n(bad.length - 20)} file khác`)] : []));
      errs.hidden = !bad.length;
      after?.(added, bad.length);
    } catch (e) { note.textContent = e.message; }
    finally { btn.disabled = false; bar.hidden = true; }
  });
  return h('div', { class: 'stack' }, h('div', { class: 'row' }, btn, input), note, bar, errs);
}

const importCard = () => card({ title: 'Nhập file FIT', icon: 'folder', sub: 'Dùng cho đồng hồ hãng khác, hoặc buổi không có trên Garmin Connect. Chọn được nhiều file cùng lúc: .fit, .fit.gz hoặc .zip chứa một file .fit. Buổi đã có thì bỏ qua.',
  body: h('div', { class: 'stack' }, fitPicker(),
    D.hrz.floors ? null : h('p', { class: 'muted small' }, 'File FIT của buổi tập không có giấc ngủ và nhịp tim nghỉ. ', D.desktop ? h('a', { href: '#/cai-dat' }, 'Nhập nhịp tối đa và nhịp nghỉ trong Cài đặt') : 'Nhập nhịp tối đa và nhịp nghỉ ở mục Bản tin sáng bên dưới', ' để app chia được vùng nhịp tim.')) });

function dataPage() {
  const note = h('p', { role: 'status' }), bar = h('progress', { hidden: true }), box = h('div', {}, h('p', { class: 'muted' }, 'Đang tải…'));
  const btn = h('button', { class: 'btn primary', 'data-sync': '', onclick: async () => { btn.disabled = true; btn.setAttribute('aria-busy', 'true'); note.textContent = 'Đang đồng bộ…'; await syncAll(note, bar); btn.disabled = false; btn.removeAttribute('aria-busy'); status(); } }, ico('sync'), 'Đồng bộ ngay');
  const date = h('input', { type: 'date', 'aria-label': 'Tải lịch sử từ ngày', max: D.today, value: D.acts[0]?.day ?? A.addDays(D.today, -730) });
  const status = async () => {
    try {
      const st = await api('sync'), left = st.tokenExp * 1000 - Date.now();
      box.replaceChildren(
        h('p', {}, `Lần đồng bộ gần nhất: ${st.lastSync ? new Date(st.lastSync).toLocaleString('vi-VN') : 'chưa có'}.`),
        h('p', {}, left > 0 ? `Token Garmin còn hạn ${n(left / 3600e3, 1)} giờ.` : D.desktop ? 'Chưa có token Garmin. App tự xin token bằng key của bạn khi đồng bộ.' : 'Chưa có token Garmin còn hạn. Hãy chạy relay trên máy ở nhà, hoặc đặt GARMIN_API_KEY trên server.'),
        st.lastError ? h('p', { class: 'err' }, `Lỗi gần nhất: ${st.lastError}`) : '',
        st.jobs.length ? ((bad) => dataTable({ head: ['Loại dữ liệu', 'Xong', 'Đang chờ', ...(bad ? ['Thất bại', 'Lỗi'] : [])], rows: st.jobs.map((j) => [NAMES[j.dataset] ?? j.dataset, n(j.done), n(j.pending), ...(bad ? [n(j.failed), j.error ?? ''] : [])]) }))(st.jobs.some((j) => j.failed || j.error)) : '');
    } catch (e) { box.replaceChildren(h('p', { class: 'err' }, e.message)); }
  };
  status();
  return [
    card({ title: 'Đồng bộ Garmin', sub: `${D.desktop ? (D.settings.autoSync ? `Tự chạy mỗi ${D.settings.autoSync >= 60 ? `${D.settings.autoSync / 60} giờ` : `${D.settings.autoSync} phút`} khi app đang mở.` : 'Tự đồng bộ đang tắt; đổi trong Cài đặt.') : 'Tự chạy mỗi giờ.'} Mỗi phần là một khoảng tối đa 28 ngày của một loại dữ liệu.`, body: h('div', { class: 'stack' }, h('div', { class: 'row' }, btn), note, bar, box) }),
    card({ title: 'Tải thêm lịch sử', sub: 'Chọn ngày xa hơn để lấy dữ liệu cũ. Dữ liệu đã có sẽ được cập nhật, không bị nhân đôi.',
      body: h('div', { class: 'row' }, date, h('button', { class: 'btn', onclick: async () => { try { await api('backfill', { method: 'POST', body: { from: date.value } }); btn.click(); } catch (e) { note.textContent = e.message; } } }, 'Tải từ ngày này')) }),
    importCard(),
    ...(D.desktop ? [] : [briefCard(), shoesCard(),
      h('div', { class: 'row' },
        h('label', { class: 'btn' }, h('input', { type: 'checkbox', checked: isFunTone(), onchange: (e) => setFunTone(e.target.checked) }), 'Giọng văn vui'),
        h('a', { class: 'btn', href: '/api/export.csv', download: 'chanchay.csv' }, ico('download'), 'Xuất CSV'),
        h('button', { class: 'btn', onclick: async () => { await api('logout', { method: 'POST' }); D = null; await forget(); login(); } }, ico('logout'), 'Đăng xuất'))]),
  ];
}

// ---------- Bản desktop: thiết lập lần đầu và cài đặt ----------

/** Trình duyệt có thể gọi múi giờ bằng tên khác (Asia/Saigon thay cho Asia/Ho_Chi_Minh): luôn giữ múi giờ đang lưu trong danh sách. */
const tzList = (cur) => { const all = Intl.supportedValuesOf?.('timeZone') ?? []; return all.includes(cur) ? all : [cur, ...all]; };
const tzSelect = (cur) => h('select', { 'aria-label': 'Múi giờ' }, tzList(cur).map((z) => h('option', { value: z, selected: z === cur }, z)));
const KEY_HELP = 'Key cá nhân lấy trong Garmin Connect, mục Personal API. Key chỉ lưu trên máy này và chỉ được gửi tới Garmin.';

/** Màn hình chào: nhập key, kiểm tra với Garmin, rồi tải dữ liệu lần đầu. */
function setup() {
  const err = h('p', { class: 'err', role: 'alert' });
  const key = h('input', { type: 'text', class: 'secret', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'data-1p-ignore': '', 'data-lpignore': 'true', 'data-form-type': 'other', 'aria-label': 'Personal API key', placeholder: 'Dán Personal API key', required: true });
  const tz = tzSelect(D.settings.timezone);
  const since = h('input', { type: 'date', 'aria-label': 'Lấy dữ liệu từ ngày', max: D.today, value: D.settings.historyFrom ?? A.addDays(D.today, -730) });
  const go = h('button', { class: 'btn primary' }, 'Kết nối và tải dữ liệu'), next = h('div', { class: 'row' });
  let done = false; // đã nhập được ít nhất một buổi từ file
  root.replaceChildren(h('div', { class: 'login setup' }, h('form', { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = ''; go.disabled = true; go.textContent = 'Đang kiểm tra với Garmin…';
    try {
      D.settings = await api('settings', { method: 'PUT', body: { apiKey: key.value.trim(), timezone: tz.value, historyFrom: since.value || null } });
      await api('settings/test', { method: 'POST' });
      location.hash = '#/du-lieu';
      await load(); render({ enter: true });
      document.querySelector('[data-sync]')?.click();
    } catch (x) { err.textContent = x.message; go.disabled = false; go.textContent = 'Kết nối và tải dữ liệu'; }
  } },
    h('h1', {}, ico('run', 'ic big'), 'Chán Chạy'),
    h('p', { class: 'muted' }, 'Đồng bộ và phân tích dữ liệu Garmin của bạn. Mọi số liệu nằm trên máy này, không gửi lên máy chủ nào khác.'),
    h('label', { class: 'stack' }, h('b', {}, ico('key'), ' Personal API key của Garmin'), key, h('span', { class: 'muted small' }, KEY_HELP)),
    h('label', { class: 'stack' }, h('b', {}, 'Múi giờ'), tz),
    h('label', { class: 'stack' }, h('b', {}, 'Lấy lịch sử từ ngày'), since, h('span', { class: 'muted small' }, 'Càng xa càng lâu: mỗi năm khoảng vài phút.')),
    go, err,
    h('div', { class: 'stack' }, h('p', { class: 'muted small' }, 'Không dùng Garmin? Nhập file FIT xuất từ đồng hồ hay ứng dụng khác. Lúc nào cũng thêm được key Garmin trong Cài đặt.'),
      fitPicker({ label: 'Bắt đầu bằng file FIT', before: () => api('settings', { method: 'PUT', body: { timezone: tz.value } }), after: (added, failed) => {
        done ||= added > 0;
        if (!done) return;
        const open = () => { location.hash = '#/hoat-dong'; render({ enter: true }); };
        if (!failed) { open(); toast(`Đã thêm ${n(added)} buổi`); return; }
        // Có file lỗi thì ở lại để người dùng đọc được lý do.
        next.replaceChildren(h('button', { class: 'btn primary', type: 'button', onclick: open }, 'Xem các buổi đã nhập'));
      } }), next))));
  key.focus();
}

function settingsPage() {
  const s = D.settings;
  const save = (note, body) => async () => {
    note.textContent = '';
    try { D.settings = await api('settings', { method: 'PUT', body: body() }); await load(); const y = scrollY; render(); scrollTo(0, y); toast('Đã lưu cài đặt'); }
    catch (e) { note.textContent = e.message; }
  };
  const num = (label, value, min, max, hint) => h('input', { type: 'number', 'aria-label': label, min, max, step: 1, value: value ?? '', placeholder: hint == null ? 'tự động' : String(hint), inputmode: 'numeric' });
  const val = (el) => (el.value === '' ? null : Number(el.value));

  const kNote = h('p', { role: 'status', class: 'muted small' });
  const key = h('input', { type: 'text', class: 'secret', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'data-1p-ignore': '', 'data-lpignore': 'true', 'data-form-type': 'other', 'aria-label': 'Personal API key', placeholder: s.hasKey ? `Đã lưu${s.keyHint ? ` (…${s.keyHint})` : ''}` : 'Dán Personal API key' });
  const test = async () => { kNote.textContent = 'Đang kiểm tra…'; try { const r = await api('settings/test', { method: 'POST' }); kNote.textContent = `Kết nối được. Token còn hạn tới ${new Date(r.tokenExp * 1000).toLocaleString('vi-VN')}.`; } catch (e) { kNote.textContent = e.message; } };

  const sNote = h('p', { role: 'status', class: 'muted small' }), tz = tzSelect(s.timezone);
  const since = h('input', { type: 'date', 'aria-label': 'Lấy lịch sử từ ngày', max: D.today, value: s.historyFrom ?? '' });
  const every = h('select', { 'aria-label': 'Tự đồng bộ' }, [[0, 'Tắt'], [30, 'Mỗi 30 phút'], [60, 'Mỗi giờ'], [180, 'Mỗi 3 giờ'], [360, 'Mỗi 6 giờ']].map(([v, l]) => h('option', { value: String(v), selected: s.autoSync === v }, l)));

  const hNote = h('p', { role: 'status', class: 'muted small' }), hz = D.hrz;
  const hrMax = num('Nhịp tim tối đa', s.hrMax, 120, 230, hz.mine?.max ? null : hz.max), hrRest = num('Nhịp tim nghỉ', s.hrRest, 30, 100, hz.rest?.set ? null : hz.rest?.hr);
  const floor = h('input', { type: 'number', 'aria-label': 'Cảnh báo khi cân dưới (kg)', min: 30, max: 150, step: 0.5, value: s.weightFloor ?? '', placeholder: 'kg', inputmode: 'decimal' });
  const place = h('input', { type: 'text', 'aria-label': 'Nơi ở', placeholder: 'Ví dụ: Hà Đông', value: s.place?.name ?? '', maxlength: 80, autocomplete: 'address-level2' });

  const gNote = h('p', { role: 'status', class: 'muted small' });
  const theme = h('select', { 'aria-label': 'Giao diện' }, [['auto', 'Theo hệ thống'], ['light', 'Sáng'], ['dark', 'Tối']].map(([v, l]) => h('option', { value: v, selected: s.theme === v }, l)));
  const main = PAGES.filter((p) => !['du-lieu', 'cai-dat'].includes(p[0]));
  const startPage = h('select', { 'aria-label': 'Trang mở đầu' }, main.map((p) => h('option', { value: p[0], selected: s.startPage === p[0] }, p[1])));
  const shows = main.map((p) => h('input', { type: 'checkbox', value: p[0], checked: !s.hiddenPages?.includes(p[0]) }));

  const dNote = h('p', { role: 'status', class: 'muted small' });
  return [
    card({ title: 'Tài khoản Garmin', icon: 'key', sub: KEY_HELP,
      body: h('div', { class: 'stack' }, h('div', { class: 'row' }, key,
        h('button', { class: 'btn primary', onclick: async () => { if (!key.value.trim()) { kNote.textContent = 'Hãy dán key mới.'; return; } await save(kNote, () => ({ apiKey: key.value.trim() }))(); key.value = ''; } }, 'Lưu key'),
        h('button', { class: 'btn', onclick: test }, 'Kiểm tra kết nối')), kNote) }),
    card({ title: 'Đồng bộ', icon: 'sync', sub: 'Chỉ đồng bộ khi app đang mở. Chọn ngày xa hơn để lấy thêm lịch sử; dữ liệu đã có không bị nhân đôi.',
      body: h('div', { class: 'stack' }, h('div', { class: 'row' }, h('label', { class: 'field' }, 'Múi giờ', tz), h('label', { class: 'field' }, 'Lấy lịch sử từ', since), h('label', { class: 'field' }, 'Tự đồng bộ', every)),
        h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: save(sNote, () => ({ timezone: tz.value, historyFrom: since.value || null, autoSync: Number(every.value) })) }, 'Lưu')), sNote) }),
    card({ title: 'Nhịp tim, cân nặng và thời tiết', icon: 'heartPulse', sub: 'Để trống nhịp tim thì app tự tính. Nơi ở dùng để lấy nhiệt độ và độ ẩm lúc chạy từ Open-Meteo (tọa độ làm tròn ~1 km) nhằm quy đổi pace và hiệu quả chạy về trời mát.',
      body: h('div', { class: 'stack' }, h('div', { class: 'row' }, h('label', { class: 'field' }, 'Nhịp tối đa', hrMax), h('label', { class: 'field' }, 'Nhịp nghỉ', hrRest), h('label', { class: 'field' }, 'Cảnh báo khi cân dưới', floor, 'kg'), h('label', { class: 'field' }, 'Nơi ở', place)),
        h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: save(hNote, () => ({ hrMax: val(hrMax), hrRest: val(hrRest), weightFloor: val(floor), place: place.value.trim() || null })) }, 'Lưu')), hNote) }),
    card({ title: 'Giao diện', icon: 'layers',
      body: h('div', { class: 'stack' }, h('div', { class: 'row' }, h('label', { class: 'field' }, 'Màu', theme), h('label', { class: 'field' }, 'Trang mở đầu', startPage)),
        h('div', { class: 'row days', role: 'group', 'aria-label': 'Trang hiện trên menu' }, h('span', { class: 'muted small' }, 'Hiện trên menu:'), main.map((p, i) => h('label', {}, shows[i], p[1]))),
        h('div', { class: 'row days' }, h('label', {}, h('input', { type: 'checkbox', checked: isFunTone(), onchange: (e) => setFunTone(e.target.checked) }), 'Giọng văn vui trên thẻ Hôm nay')),
        h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: save(gNote, () => ({ theme: theme.value, startPage: startPage.value, hiddenPages: shows.filter((c) => !c.checked).map((c) => c.value) })) }, 'Lưu')), gNote) }),
    shoesCard(),
    card({ title: 'Dữ liệu trên máy', icon: 'folder', sub: 'Số liệu, giáo án và file FIT đã tải nằm trong thư mục dữ liệu của app. Bản sao lưu không chứa key Garmin.',
      body: h('div', { class: 'stack' }, h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: async () => { try { const r = await api('export', { method: 'POST' }); dNote.textContent = `Đã lưu bản sao: ${r.path}`; toast('Đã xuất bản sao lưu', 'download'); } catch (e) { dNote.textContent = e.message; } } }, ico('download'), 'Xuất bản sao lưu (.db)'),
        h('button', { class: 'btn', onclick: async () => { try { const r = await api('export-csv', { method: 'POST' }); dNote.textContent = `Đã lưu CSV: ${r.path}`; toast('Đã xuất file CSV', 'download'); } catch (e) { dNote.textContent = e.message; } } }, ico('download'), 'Xuất CSV'),
        h('button', { class: 'btn', onclick: () => api('open-folder', { method: 'POST' }).catch((e) => { dNote.textContent = e.message; }) }, ico('folder'), 'Mở thư mục dữ liệu')), dNote) }),
    updateCard(),
  ];
}

// ---------- Bản mới (chỉ app desktop) ----------

/** Kết quả hỏi phiên bản gần nhất: { current, latest, checked, show }. */
let upd = null;
/** Lõi tự giới hạn mỗi ngày một lần hỏi GitHub, nên gọi lúc nào cũng được. */
async function askUpdate() {
  if (!D?.desktop) return;
  try { const was = upd?.show; upd = await api('update', { method: 'POST', body: {} }); if (upd.show !== !!was && !busyPage() && !root.querySelector('.setup')) { const y = scrollY; render(); scrollTo(0, y); } } catch { /* thử lại lần sau */ }
}
const openDownload = () => api('update/open', { method: 'POST' }).catch((e) => toast(e.message, 'alert'));
function updateBanner() {
  if (!D.desktop || !upd?.show) return null;
  return h('div', { class: 'banner update', role: 'status' }, ico('download'), ` Có bản mới ${upd.latest} (bạn đang dùng ${upd.current}). `,
    h('button', { type: 'button', onclick: openDownload }, 'Mở trang tải'), ' ',
    h('button', { type: 'button', onclick: async () => { try { upd = await api('update/skip', { method: 'POST' }); const y = scrollY; render(); scrollTo(0, y); } catch (e) { toast(e.message, 'alert'); } } }, 'Bỏ qua bản này'));
}
function updateCard() {
  const note = h('p', { role: 'status', class: 'muted small' }), row = h('div', { class: 'row' });
  const draw = () => {
    note.textContent = !upd ? '' : upd.latest ? `Có bản mới ${upd.latest}. Cài đè lên bản đang dùng, dữ liệu vẫn giữ nguyên.` : upd.checked ? `Bạn đang dùng bản mới nhất. Kiểm tra lúc ${new Date(upd.checked).toLocaleString('vi-VN')}.` : '';
    row.replaceChildren(...[upd?.latest ? h('button', { class: 'btn primary', type: 'button', onclick: openDownload }, ico('download'), 'Mở trang tải') : null,
      h('button', { class: 'btn', type: 'button', onclick: async () => { note.textContent = 'Đang kiểm tra…'; try { upd = await api('update', { method: 'POST', body: { force: true } }); draw(); } catch (e) { note.textContent = e.message; } } }, 'Kiểm tra ngay')].filter(Boolean));
  };
  const auto = h('input', { type: 'checkbox', checked: D.settings.checkUpdate !== false, onchange: async () => {
    try { D.settings = await api('settings', { method: 'PUT', body: { checkUpdate: auto.checked } }); upd = await api('update', { method: 'POST', body: {} }); const y = scrollY; render(); scrollTo(0, y); toast(auto.checked ? 'Sẽ báo khi có bản mới' : 'Đã tắt báo bản mới'); }
    catch (e) { auto.checked = !auto.checked; note.textContent = e.message; }
  } });
  draw();
  return card({ title: 'Phiên bản', icon: 'download', sub: `${upd ? `Bạn đang dùng bản ${upd.current}. ` : ''}Mỗi ngày app hỏi GitHub một lần xem có bản mới không. Không gửi kèm dữ liệu tập luyện hay key, và app không tự cài.`,
    body: h('div', { class: 'stack' }, h('div', { class: 'row days' }, h('label', {}, auto, 'Báo khi có bản mới')), row, note) });
}

// ---------- Khung ----------

function login() {
  const err = h('p', { class: 'err', role: 'alert' }), pw = h('input', { type: 'password', autocomplete: 'current-password', 'aria-label': 'Mật khẩu', placeholder: 'Mật khẩu', required: true });
  root.replaceChildren(h('div', { class: 'login' }, h('form', { onsubmit: async (e) => { e.preventDefault(); err.textContent = ''; try { await api('login', { method: 'POST', body: { password: pw.value } }); await start(); } catch (x) { err.textContent = x.message; } } },
    h('h1', {}, 'Chán Chạy'), pw, h('button', { class: 'btn primary' }, 'Đăng nhập'), err)));
  pw.focus();
}

/** `enter`: vừa chuyển trang, cho các thẻ hiện dần lên. Vẽ lại sau khi lưu thì không, để trang không nháy. */
function render({ enter = false } = {}) {
  if (!D) return;
  const [, page = '', id] = location.hash.split('/');
  if (D.desktop && !D.settings.hasKey && !D.acts.some((a) => a.src === 'fit')) return setup();
  const shown = pages(), home = shown.find((p) => p[0] === D.settings?.startPage) ?? shown[0];
  const cur = page === 'buoi' ? null : shown.find((p) => p[0] === page) ?? (D.acts.length || D.daily.length ? home : shown.find((p) => p[0] === 'du-lieu'));
  const sel = h('select', { 'aria-label': 'Khoảng thời gian', onchange: () => { range = Number(sel.value); render(); } }, RANGES.map(([v, l]) => h('option', { value: String(v), selected: v === range }, l)));
  const body = cur ? cur[2]() : runPage(Number(id));
  document.title = `${cur ? cur[1] : 'Buổi tập'} · Chán Chạy`;
  const banners = [
    D.saved ? h('div', { class: 'banner offline', role: 'status' }, ico('offline'), ` Đang ngoại tuyến: số liệu lưu lúc ${hm24(D.saved)}.`) : null,
    updateBanner(),
    D.demo ? h('div', { class: 'banner demo' }, 'Dữ liệu mẫu do máy tạo ra, không phải số liệu thật') : null,
    D.health?.problem && cur?.[0] !== 'du-lieu' ? h('div', { class: 'banner alert', role: 'alert' }, ico('alert'), ` ${D.health.problem} `, h('a', { href: '#/du-lieu' }, 'Xem chi tiết')) : null,
  ].filter(Boolean);
  const isUtil = (p) => p[0] === 'du-lieu' || p[0] === 'cai-dat';
  const utils = shown.filter(isUtil);
  const themeBtn = !D.desktop ? h('button', { class: 'icon-btn', type: 'button', 'aria-label': themeLabel(), title: themeLabel(), onclick: () => { cycleTheme(); render(); } }, ico(themeIcon())) : null;
  root.replaceChildren(
    ...(banners.length ? [h('div', { class: 'banners' }, banners)] : []),
    h('header', { class: banners.length ? 'under-banner' : null }, h('div', { class: 'bar' }, h('h1', {}, h('a', { href: `#/${home[0]}` }, 'Chán Chạy')),
      h('div', { class: 'end' },
        cur && !['du-lieu', 'giao-an', 'cai-dat'].includes(cur[0]) ? sel : null,
        themeBtn,
        ...utils.map((p) => h('a', { class: 'util', href: `#/${p[0]}`, 'aria-label': p[1], title: p[1], 'aria-current': p === cur ? 'page' : null }, ico(p[4])))),
      h('nav', { 'aria-label': 'Trang' }, shown.map((p) => h('a', { href: `#/${p[0]}`, class: isUtil(p) ? 'nav-util' : null, 'aria-current': p === cur ? 'page' : !cur && p[0] === 'hoat-dong' ? 'true' : null },
        ico(p[4], 'ni'), h('span', { class: 'lf' }, p[1]), h('span', { class: 'ls', 'aria-hidden': 'true' }, p[3])))))),
    h('main', { tabindex: '-1', class: enter ? 'enter' : null }, body.filter(Boolean)));
  if (enter) [...root.querySelector('main').children].slice(0, 8).forEach((el, k) => el.style.setProperty('--k', k));
  header();
}
/** Các trang đã qua kèm vị trí cuộn, để nút quay lại trả về đúng chỗ đang xem. */
const trail = [{ hash: location.hash, y: 0 }];
history.scrollRestoration = 'manual';
/** Thanh trên cùng có bóng khi đã cuộn, để tách khỏi nội dung. */
const header = () => root.querySelector('header')?.classList.toggle('scrolled', scrollY > 4);
addEventListener('scroll', () => { if (trail.at(-1).hash === location.hash) trail.at(-1).y = scrollY; header(); }, { passive: true });
addEventListener('hashchange', () => {
  const back = trail.length > 1 && trail.at(-2).hash === location.hash;
  if (back) trail.pop(); else trail.push({ hash: location.hash, y: 0 });
  const { y } = trail.at(-1);
  render({ enter: true });
  root.querySelector('main')?.focus({ preventScroll: true });
  scrollTo(0, y);
});
const hm24 = (t) => { const d = new Date(t), p = (x) => String(x).padStart(2, '0'); return `${p(d.getHours())}:${p(d.getMinutes())} ngày ${p(d.getDate())}/${p(d.getMonth() + 1)}`; };
const busyPage = () => /giao-an|du-lieu|cai-dat/.test(location.hash); // trang có ô nhập: không làm mới giữa chừng
/** Có bản mới trên máy chủ thì tải lại trang (app cài trên điện thoại thường chỉ được đánh thức, không mở lại từ đầu). */
async function newVersion() {
  const mine = document.querySelector('script[type=module]')?.getAttribute('src');
  const html = await fetch('/', { cache: 'no-cache' }).then((r) => r.text());
  return mine && !html.includes(`src="${mine}"`);
}
async function refresh() {
  try {
    if (!D?.desktop && await newVersion()) return location.reload();
    await load(); const y = scrollY; render(); scrollTo(0, y);
  } catch { /* mất mạng: giữ số đang hiện */ }
}
// Mở lại app sau một lúc (thường gặp khi cài lên màn hình chính): lấy số mới, trừ khi đang xem dở một trang nhập liệu.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && D && Date.now() - loadedAt >= 30 * 60_000 && !busyPage()) refresh();
});
// Có mạng trở lại khi đang xem bản lưu: lấy số mới ngay.
addEventListener('online', () => { if (D?.saved && !busyPage()) refresh(); });
/** Xóa số liệu service worker đã lưu trên máy (khi đăng xuất). */
const forget = () => ('caches' in self ? caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('data')).map((k) => caches.delete(k)))) : Promise.resolve());
/** Bản web (https, hoặc http://localhost khi thử); bản desktop dùng giao thức riêng (runlab://) nên không cần service worker. */
const onWeb = location.protocol === 'https:' || (location.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(location.hostname));
if (onWeb && 'serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('service worker:', e)));

/** Đổi màu sáng/tối thủ công trên bản web (lưu cục bộ trên thiết bị). Bản desktop dùng cài đặt hệ thống của Tauri. */
const THEME_KEY = 'rl_theme';
const savedTheme = () => { try { const t = localStorage.getItem(THEME_KEY); return t === 'light' || t === 'dark' ? t : 'auto'; } catch { return 'auto'; } };
const isDarkNow = () => { const t = savedTheme(); return t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches); };
function applyWebTheme() {
  const t = savedTheme();
  if (t === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  const color = isDarkNow() ? '#191919' : '#ffffff';
  for (const m of document.querySelectorAll('meta[name="theme-color"]')) m.setAttribute('content', t === 'auto' ? (m.media.includes('dark') ? '#191919' : '#ffffff') : color);
}
const themeIcon = () => (isDarkNow() ? 'sun' : 'moon');
const themeLabel = () => ({ auto: 'Giao diện: theo hệ thống (bấm để đổi)', light: 'Giao diện: Sáng (bấm để đổi)', dark: 'Giao diện: Tối (bấm để đổi)' }[savedTheme()]);
function cycleTheme() {
  const next = isDarkNow() ? 'light' : 'dark';
  try { localStorage.setItem(THEME_KEY, next); } catch { /* chế độ riêng tư */ }
  applyWebTheme();
  toast(next === 'dark' ? 'Đã chuyển giao diện tối' : 'Đã chuyển giao diện sáng', next === 'dark' ? 'moon' : 'sun');
}
applyWebTheme();

/** Hộp thoại xác nhận đồng bộ giao diện (thay cho confirm() mặc định của trình duyệt). */
function confirmBox(text, fn) {
  const dlg = h('dialog', { class: 'confirm' },
    h('p', {}, text),
    h('div', { class: 'row' },
      h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Hủy'),
      h('button', { class: 'btn primary', type: 'button', onclick: () => { dlg.close(); fn(); } }, 'Đồng ý')));
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  document.body.append(dlg);
  dlg.showModal();
}

/** Thông báo ngắn ở cuối màn hình, tự ẩn. Dùng cho việc đã xong; lỗi vẫn hiện ngay cạnh chỗ thao tác. */
function toast(text, icon = 'check') {
  document.querySelector('.toast')?.remove();
  const t = h('div', { class: 'toast', role: 'status' }, ico(icon), text);
  document.body.append(t);
  setTimeout(() => t.classList.add('out'), 2200);
  setTimeout(() => t.remove(), 2600);
}

/**
 * Kéo xuống ở đầu trang để lấy số mới. Chỉ bật khi mở như app đã cài: trình duyệt thường đã có sẵn cử chỉ này.
 */
function pullToRefresh() {
  if (!matchMedia('(display-mode: standalone)').matches && !navigator.standalone) return;
  const ring = h('div', { class: 'ptr', 'aria-hidden': 'true' }, ico('sync'));
  document.body.append(ring);
  let x0 = null, y0 = null, dy = 0;
  addEventListener('touchstart', (e) => {
    const ok = scrollY <= 0 && !busyPage() && !e.target?.closest?.('.plot, .scroll');
    x0 = ok ? e.touches[0].clientX : null;
    y0 = ok ? e.touches[0].clientY : null;
    dy = 0;
  }, { passive: true });
  addEventListener('touchmove', (e) => {
    if (y0 == null) return;
    const dx = Math.abs(e.touches[0].clientX - x0);
    const raw = e.touches[0].clientY - y0;
    if (dx > raw * 0.7 && dy < 15) { y0 = null; return; }
    dy = Math.max(0, Math.min(120, raw));
    ring.style.setProperty('--y', `${dy}px`); ring.classList.toggle('ready', dy > 70); ring.classList.toggle('show', dy > 10);
  }, { passive: true });
  addEventListener('touchend', async () => {
    if (y0 == null) return;
    y0 = null;
    if (dy <= 70) { ring.classList.remove('show', 'ready'); return; }
    ring.classList.add('spin');
    try { await load(); const y = scrollY; render(); scrollTo(0, y); toast(D.saved ? 'Vẫn chưa có mạng' : 'Đã cập nhật', D.saved ? 'offline' : 'check'); }
    catch { toast('Không cập nhật được', 'alert'); }
    finally { ring.classList.remove('show', 'ready', 'spin'); }
  });
}

async function start() { await load(); render({ enter: true }); askUpdate(); }
setInterval(askUpdate, 3600_000);
// Bản desktop tự đồng bộ ở nền: có số mới thì vẽ lại, trừ khi đang ở trang có ô nhập.
setInterval(async () => {
  if (!D?.desktop || document.hidden || busyPage() || running) return;
  try { const st = await api('sync'); if (st.lastSync > (D.health?.lastSync ?? 0)) { await load(); const y = scrollY; render(); scrollTo(0, y); } } catch { /* thử lại lần sau */ }
}, 60_000);
pullToRefresh();
start().catch((e) => {
  if (!root.querySelector('.boot')) return; // đã hiện trang đăng nhập
  console.error(e);
  root.replaceChildren(h('div', { class: 'boot' }, h('p', { class: 'err', role: 'alert' }, navigator.onLine ? `Không tải được dữ liệu: ${e.message}` : 'Không có mạng.'), h('button', { class: 'btn', onclick: () => location.reload() }, 'Thử lại')));
});
