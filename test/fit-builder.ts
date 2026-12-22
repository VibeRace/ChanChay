/** Dựng file FIT của một buổi tập (có phần tổng kết) để thử nhập file. Số hiệu trường theo FIT Profile chính thức. */
const EPOCH = 631065600;
type Field = [id: number, size: 1 | 2 | 4, value: number | null | undefined];
const TYPE = { 1: 0x02, 2: 0x84, 4: 0x86 } as const;

/** Mỗi lần gọi ghi lại định nghĩa: file dài hơn nhưng đơn giản. */
function message(num: number, fields: Field[]): Buffer {
  const def = Buffer.from([0x40, 0, 0, num & 255, num >> 8, fields.length, ...fields.flatMap(([id, size]) => [id, size, TYPE[size]])]);
  const data = Buffer.alloc(1 + fields.reduce((s, f) => s + f[1], 0));
  let o = 1;
  for (const [, size, v] of fields) { data.writeUIntLE(v == null ? 2 ** (8 * size) - 1 : Math.round(v), o, size); o += size; }
  return Buffer.concat([def, data]);
}

export interface Leg { sport?: number; sub?: number; start: number; seconds: number; speed: number; hr?: number | null; cad?: number }
/** `start` là giây Unix; `offset` là độ lệch múi giờ ghi trong file (giây), null thì không ghi. */
export function buildFit(legs: Leg[], { offset = null as number | null, type = 4, session = true } = {}): Buffer {
  const out = [message(0, [[0, 1, type]])];
  for (const l of legs) {
    for (let t = 0; t <= l.seconds; t += 5) out.push(message(20, [[253, 4, l.start - EPOCH + t], [3, 1, l.hr], [5, 4, l.speed * t * 100], [73, 4, l.speed * 1000]]));
    if (session) out.push(message(18, [[253, 4, l.start - EPOCH + l.seconds], [2, 4, l.start - EPOCH], [5, 1, l.sport ?? 1], [6, 1, l.sub ?? 0], [7, 4, l.seconds * 1000], [8, 4, l.seconds * 1000],
      [9, 4, l.speed * l.seconds * 100], [11, 2, 300], [16, 1, l.hr], [17, 1, l.hr == null ? null : l.hr + 10], [18, 1, l.cad ?? 85], [22, 2, 12], [89, 2, 880], [91, 2, 2500], [134, 2, 10500]]));
  }
  const end = legs.at(-1)!.start - EPOCH + legs.at(-1)!.seconds;
  if (session) out.push(message(34, [[253, 4, end], [1, 2, legs.length], [5, 4, offset == null ? null : end + offset]]));
  const data = Buffer.concat(out), head = Buffer.alloc(12);
  head.writeUInt8(12, 0); head.writeUInt8(0x20, 1); head.writeUInt16LE(2195, 2); head.writeUInt32LE(data.length, 4); head.write('.FIT', 8);
  return Buffer.concat([head, data, Buffer.alloc(2)]);
}
