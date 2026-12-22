const REPO = 'VibeRace/ChanChay';
const FALLBACK = `https://github.com/${REPO}/releases/latest`;
const THEME_KEY = 'cc_site_theme';

// ---------- Giao diện Sáng / Tối ----------
const themeBtn = document.getElementById('themeBtn');
const savedTheme = () => { try { return localStorage.getItem(THEME_KEY) || 'auto'; } catch { return 'auto'; } };
const isDark = () => { const t = savedTheme(); return t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches); };
function applyTheme() {
  const t = savedTheme();
  if (t === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  if (themeBtn) themeBtn.textContent = isDark() ? '☀' : '☾';
}
themeBtn?.addEventListener('click', () => {
  const next = isDark() ? 'light' : 'dark';
  try { localStorage.setItem(THEME_KEY, next); } catch { /* bỏ qua */ }
  applyTheme();
});
applyTheme();

// ---------- Nhận diện hệ điều hành ----------
function detectOS() {
  const ua = navigator.userAgent || '';
  if (/Android|iPhone|iPad|iPod/i.test(ua)) return 'mobile';
  if (/Win/i.test(ua)) return 'win';
  if (/Mac/i.test(ua)) return 'mac';
  return 'other';
}

const os = detectOS();

// Tab hướng dẫn cài đặt Mac / Windows
const tabs = [...document.querySelectorAll('.tab[data-os]')];
const panes = [...document.querySelectorAll('.os-pane[data-pane]')];
function showOsTab(target) {
  tabs.forEach((b) => b.setAttribute('aria-selected', String(b.dataset.os === target)));
  panes.forEach((p) => { p.hidden = p.dataset.pane !== target; });
}
tabs.forEach((b) => b.addEventListener('click', () => showOsTab(b.dataset.os)));
if (os === 'win') showOsTab('win');

// Nút sao chép link trên điện thoại
const copyBtn = document.getElementById('copyBtn');
copyBtn?.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(location.href.split('#')[0]);
    copyBtn.textContent = '✓ Đã sao chép link — hãy gửi sang máy tính!';
    setTimeout(() => { copyBtn.textContent = 'Sao chép link để mở trên máy tính'; }, 2800);
  } catch {
    prompt('Sao chép đường dẫn này để mở trên máy tính:', location.href.split('#')[0]);
  }
});

// ---------- Tự động lấy link tải bản phát hành mới nhất ----------
const primaryBtn = document.getElementById('primaryBtn');
const dlHint = document.getElementById('dlHint');
const chipTip = document.getElementById('chipTip');
const linkMacArm = document.getElementById('linkMacArm');
const linkMacIntel = document.getElementById('linkMacIntel');
const linkWin = document.getElementById('linkWin');

function applyDownloadLinks(info) {
  const ver = info.version ? `Phiên bản mới nhất: ${info.version}` : 'Bản mới nhất trên GitHub Releases';
  if (linkMacArm) linkMacArm.href = info.macArm || FALLBACK;
  if (linkMacIntel) linkMacIntel.href = info.macIntel || FALLBACK;
  if (linkWin) linkWin.href = info.win || FALLBACK;

  if (os === 'mobile') {
    if (primaryBtn) primaryBtn.hidden = true;
    // Trên điện thoại chưa cài được app: đưa trang tạo giấy xin nghỉ lên làm nút chính.
    if (copyBtn) copyBtn.hidden = false;
    const nghi = document.getElementById('nghiBtn');
    nghi?.classList.add('primary');
    nghi?.parentElement?.prepend(nghi);
    if (dlHint) dlHint.textContent = `App Chán Chạy chạy trên máy tính Mac hoặc Windows (${ver}).`;
    if (chipTip) chipTip.hidden = true;
    return;
  }

  if (os === 'win') {
    if (primaryBtn) { primaryBtn.textContent = 'Tải cho Windows (.exe)'; primaryBtn.href = info.win || FALLBACK; }
    if (dlHint) dlHint.textContent = `${ver} · Windows 10/11 (64-bit)`;
    if (chipTip) chipTip.hidden = true;
  } else if (os === 'mac') {
    if (primaryBtn) { primaryBtn.textContent = 'Tải cho Mac — Apple Silicon (M1–M4)'; primaryBtn.href = info.macArm || FALLBACK; }
    if (dlHint) dlHint.textContent = `${ver} · macOS 11 trở lên`;
  } else {
    if (primaryBtn) { primaryBtn.textContent = 'Tải bản mới nhất (Mac / Windows)'; primaryBtn.href = FALLBACK; }
    if (dlHint) dlHint.textContent = ver;
  }
}

async function loadRelease() {
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } });
    if (!r.ok) throw new Error('no release');
    const rel = await r.json();
    const assets = rel.assets || [];
    const pick = (re) => assets.find((a) => re.test(a.name))?.browser_download_url;
    const version = (rel.tag_name || '').replace(/^desktop-/, '');
    applyDownloadLinks({
      version,
      macArm: pick(/aarch64.*\.dmg$/i) || pick(/arm64.*\.dmg$/i),
      macIntel: pick(/x64.*\.dmg$/i) || pick(/x86_64.*\.dmg$/i),
      win: pick(/setup\.exe$/i) || pick(/\.exe$/i),
    });
  } catch {
    applyDownloadLinks({ version: '', macArm: FALLBACK, macIntel: FALLBACK, win: FALLBACK });
  }
}

loadRelease();
