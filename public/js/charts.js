import { dm, dmy, h, n, s } from './dom.js';

import { ico } from './icons.js';

const MAX_GAP = 30;
/** Hiệu ứng vẽ dần chỉ chạy một lần, khi biểu đồ lần đầu lọt vào màn hình, và tắt khi người dùng chọn giảm chuyển động. */
const motion = () => !matchMedia('(prefers-reduced-motion: reduce)').matches;
export const empty = (text) => h('div', { class: 'empty' }, ico('inbox', 'ic big'), h('p', {}, text));
const HEIGHT = 220, PAD = { t: 12, r: 14, b: 24, l: 44 };

export function ticks(lo, hi, count = 4) {
  const span = hi - lo || 1, raw = span / count, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((x) => x >= raw);
  const out = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + 1e-9; v += step) out.push(Math.abs(v) < 1e-12 ? 0 : v);
  return out;
}
const pathOf = (pts) => { let d = '', pen = false; for (const p of pts) { if (p[1] == null) { pen = false; continue; } d += `${pen ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`; pen = true; } return d; };
const defined = (a) => a.filter((x) => x != null && Number.isFinite(x));
const tickDigits = (t) => (t.some((v) => Math.abs(v * 10 - Math.round(v * 10)) > 1e-6) ? 2 : t.some((v) => !Number.isInteger(Math.round(v * 10) / 10)) ? 1 : 0);

function legend(items) {
  return items.length > 1 ? h('div', { class: 'legend' }, items.map((i) => h('span', {}, h('i', { color: i.color, class: i.line ? 'ln' : '' }), i.name))) : null;
}

/** Khung chung: vẽ lại theo bề rộng, tooltip, phím mũi tên. `draw` trả về { svg, hit(x) → chỉ số, anchor(i), tip(i) }. */
function frame(label, legendItems, draw) {
  const plot = h('div', { class: 'plot', tabindex: '0', role: 'img', 'aria-label': `${label}. Dùng phím mũi tên để xem từng điểm, hoặc mở bảng số liệu.` });
  let cur = null, width = 0, idx = -1;
  const tip = h('div', { class: 'tip', hidden: true });
  // Trên màn hình cảm ứng, chạm ra ngoài biểu đồ thì ẩn tooltip.
  const dismiss = (e) => { if (!plot.contains(e.target)) show(-1); };
  const show = (i) => {
    idx = i;
    if (!cur || !cur.count) return;
    cur.mark?.(i);
    tip.hidden = i < 0;
    document.removeEventListener('pointerdown', dismiss, true);
    if (i < 0) return;
    document.addEventListener('pointerdown', dismiss, true);
    const t = cur.tip(i);
    tip.replaceChildren(h('b', {}, t.title), ...t.rows.map((r) => h('div', {}, h('span', {}, r.color ? h('i', { color: r.color }) : null, r.name), r.value)));
    const a = cur.anchor(i), w = tip.offsetWidth, th = tip.offsetHeight, ph = plot.clientHeight;
    const x = a.x + 14 + w > width ? Math.max(0, a.x - w - 14) : a.x + 14;
    const y = Math.max(0, Math.min(Math.max(0, ph - th), a.y - 20));
    tip.style.transform = `translate(${x}px, ${y}px)`;
  };
  let first = true;
  const render = () => {
    width = plot.clientWidth;
    if (!width) return;
    cur = draw(width);
    plot.replaceChildren(cur.svg, tip);
    tip.hidden = true;
    if (first && motion()) {
      first = false;
      const svg = cur.svg;
      svg.classList.add('wait');
      const io = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) { svg.classList.replace('wait', 'anim'); io.disconnect(); } }, { rootMargin: '0px 0px -8% 0px' });
      io.observe(plot);
    }
  };
  const at = (e) => { const b = plot.getBoundingClientRect(); cur && show(cur.hit(e.clientX - b.left, e.clientY - b.top)); };
  plot.addEventListener('pointermove', at);
  plot.addEventListener('pointerdown', at);
  // Trên màn hình cảm ứng, nhấc tay lên vẫn giữ số liệu để đọc; chạm ra ngoài thì ẩn (blur).
  plot.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') show(-1); });
  plot.addEventListener('blur', () => show(-1));
  plot.addEventListener('keydown', (e) => {
    if (!cur?.count) return;
    const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (d) { e.preventDefault(); show(Math.min(cur.count - 1, Math.max(0, (idx < 0 ? (d > 0 ? -1 : cur.count) : idx) + d))); }
  });
  let last = 0;
  new ResizeObserver(() => { if (plot.clientWidth !== last) { last = plot.clientWidth; render(); } }).observe(plot);
  return h('div', {}, legend(legendItems), plot);
}

function axes(W, H, yt, y, fmt, xt) {
  return [
    yt.map((v) => [s('line', { x1: PAD.l, x2: W - PAD.r, y1: y(v), y2: y(v), stroke: 'var(--line)' }), s('text', { x: PAD.l - 8, y: y(v) + 4, 'text-anchor': 'end' }, fmt(v))]),
    xt.map((t) => s('text', { x: t.x, y: H - 6, 'text-anchor': t.anchor ?? 'middle' }, t.label)),
  ];
}
function dayTicks(days, x, W) {
  const k = Math.max(2, Math.min(7, Math.floor((W - PAD.l) / 95))), long = days.length > 1 && Date.parse(days.at(-1)) - Date.parse(days[0]) > 300 * 864e5;
  return Array.from({ length: k }, (_, i) => Math.round((i * (days.length - 1)) / (k - 1)))
    .filter((v, i, a) => a.indexOf(v) === i)
    .map((i, j, a) => ({ x: x(i), label: long ? `${days[i].slice(5, 7)}/${days[i].slice(0, 4)}` : dm(days[i]), anchor: j === a.length - 1 && a.length > 1 ? 'end' : j === 0 ? 'start' : 'middle' }));
}

/**
 * Đường theo ngày. series: [{ name, color, values[], dots?, area? }], cùng chiều dài với `days`.
 * band: { name, lo[], hi[] }; refs: [{ v, label }]; invert: giá trị nhỏ ở trên (dùng cho pace).
 */
export function lineChart({ label, days, xLabels, series, band, refs = [], fmt = (v) => n(v), tickFmt, height = HEIGHT, zero = false, invert = false, marks }) {
  const all = defined([...series.flatMap((q) => q.values), ...(band ? [...band.lo, ...band.hi] : []), ...refs.map((r) => r.v)]);
  if (!all.length) return empty('Chưa có dữ liệu trong khoảng này');
  let lo = Math.min(...all), hi = Math.max(...all);
  if (zero) { lo = Math.min(0, lo); hi = Math.max(0, hi); }
  const m = (hi - lo || Math.abs(hi) || 1) * 0.07;
  if (!(zero && lo === 0)) lo -= m;
  hi += m;
  const items = [...series.map((q) => ({ ...q, line: !q.dots })), ...(band ? [{ name: band.name, color: 'var(--line)' }] : [])];
  return frame(label, items, (W) => {
    const H = height, N = days.length;
    const x = (i) => PAD.l + (N < 2 ? 0.5 : i / (N - 1)) * (W - PAD.l - PAD.r);
    const y = (v) => { const p = (v - lo) / (hi - lo); return PAD.t + (invert ? p : 1 - p) * (H - PAD.t - PAD.b); };
    const yt = ticks(lo, hi), dg = tickDigits(yt);
    const cross = s('g', {});
    const pts = (vals) => vals.map((v, i) => [x(i), v == null ? null : y(v)]);
    // Nối qua vài ngày trống để chuỗi thưa vẫn thành đường, nhưng ngắt khi trống quá MAX_GAP ngày: không vẽ ra xu hướng không đo được.
    const line = (q) => { let prev = -1; return pathOf(pts(q.values).flatMap((p, i) => { if (p[1] == null) return []; const cut = prev >= 0 && i - prev > MAX_GAP; prev = i; return cut ? [[0, null], p] : [p]; })); };
    const bandPath = () => { const ok = days.map((_, i) => i).filter((i) => band.lo[i] != null && band.hi[i] != null); return ok.length < 2 ? '' : `M${ok.map((i) => `${x(i).toFixed(1)},${y(band.hi[i]).toFixed(1)}`).join('L')}L${ok.reverse().map((i) => `${x(i).toFixed(1)},${y(band.lo[i]).toFixed(1)}`).join('L')}Z`; };
    const svg = s('svg', { height: H, viewBox: `0 0 ${W} ${H}` },
      axes(W, H, yt, y, tickFmt ?? ((v) => n(v, dg)), xLabels ? xLabels(x, W) : dayTicks(days, x, W)),
      band ? s('path', { class: 'area', d: bandPath(), fill: 'var(--neutral)', opacity: 0.22 }) : null,
      refs.map((r) => [s('line', { x1: PAD.l, x2: W - PAD.r, y1: y(r.v), y2: y(r.v), stroke: 'var(--ink2)', 'stroke-width': 1.5, 'stroke-dasharray': '6 4' }), s('text', { x: W - PAD.r, y: y(r.v) - 5, 'text-anchor': 'end' }, r.label)]),
      series.map((q) => (q.dots
        // Cả chuỗi chấm là một nét vẽ (đoạn dài 0, đầu tròn): nhẹ hơn hàng nghìn thẻ circle.
        ? s('path', { class: 'dots', d: pts(q.values).filter((p) => p[1] != null).map((p) => `M${p[0].toFixed(1)},${p[1].toFixed(1)}h0`).join(''), stroke: q.color, 'stroke-width': N > 400 ? 5 : 7, 'stroke-linecap': 'round', opacity: 0.55 })
        : [q.area ? s('path', { d: `${line(q)}L${x(q.values.findLastIndex((v) => v != null))},${y(Math.max(lo, 0))}L${x(q.values.findIndex((v) => v != null))},${y(Math.max(lo, 0))}Z`, class: 'area', fill: q.color, opacity: 0.1 }) : null,
          s('path', { class: 'ln', pathLength: 1, d: line(q), fill: 'none', stroke: q.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' })])),
      cross);
    // Chuỗi dạng chấm thường thưa: chỉ dừng ở ngày có số liệu.
    const stops = days.map((_, i) => i).filter((i) => series.some((q) => q.values[i] != null));
    const nearest = (px) => { let b = -1, bd = Infinity; stops.forEach((i, k) => { const d = Math.abs(x(i) - px); if (d < bd) { bd = d; b = k; } }); return b; };
    return {
      svg, count: stops.length, hit: (px) => nearest(px),
      anchor: (k) => { const i = stops[k]; return { x: x(i), y: Math.min(...defined(series.map((q) => (q.values[i] == null ? null : y(q.values[i]))))) }; },
      mark: (k) => { const i = stops[k]; cross.replaceChildren(...(k < 0 ? [] : [s('line', { x1: x(i), x2: x(i), y1: PAD.t, y2: H - PAD.b, stroke: 'var(--ink2)' }),
        ...series.filter((q) => q.values[i] != null).map((q) => s('circle', { cx: x(i), cy: y(q.values[i]), r: 4, fill: q.color, stroke: 'var(--surface)', 'stroke-width': 2 }))])); },
      tip: (k) => { const i = stops[k]; return { title: marks?.[i] ?? (xLabels ? days[i] : dmy(days[i])), rows: [
        ...series.filter((q) => q.values[i] != null).map((q) => ({ name: q.name, color: q.color, value: (q.fmt ?? fmt)(q.values[i]) })),
        ...(band && band.lo[i] != null ? [{ name: band.name, value: `${fmt(band.lo[i])}–${fmt(band.hi[i])}` }] : []),
        ...refs.map((r) => ({ name: r.label, value: '' }))] }; },
    };
  });
}

/** Cột theo nhóm (tuần, km). series xếp chồng: [{ name, color, values[] }]; hỗ trợ giá trị âm khi chỉ có một series. */
export function barChart({ label, cats, catLabel = dm, tipTitle, series, fmt = (v) => n(v), tickFmt, height = HEIGHT, refs = [], extra, color }) {
  const tot = cats.map((_, i) => series.reduce((t, q) => t + (q.values[i] ?? 0), 0));
  if (!tot.some(Boolean)) return empty('Chưa có dữ liệu trong khoảng này');
  const lo = Math.min(0, ...tot) * 1.08, hi = Math.max(0, ...tot, ...refs.map((r) => r.v)) * 1.08 || 1;
  return frame(label, series, (W) => {
    const H = height, N = cats.length, band = (W - PAD.l - PAD.r) / N, bw = Math.max(1.5, Math.min(24, band - 2));
    const cx = (i) => PAD.l + band * (i + 0.5), y = (v) => PAD.t + (1 - (v - lo) / (hi - lo)) * (H - PAD.t - PAD.b);
    const yt = ticks(lo, hi), dg = tickDigits(yt), every = Math.max(1, Math.ceil(54 / band));
    const hover = s('rect', { y: PAD.t, height: H - PAD.t - PAD.b, width: band, fill: 'var(--ink2)', opacity: 0, 'pointer-events': 'none' });
    const bars = cats.map((_, i) => {
      let acc = 0;
      const tops = series.map((q, k) => ((q.values[i] ?? 0) !== 0 ? k : -1)).filter((k) => k >= 0).at(-1);
      return series.map((q, k) => {
        const v = q.values[i] ?? 0;
        if (!v) return null;
        const y0 = y(acc), y1 = y(acc + v); acc += v;
        const gap = k > 0 && Math.abs(y0 - y1) > 3 ? 2 : 0, x0 = cx(i) - bw / 2, a = y0 - gap * Math.sign(v), r = k === tops ? Math.min(4, bw / 2, Math.abs(a - y1)) : 0, dir = v > 0 ? 1 : -1;
        const el = s('path', { class: v < 0 ? 'bar neg' : 'bar', fill: color ? color(v) : q.color, d: `M${x0},${a}V${y1 + r * dir}Q${x0},${y1} ${x0 + r},${y1}H${x0 + bw - r}Q${x0 + bw},${y1} ${x0 + bw},${y1 + r * dir}V${a}Z` });
        el.style.setProperty('--d', `${Math.round((i / N) * 400)}ms`); // cột mọc lần lượt từ trái sang
        return el;
      });
    });
    const svg = s('svg', { height: H, viewBox: `0 0 ${W} ${H}` },
      axes(W, H, yt, y, tickFmt ?? ((v) => n(v, dg)), cats.map((c, i) => ({ x: cx(i), label: catLabel(c), i })).filter((t) => (N - 1 - t.i) % every === 0 && t.x > PAD.l + 8)),
      hover, bars,
      refs.map((r) => [s('line', { x1: PAD.l, x2: W - PAD.r, y1: y(r.v), y2: y(r.v), stroke: 'var(--ink2)', 'stroke-width': 1.5, 'stroke-dasharray': '6 4' }), s('text', { x: W - PAD.r, y: y(r.v) - 5, 'text-anchor': 'end' }, r.label)]));
    return {
      svg, count: N, hit: (px) => Math.min(N - 1, Math.max(0, Math.floor((px - PAD.l) / band))),
      anchor: (i) => ({ x: cx(i), y: y(Math.max(0, tot[i])) }),
      mark: (i) => { hover.setAttribute('opacity', i < 0 ? 0 : 0.1); if (i >= 0) hover.setAttribute('x', cx(i) - band / 2); },
      tip: (i) => ({ title: (tipTitle ?? ((c) => `Tuần ${dmy(c)}`))(cats[i]), rows: [
        ...series.map((q) => ({ name: q.name, color: color ? color(q.values[i]) : q.color, value: fmt(q.values[i] ?? 0) })).reverse(), ...(extra?.(i) ?? [])] }),
    };
  });
}

/** Tương quan: chấm là r, thanh là khoảng tin cậy 95%. */
export function forest({ label, rows }) {
  return frame(label, [], (W) => {
    // Màn hình hẹp: nhãn nằm trên thanh thay vì bên trái, để không phải cắt chữ.
    const narrow = W < 620, rowH = narrow ? 58 : 46, H = rows.length * rowH + 24, left = narrow ? 6 : 290, x = (r) => left + ((r + 1) / 2) * (W - left - 46);
    const mid = (i) => i * rowH + (narrow ? 40 : rowH / 2);
    const svg = s('svg', { height: H, viewBox: `0 0 ${W} ${H}` },
      [-1, -0.5, 0, 0.5, 1].map((v) => [s('line', { x1: x(v), x2: x(v), y1: 0, y2: H - 22, stroke: v ? 'var(--line)' : 'var(--ink2)' }), s('text', { x: x(v), y: H - 6, 'text-anchor': 'middle' }, n(v, Number.isInteger(v) ? 0 : 1))]),
      rows.map((r, i) => { const cy = mid(i), clear = r.r != null && (r.lo > 0 || r.hi < 0), c = clear ? 'var(--s1)' : 'var(--neutral)';
        return [narrow ? s('rect', { x: 0, y: cy - 34, width: W, height: 20, fill: 'var(--surface)' }) : null, s('text', { x: 0, y: narrow ? cy - 19 : cy + 4, class: 'strong' }, r.label),
          r.r == null ? s('text', { x: x(0) + 8, y: cy + 4 }, `chưa đủ dữ liệu (${r.n})`) : [
            s('line', { x1: x(r.lo), x2: x(r.hi), y1: cy, y2: cy, stroke: c, 'stroke-width': 3, 'stroke-linecap': 'round' }),
            s('circle', { cx: x(r.r), cy, r: 6, fill: c, stroke: 'var(--surface)', 'stroke-width': 2 }),
            s('text', { x: W, y: cy + 4, 'text-anchor': 'end', class: 'strong' }, n(r.r, 2))]]; }));
    return { svg, count: rows.length, hit: (_, py) => Math.min(rows.length - 1, Math.max(0, Math.floor(py / rowH))),
      anchor: (i) => ({ x: x(rows[i].r ?? 0), y: mid(i) }),
      tip: (i) => ({ title: rows[i].label, rows: rows[i].r == null ? [{ name: 'Số cặp', value: n(rows[i].n) }] : [{ name: 'Hệ số Spearman', value: n(rows[i].r, 2) }, { name: 'Khoảng tin cậy 95%', value: `${n(rows[i].lo, 2)} đến ${n(rows[i].hi, 2)}` }, { name: 'Số cặp', value: n(rows[i].n) }] }) };
  });
}

/** Thẻ có tiêu đề, giải thích và nút chuyển sang bảng số liệu. */
export function card({ title, sub, cls = '', body, table, icon }) {
  const holder = h('div', {}, body);
  let grid = null;
  const btn = table && h('button', { class: 'link', type: 'button', 'aria-pressed': 'false', onclick: () => {
    const on = btn.getAttribute('aria-pressed') !== 'true';
    btn.setAttribute('aria-pressed', String(on));
    btn.textContent = on ? 'Biểu đồ' : 'Bảng';
    grid ??= dataTable(table);
    holder.replaceChildren(on ? grid : body);
  } }, 'Bảng');
  return h('section', { class: `card ${cls}` }, h('div', { class: 'head' }, h('div', {}, h('h2', {}, icon ? ico(icon) : null, title), sub ? h('p', {}, sub) : null), btn || null), holder);
}
export function dataTable({ head, rows }) {
  return h('div', { class: 'scroll', tabindex: '0' }, h('table', {}, h('thead', {}, h('tr', {}, head.map((c) => h('th', { scope: 'col' }, c)))), h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c) => h('td', {}, c)))))));
}
