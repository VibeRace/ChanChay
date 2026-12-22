/** Trang tải và trang tạo giấy xin nghỉ, kiểm thử trên đúng thư mục sẽ xuất bản lên GitHub Pages. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';

const out = mkdtempSync(join(tmpdir(), 'chanchay-site-'));
after(() => rmSync(out, { recursive: true, force: true }));
execFileSync('sh', [join(import.meta.dirname, '../deploy/site.sh'), out]);
const { assess, checkHr, hours } = await import(pathToFileURL(join(out, 'nghi/danh-gia.js')).href);
const don = (o = {}) => assess({ feel: 'khoe', pain: 'khong', sleep: 7, today: '2026-12-22', ...o });

test('trang xuất bản không trỏ tới file thiếu', () => {
  for (const [page, dir] of [['index.html', '.'], ['nghi/index.html', 'nghi']]) {
    const html = readFileSync(join(out, page), 'utf8');
    for (const [, ref] of html.matchAll(/(?:href|src)="([^"#:]+)"/g)) assert.ok(existsSync(resolve(out, dir, ref)), `${page}: ${ref}`);
    const og = html.match(/og:image" content="https:\/\/viberace\.github\.io\/ChanChay\/([^"]+)"/)![1];
    assert.ok(existsSync(join(out, og)), `${page}: ${og}`);
  }
});

test('xét đơn xin nghỉ: khỏe thì từ chối, lười thì đi bộ, ốm hoặc đau rõ thì nghỉ', () => {
  assert.equal(don().level, 'go'); assert.deepEqual(don().reasons, []);
  assert.equal(don({ feel: 'luoi' }).level, 'easy');
  assert.equal(don({ feel: 'met' }).level, 'easy');
  assert.equal(don({ feel: 'kiet' }).level, 'rest');
  assert.equal(don({ feel: 'om' }).level, 'rest');
  assert.equal(don({ pain: 'hoi' }).level, 'easy');
  assert.equal(don({ pain: 'ro' }).level, 'rest');
});

test('xét đơn xin nghỉ: giấc ngủ và nhịp tim theo đúng quy tắc của app', () => {
  assert.equal(don({ sleep: 6 }).level, 'go');
  assert.equal(don({ sleep: 5 }).level, 'easy');
  assert.deepEqual(don({ sleep: 5 }).reasons, ['Đêm qua chỉ ngủ 5 giờ.']);
  assert.equal(don({ rhr: 54, base: 50 }).level, 'go');
  assert.equal(don({ rhr: 55, base: 50 }).level, 'easy');
  assert.equal(don({ rhr: 58, base: 50 }).level, 'rest');
  assert.deepEqual(don({ rhr: 58, base: 50 }).facts, ['Ngủ 7g', 'Nhịp tim nghỉ 58 · thường 50']);
  // Lý do nặng nhất đứng trước vì ảnh chỉ ghi hai lý do.
  const r = don({ feel: 'luoi', pain: 'ro', sleep: 4.5 });
  assert.match(r.reasons[0], /Đang đau rõ/); assert.match(r.reasons[1], /4 giờ 30 phút/); assert.match(r.reasons[2], /lười/);
});

test('nhịp tim trên đơn: để trống cả hai hoặc điền đủ, trong khoảng hợp lý', () => {
  assert.equal(checkHr(null, null), null); assert.equal(checkHr(62, 54), null);
  assert.match(checkHr(62, null)!, /cả nhịp tim/); assert.match(checkHr(620, 54)!, /30–120/);
  assert.equal(hours(4.5), '4g30'); assert.equal(hours(7), '7g');
});
