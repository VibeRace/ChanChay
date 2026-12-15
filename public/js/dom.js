/** Tạo phần tử. Chuỗi luôn thành text node nên tên hoạt động không thể chèn HTML. */
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'color') el.style.background = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(9).filter((x) => x != null && x !== false));
  return el;
}
export function s(tag, attrs = {}, ...kids) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  el.append(...kids.flat(9).filter((x) => x != null));
  return el;
}

const nf = [0, 1, 2].map((d) => new Intl.NumberFormat('vi-VN', { minimumFractionDigits: d, maximumFractionDigits: d }));
export const n = (x, d = 0) => (x == null || !Number.isFinite(x) ? '–' : nf[d].format(x));
export const signed = (x, d = 0) => (x == null ? '–' : ((r) => `${r > 0 ? '+' : r < 0 ? '−' : ''}${n(Math.abs(r), d)}`)(Number(x.toFixed(d))));
/** 5:07 hoặc 1:31:35 */
export function clock(sec) {
  if (sec == null || !Number.isFinite(sec)) return '–';
  const t = Math.round(sec), hh = Math.floor(t / 3600), mm = Math.floor((t % 3600) / 60), ss = String(t % 60).padStart(2, '0');
  return hh ? `${hh}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
}
export const hm = (sec) => (sec == null ? '–' : `${Math.floor(Math.round(sec / 60) / 60)}g${String(Math.round(sec / 60) % 60).padStart(2, '0')}`);
export const dmy = (d) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '–');
export const dm = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
