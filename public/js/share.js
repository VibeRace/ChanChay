/**
 * Vẽ thẻ vuông 1080×1080 ("Giấy xin nghỉ chạy" / "Thẻ hôm nay") thuần bằng Canvas để lưu PNG hoặc chia sẻ.
 * Không cần thư viện ngoài, không lộ dữ liệu nhạy cảm (không GPS; chỉ có tên khi người dùng tự gõ ở trang site/nghi).
 * Dùng chung cho app và trang tạo giấy xin nghỉ trên GitHub Pages.
 */
/** Người nhận ảnh gõ địa chỉ này là tự làm được giấy cho mình. */
const LINK = 'viberace.github.io/ChanChay/nghi';
const ACCENT = { go: '#0aac23', easy: '#fbb315', rest: '#dc3c3d' };
const HEAD = {
  rest: 'GIẤY XÁC NHẬN HÔM NAY ĐƯỢC Ở NHÀ',
  easy: 'GIẤY PHÉP CHẠY NHẸ / ĐI BỘ CHO VUI',
  go: 'GIẤY XÁC NHẬN ĐỦ SỨC XỎ GIÀY',
};
const STAMP = {
  rest: 'ĐƯỢC PHÉP NGHỈ',
  easy: 'CHẠY CHẬM THÔI',
  go: 'RA ĐƯỜNG THÔI',
};
const CLOSING = {
  rest: 'Kết luận: Cất giày, đắp chăn, mai tính. Khoa học cho phép nghỉ, không cần chạy bù.',
  easy: 'Kết luận: Chạy chậm cho cô bán xôi đi bộ qua mặt cũng được — miễn nhịp tim đẹp.',
  go: 'Kết luận: Cơ thể đang ổn áp. Bỏ qua pace, ra hít thở chút gió trời thôi.',
};

function wrap(ctx, text, maxW) {
  const words = String(text).split(/\s+/), lines = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(next).width > maxW && cur) { lines.push(cur); cur = w; } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') { ctx.roundRect(x, y, w, h, r); return; }
  const rr = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** Vẽ thẻ Hôm nay, trả về canvas. `holder`: tên người được cấp giấy, nếu có. */
export function drawTodayCard({ dateLabel, level, verdict, facts = [], reasons = [], fun = true, holder = '' }) {
  const S = 1080, c = document.createElement('canvas');
  c.width = S; c.height = S;
  const ctx = c.getContext('2d');
  const accent = ACCENT[level] ?? ACCENT.go;
  const font = (w, sz) => `${w} ${sz}px system-ui, -apple-system, 'Segoe UI', sans-serif`;

  // Nền tối tối giản + khung giấy xác nhận
  ctx.fillStyle = '#0d0f12';
  ctx.fillRect(0, 0, S, S);
  roundRect(ctx, 56, 56, S - 112, S - 112, 36);
  ctx.fillStyle = '#171a20';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#2b303a';
  ctx.stroke();

  // Dải màu trạng thái trên cùng bên trong thẻ
  ctx.save();
  roundRect(ctx, 56, 56, S - 112, S - 112, 36);
  ctx.clip();
  ctx.fillStyle = accent;
  ctx.fillRect(56, 56, S - 112, 14);
  ctx.restore();

  // Đầu thẻ: thương hiệu + ngày
  let y = 148;
  ctx.fillStyle = '#9ca3af';
  ctx.font = font(600, 28);
  ctx.fillText('CHÁN CHẠY · BẢN TIN SÁNG', 112, y);
  ctx.textAlign = 'right';
  ctx.fillText(dateLabel.toUpperCase(), S - 112, y);
  ctx.textAlign = 'left';

  // Tiêu đề giấy xác nhận
  y += 72;
  ctx.fillStyle = accent;
  ctx.font = font(700, 34);
  for (const ln of wrap(ctx, HEAD[level] ?? HEAD.go, S - 224)) { ctx.fillText(ln, 112, y); y += 44; }

  // Nhận định chính
  y += 26;
  ctx.fillStyle = '#f3f4f6';
  ctx.font = font(700, 52);
  for (const ln of wrap(ctx, verdict, S - 224)) { ctx.fillText(ln, 112, y); y += 66; }

  // Đường kẻ mảnh
  y += 18;
  ctx.fillStyle = '#2b303a';
  ctx.fillRect(112, y, S - 224, 2);
  y += 46;

  if (holder) {
    ctx.fillStyle = '#f3f4f6';
    ctx.font = font(700, 30);
    ctx.fillText(wrap(ctx, `Cấp cho: ${holder}`, S - 224)[0], 112, y);
    y += 46;
  }

  // Các con số thực tế (nhịp tim nghỉ, giấc ngủ...)
  ctx.fillStyle = '#d1d5db';
  ctx.font = font(500, 30);
  for (const f of facts.slice(0, 3)) {
    for (const ln of wrap(ctx, `• ${f}`, S - 224)) { ctx.fillText(ln, 112, y); y += 42; }
  }
  if (reasons.length) {
    y += 10;
    ctx.fillStyle = '#9ca3af';
    ctx.font = font(400, 28);
    for (const r of reasons.slice(0, 2)) {
      const lines = wrap(ctx, `— ${r}`, S - 224);
      if (y + (lines.length - 1) * 38 > S - 310) break; // chừa chỗ cho câu kết và con dấu
      for (const ln of lines) { ctx.fillText(ln, 112, y); y += 38; }
    }
  }

  // Câu kết vui (nếu bật giọng văn vui) — giới hạn bề rộng để không đè lên con dấu góc phải
  if (fun) {
    ctx.fillStyle = '#e5e7eb';
    ctx.font = font(500, 26);
    const lines = wrap(ctx, CLOSING[level] ?? CLOSING.go, S - 520);
    let cy = S - 220 - (lines.length - 1) * 36;
    for (const ln of lines) { ctx.fillText(ln, 112, cy); cy += 36; }
  }

  // Con dấu nghiêng góc phải dưới
  ctx.save();
  ctx.translate(S - 260, S - 190);
  ctx.rotate(-0.14);
  roundRect(ctx, -165, -42, 330, 84, 14);
  ctx.lineWidth = 5;
  ctx.strokeStyle = accent;
  ctx.stroke();
  ctx.fillStyle = accent;
  ctx.font = font(800, 28);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(STAMP[level] ?? STAMP.go, 0, 2);
  ctx.restore();

  // Chân thẻ
  ctx.fillStyle = '#9ca3af';
  ctx.font = font(600, 26);
  ctx.fillText(LINK, 112, S - 104);
  return c;
}

export const cardName = (level) => (level === 'go' ? 'chanchay-hom-nay.png' : 'giay-xin-nghi-chay.png');

/** Đổi canvas thành file PNG để chia sẻ hoặc tải về. */
export async function cardFile(c, filename) {
  const blob = await new Promise((ok) => c.toBlob(ok, 'image/png'));
  if (!blob) throw new Error('Không tạo được ảnh');
  return new File([blob], filename, { type: 'image/png' });
}

export const canShareFile = (file) => !!navigator.canShare?.({ files: [file] });

export function downloadFile(file) {
  const url = URL.createObjectURL(file), a = document.createElement('a');
  a.href = url; a.download = file.name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return { status: 'downloaded' };
}

/** Mở bảng chia sẻ của điện thoại; máy không hỗ trợ thì tải về. */
export async function sendFile(file) {
  if (canShareFile(file)) {
    try { await navigator.share({ files: [file], title: 'Chán Chạy' }); return { status: 'shared' }; }
    catch (e) { if (e?.name === 'AbortError') return { status: 'cancelled' }; }
  }
  return downloadFile(file);
}

/** Vẽ và tải về (hoặc mở chia sẻ trên điện thoại, lưu vào Tải về trên Desktop) ảnh PNG của thẻ Hôm nay. */
export async function shareTodayCard({ desktop = false, ...card }) {
  const c = drawTodayCard(card), filename = cardName(card.level);
  if (desktop) {
    const data = c.toDataURL('image/png');
    const r = await fetch('/api/export-png', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filename, data }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error ?? `Lỗi HTTP ${r.status}`);
    return { status: 'saved', path: j.path };
  }
  return sendFile(await cardFile(c, filename));
}
