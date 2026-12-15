/** Đọc file FIT ngay trong trình duyệt: giải nén ZIP, lấy bản ghi từng giây, rồi tính toán cho một buổi. */

export async function unzipFit(buf) {
  const v = new DataView(buf), u8 = new Uint8Array(buf);
  if (String.fromCharCode(...u8.subarray(8, 12)) === '.FIT') return buf;
  let e = buf.byteLength - 22;
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('File tải về không phải ZIP');
  let p = v.getUint32(e + 16, true);
  for (let n = v.getUint16(e + 10, true); n > 0; n--) {
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true), nameLen = v.getUint16(p + 28, true);
    const local = v.getUint32(p + 42, true), name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nameLen));
    if (/\.fit$/i.test(name)) {
      const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
      const data = u8.slice(start, start + size);
      if (method === 0) return data.buffer;
      return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
    }
    p += 46 + nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  throw new Error('Buổi tập này không có file FIT (có thể được nhập từ GPX/TCX)');
}

const SIZES = { 0: 1, 1: 1, 2: 1, 3: 2, 4: 2, 5: 4, 6: 4, 7: 1, 8: 4, 9: 8, 10: 1, 11: 2, 12: 4, 13: 1, 14: 8, 15: 8, 16: 8 };
function read(v, o, type, le) {
  switch (type & 0x1f) {
    case 1: { const x = v.getInt8(o); return x === 0x7f ? null : x; }
    case 3: { const x = v.getInt16(o, le); return x === 0x7fff ? null : x; }
    case 4: { const x = v.getUint16(o, le); return x === 0xffff ? null : x; }
    case 5: { const x = v.getInt32(o, le); return x === 0x7fffffff ? null : x; }
    case 6: { const x = v.getUint32(o, le); return x === 0xffffffff ? null : x; }
    case 8: { const x = v.getFloat32(o, le); return Number.isFinite(x) ? x : null; }
    case 0: case 2: case 13: { const x = v.getUint8(o); return x === 0xff ? null : x; }
    default: return null;
  }
}
// Trường của message `record` (20) và `lap` (19): số hiệu → [tên, hệ số chia, độ lệch]
const FIELDS = { 253: ['t', 1, 0], 2: ['alt', 5, 500], 3: ['hr', 1, 0], 4: ['cad', 1, 0], 5: ['dist', 100, 0], 6: ['speed', 1000, 0], 7: ['power', 1, 0], 73: ['speed', 1000, 0], 78: ['alt', 5, 500] };
const LAP_FIELDS = { 7: ['elapsed', 1000, 0], 8: ['duration', 1000, 0], 9: ['dist', 100, 0], 13: ['speed', 1000, 0], 15: ['hr', 1, 0], 16: ['hrMax', 1, 0], 21: ['up', 1, 0], 110: ['speed', 1000, 0] };

/** Đọc các bản ghi của một loại message FIT (20 = record, 19 = lap). */
function parseMessages(buf, targetNum, fieldMap) {
  const v = new DataView(buf), out = [], defs = {};
  let base = 0;
  while (base + 12 <= buf.byteLength) { // file FIT có thể nối tiếp nhau
    const head = v.getUint8(base);
    if (v.getUint32(base + 8, false) !== 0x2e464954) { if (base) break; throw new Error('File FIT không hợp lệ'); }
    let p = base + head, lastT = 0;
    const end = Math.min(p + v.getUint32(base + 4, true), buf.byteLength);
    while (p < end) {
      const h = v.getUint8(p++);
      if (!(h & 0x80) && h & 0x40) { // định nghĩa
        const le = v.getUint8(p + 1) === 0, num = v.getUint16(p + 2, le), n = v.getUint8(p + 4), f = [];
        p += 5;
        for (let i = 0; i < n; i++, p += 3) f.push([v.getUint8(p), v.getUint8(p + 1), v.getUint8(p + 2)]);
        let dev = 0;
        if (h & 0x20) { const k = v.getUint8(p++); for (let i = 0; i < k; i++, p += 3) dev += v.getUint8(p + 1); }
        defs[h & 0x0f] = { le, num, f, dev, size: f.reduce((s, x) => s + x[1], 0) + dev };
        continue;
      }
      const d = defs[h & 0x80 ? (h >> 5) & 3 : h & 0x0f];
      if (!d) throw new Error('File FIT bị hỏng');
      if (p + d.size > end) break;
      const r = {};
      let o = p;
      for (const [id, size, type] of d.f) {
        // Dấu thời gian có ở mọi loại message và là mốc cho header nén.
        if (id === 253) { const t = read(v, o, type, d.le); if (t) lastT = r.t = t; }
        else if (d.num === targetNum && fieldMap[id] && size === SIZES[type & 0x1f]) {
          const x = read(v, o, type, d.le), [k, div, off] = fieldMap[id];
          if (x !== null) r[k] = x / div - off;
        }
        o += size;
      }
      if (h & 0x80) { const off = h & 0x1f; lastT += (off - (lastT & 0x1f) + 32) & 0x1f; r.t = lastT; }
      if (d.num === targetNum && (targetNum !== 20 || r.t)) out.push(r);
      p += d.size;
    }
    base = end + 2;
  }
  return out;
}

/** Trả về các bản ghi { t, dist, speed, hr, alt, cad, power }, t tính bằng giây. */
export const parseFit = (buf) => parseMessages(buf, 20, FIELDS);

/** Trả về các hiệp (lap) ghi trên đồng hồ: { lap, dist, duration, pace, hr, hrMax, up }. */
export function parseLaps(buf) {
  return parseMessages(buf, 19, LAP_FIELDS)
    .filter((l) => (l.duration ?? l.elapsed ?? 0) > 0)
    .map((l, i) => {
      const duration = l.duration ?? l.elapsed, dist = l.dist ?? 0;
      const pace = l.speed > 0 ? 1000 / l.speed : dist > 0 ? (duration / dist) * 1000 : null;
      return { lap: i + 1, dist, duration, pace, hr: l.hr ?? null, hrMax: l.hrMax ?? null, up: l.up ?? null };
    });
}

const MAX_GAP = 30; // chế độ ghi thông minh thường cách 7–10 giây, có lúc hơn; dài hơn mức này coi như tạm dừng

/** Các đoạn đang chạy giữa hai bản ghi liên tiếp. */
function moving(rec) {
  const seg = [];
  for (let i = 1; i < rec.length; i++) {
    const a = rec[i - 1], b = rec[i], dt = b.t - a.t;
    if (dt <= 0 || dt > MAX_GAP || a.dist == null || b.dist == null) continue;
    const m = b.dist - a.dist;
    if (m / dt >= 0.5 && m / dt < 12) seg.push({ dt, m, hr: b.hr, cad: b.cad, alt: b.alt, up: b.alt != null && a.alt != null ? b.alt - a.alt : 0, end: b.dist });
  }
  return seg;
}

/** Số giây ở từng mức nhịp tim, dạng "nhịp thấp nhất,giây,giây,…"; rỗng nếu file không có nhịp tim. */
export function hrHistogram(rec) {
  const sec = new Map();
  for (let i = 1; i < rec.length; i++) {
    const dt = rec[i].t - rec[i - 1].t, hr = rec[i].hr;
    if (dt > 0 && dt <= MAX_GAP && hr > 0) sec.set(hr, (sec.get(hr) ?? 0) + dt);
  }
  if (!sec.size) return '';
  const lo = Math.min(...sec.keys()), hi = Math.max(...sec.keys());
  return [lo, ...Array.from({ length: hi - lo + 1 }, (_, i) => sec.get(lo + i) ?? 0)].join(',');
}

/** Trôi nhịp tim: hiệu quả (tốc độ / nhịp tim) giảm bao nhiêu phần trăm ở nửa sau. */
export function decoupling(rec) {
  const s = moving(rec).filter((x) => x.hr > 0);
  const total = s.reduce((t, x) => t + x.dt, 0);
  if (total < 1200) return null;
  const half = [{ t: 0, m: 0, h: 0 }, { t: 0, m: 0, h: 0 }];
  let t = 0;
  for (const x of s) { const k = half[t < total / 2 ? 0 : 1]; t += x.dt; k.t += x.dt; k.m += x.m; k.h += x.hr * x.dt; }
  const ef = half.map((k) => k.m / k.h); // (m/t) / (h/t)
  return { pct: (1 - ef[1] / ef[0]) * 100, minutes: total / 60 };
}

export function kmSplits(rec) {
  const out = [];
  let cur = { dt: 0, m: 0, h: 0, ht: 0, up: 0 };
  const flush = () => { if (cur.m >= 100) out.push({ km: out.length + 1, meters: cur.m, pace: (cur.dt / cur.m) * 1000, hr: cur.ht ? cur.h / cur.ht : null, up: cur.up }); cur = { dt: 0, m: 0, h: 0, ht: 0, up: 0 }; };
  for (const x of moving(rec)) {
    cur.dt += x.dt; cur.m += x.m; cur.up += Math.max(0, x.up);
    if (x.hr) { cur.h += x.hr * x.dt; cur.ht += x.dt; }
    if (cur.m >= 1000) flush();
  }
  flush();
  return out;
}

/** Gom theo khoảng đều nhau để vẽ; làm mượt luôn nhiễu GPS từng giây. */
export function resample(rec, points = 180) {
  const s = moving(rec), total = s.reduce((t, x) => t + x.dt, 0);
  if (!total) return [];
  const step = Math.max(10, total / points), out = [];
  let c = null, t = 0;
  for (const x of s) {
    c ??= { t0: t, dt: 0, m: 0, h: 0, ht: 0, c: 0, ct: 0, a: 0, at: 0 };
    c.dt += x.dt; c.m += x.m; t += x.dt;
    if (x.hr) { c.h += x.hr * x.dt; c.ht += x.dt; }
    if (x.cad > 0) { c.c += x.cad * 2 * x.dt; c.ct += x.dt; }
    if (x.alt != null) { c.a += x.alt * x.dt; c.at += x.dt; }
    if (c.dt >= step) { out.push({ min: (c.t0 + c.dt / 2) / 60, km: x.end / 1000, pace: (c.dt / c.m) * 1000, hr: c.ht ? c.h / c.ht : null, spm: c.ct ? c.c / c.ct : null, alt: c.at ? c.a / c.at : null }); c = null; }
  }
  return out;
}

// Từ 140 bước/phút là chạy. Thiếu nhịp bước thì theo tốc độ: từ 1,9 m/s (khoảng 8:46/km).
const RUN_SPM = 140, RUN_SPEED = 1.9, MIN_BOUT = 20;
/**
 * Tách chạy và đi bộ trong một buổi. Đoạn ngắn dưới 20 giây (đổi nhịp, qua đường) được gộp vào đoạn trước.
 * Nhịp bước trong FIT là số chu kỳ một chân mỗi phút, nên nhân đôi thành bước/phút.
 */
export function runWalk(rec) {
  const s = moving(rec);
  if (!s.length) return null;
  const bouts = [];
  for (const x of s) {
    const run = x.cad > 0 ? x.cad * 2 >= RUN_SPM : x.m / x.dt >= RUN_SPEED, last = bouts.at(-1);
    if (last && last.run === run) { last.dt += x.dt; last.m += x.m; if (x.cad > 0) { last.c += x.cad * 2 * x.dt; last.ct += x.dt; } }
    else bouts.push({ run, dt: x.dt, m: x.m, c: x.cad > 0 ? x.cad * 2 * x.dt : 0, ct: x.cad > 0 ? x.dt : 0 });
  }
  const merged = [];
  for (const b of bouts) {
    const last = merged.at(-1);
    if (last && (b.dt < MIN_BOUT || last.run === b.run)) { last.dt += b.dt; last.m += b.m; last.c += b.c; last.ct += b.ct; } else merged.push({ ...b });
  }
  const part = (run) => {
    const p = merged.filter((b) => b.run === run), dt = p.reduce((t, b) => t + b.dt, 0), m = p.reduce((t, b) => t + b.m, 0), ct = p.reduce((t, b) => t + b.ct, 0);
    return { sec: dt, m, pace: m ? (dt / m) * 1000 : null, spm: ct ? p.reduce((t, b) => t + b.c, 0) / ct : null };
  };
  const runs = merged.filter((b) => b.run && b.dt >= 60);
  return { run: part(true), walk: part(false), bouts: runs.length, longest: Math.max(0, ...runs.map((b) => b.dt)), hasCadence: s.some((x) => x.cad > 0) };
}
