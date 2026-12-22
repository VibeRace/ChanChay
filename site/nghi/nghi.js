import { canShareFile, cardFile, cardName, downloadFile, drawTodayCard, sendFile } from '../js/share.js';
import { assess, checkHr } from './danh-gia.js';

// Theo lựa chọn sáng/tối đã đặt ở trang chính.
try { const t = localStorage.getItem('cc_site_theme'); if (t === 'dark' || t === 'light') document.documentElement.dataset.theme = t; } catch { /* bỏ qua */ }

const $ = (id) => document.getElementById(id);
const form = $('don'), result = $('ket-qua'), note = $('loi'), status = $('trang-thai');
let file = null;

const showSleep = () => { const t = `${$('ngu').value.replace('.', ',')} giờ`; $('ngu-so').textContent = t; $('ngu').setAttribute('aria-valuetext', t); };
$('ngu').addEventListener('input', showSleep);
showSleep();

const num = (id) => ($(id).value === '' ? null : Number($(id).value));
const pad = (v) => String(v).padStart(2, '0');

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const d = new Date(), data = new FormData(form), rhr = num('nhip'), base = num('thuong');
  note.textContent = checkHr(rhr, base) ?? '';
  if (note.textContent) { $('dong-ho').open = true; $(rhr == null ? 'nhip' : 'thuong').focus(); return; }
  const today = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const r = assess({ feel: data.get('cam-giac'), pain: data.get('dau'), sleep: Number($('ngu').value), rhr, base, today });
  const dow = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'][d.getDay()], holder = $('ten').value.trim().replace(/\s+/g, ' ');
  const canvas = drawTodayCard({ dateLabel: `${dow} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}`, ...r, holder });
  try {
    // Tạo sẵn file: Safari chỉ cho mở bảng chia sẻ ngay trong lúc bấm nút.
    file = await cardFile(canvas, cardName(r.level));
  } catch (err) { note.textContent = err.message; return; }
  // Dùng data URL để nhấn giữ lưu được cả trong trình duyệt của Facebook, Zalo.
  $('anh').src = canvas.toDataURL('image/png');
  $('anh').alt = [holder && `Cấp cho ${holder}.`, r.verdict, ...r.facts.map((x) => `${x}.`), ...r.reasons].filter(Boolean).join(' ');
  $('tieu-de').textContent = { rest: 'Đơn được duyệt!', easy: 'Duyệt một nửa: nhẹ thôi nhé.', go: 'Đơn bị từ chối: bạn khỏe quá.' }[r.level];
  $('gui').hidden = !canShareFile(file);
  $('luu').classList.toggle('primary', $('gui').hidden);
  status.textContent = '';
  form.hidden = true; result.hidden = false;
  scrollTo(0, 0); $('tieu-de').focus({ preventScroll: true });
});

$('gui').addEventListener('click', async () => { if ((await sendFile(file)).status === 'downloaded') status.textContent = 'Đã tải ảnh về máy.'; });
$('luu').addEventListener('click', () => { downloadFile(file); status.textContent = 'Đã tải ảnh về máy. Không thấy ảnh thì nhấn giữ vào ảnh phía trên để lưu.'; });
$('link').addEventListener('click', async () => {
  const url = location.href.split(/[?#]/)[0];
  try { await navigator.clipboard.writeText(url); status.textContent = 'Đã sao chép link. Dán vào nhóm để rủ mọi người cùng xin nghỉ.'; }
  catch { status.textContent = url; }
});
$('lai').addEventListener('click', () => { result.hidden = true; form.hidden = false; scrollTo(0, 0); $('nop').focus({ preventScroll: true }); });
