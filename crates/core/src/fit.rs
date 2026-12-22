//! Đọc file FIT đủ để biết số giây ở từng mức nhịp tim, giống parseFit + hrHistogram trong public/js/fit.js.
use std::collections::BTreeMap;
use std::io::{Cursor, Read};

/// Khoảng cách giữa hai bản ghi dài hơn mức này coi như tạm dừng.
const MAX_GAP: u32 = 30;
/// Giới hạn kích thước giải nén của một file FIT (32 MiB) để tránh tốn bộ nhớ khi gặp file lỗi.
pub const MAX_FIT_BYTES: u64 = 32 << 20;

/// Garmin trả file zip chứa một file .fit; có khi trả thẳng file FIT.
pub fn unzip_fit(buf: &[u8]) -> Result<Vec<u8>, String> {
    if buf.len() >= 12 && &buf[8..12] == b".FIT" { return Ok(buf.to_vec()); }
    let mut z = zip::ZipArchive::new(Cursor::new(buf)).map_err(|_| "File tải về không phải ZIP".to_string())?;
    for i in 0..z.len() {
        let f = z.by_index(i).map_err(|e| e.to_string())?;
        if f.name().to_lowercase().ends_with(".fit") {
            let mut out = Vec::new();
            f.take(MAX_FIT_BYTES + 1).read_to_end(&mut out).map_err(|e| e.to_string())?;
            if out.len() as u64 > MAX_FIT_BYTES { return Err("File FIT quá lớn".into()); }
            return Ok(out);
        }
    }
    Err("Buổi tập này không có file FIT".into())
}

fn size_of(t: u8) -> usize {
    match t & 0x1f { 0 | 1 | 2 | 7 | 10 | 13 => 1, 3 | 4 | 11 => 2, 5 | 6 | 8 | 12 => 4, 9 | 14 | 15 | 16 => 8, _ => 0 }
}

fn read_u(b: &[u8], o: usize, n: usize, le: bool) -> Option<u64> {
    let s = b.get(o..o + n)?;
    Some(if le { s.iter().rev().fold(0u64, |a, &x| (a << 8) | x as u64) } else { s.iter().fold(0u64, |a, &x| (a << 8) | x as u64) })
}

/// Đọc một số nguyên không dấu theo kiểu FIT; giá trị "không có" thành None.
fn read_uint(b: &[u8], o: usize, ty: u8, le: bool) -> Option<u64> {
    let (n, invalid) = match ty & 0x1f { 0 | 2 | 13 => (1, 0xff), 4 | 11 => (2, 0xffff), 6 | 12 => (4, 0xffff_ffff), _ => return None };
    read_u(b, o, n, le).filter(|&x| x != invalid)
}

/// Một message: số hiệu, thời điểm (giây theo mốc FIT) và các trường số nguyên không dấu có giá trị.
pub struct Msg { pub num: u16, pub t: Option<u32>, fields: Vec<(u8, u64)> }
impl Msg {
    pub fn get(&self, id: u8) -> Option<u64> { self.fields.iter().find(|f| f.0 == id).map(|f| f.1) }
}

/// Đọc lần lượt mọi message thuộc các loại trong `want`.
pub fn messages(buf: &[u8], want: &[u16], mut each: impl FnMut(Msg)) -> Result<(), String> {
    struct Def { le: bool, num: u16, fields: Vec<(u8, u8, u8)>, size: usize }
    let mut defs: BTreeMap<u8, Def> = BTreeMap::new();
    let mut base = 0usize;
    while base + 12 <= buf.len() {
        let head = buf[base] as usize;
        if buf.get(base + 8..base + 12) != Some(b".FIT") { if base > 0 { break; } return Err("File FIT không hợp lệ".into()); }
        let data_len = read_u(buf, base + 4, 4, true).unwrap_or(0) as usize;
        let mut p = base + head;
        let end = (p + data_len).min(buf.len());
        let mut last_t: u32 = 0;
        while p < end {
            let h = buf[p];
            p += 1;
            if h & 0x80 == 0 && h & 0x40 != 0 {
                let le = *buf.get(p + 1).ok_or("File FIT bị hỏng")? == 0;
                let num = read_u(buf, p + 2, 2, le).ok_or("File FIT bị hỏng")? as u16;
                let n = *buf.get(p + 4).ok_or("File FIT bị hỏng")? as usize;
                p += 5;
                let mut fields = Vec::with_capacity(n);
                for _ in 0..n {
                    let f = buf.get(p..p + 3).ok_or("File FIT bị hỏng")?;
                    fields.push((f[0], f[1], f[2]));
                    p += 3;
                }
                let mut dev = 0usize;
                if h & 0x20 != 0 {
                    let k = *buf.get(p).ok_or("File FIT bị hỏng")? as usize;
                    p += 1;
                    for _ in 0..k { dev += *buf.get(p + 1).ok_or("File FIT bị hỏng")? as usize; p += 3; }
                }
                let size = fields.iter().map(|f| f.1 as usize).sum::<usize>() + dev;
                defs.insert(h & 0x0f, Def { le, num, fields, size });
                continue;
            }
            let local = if h & 0x80 != 0 { (h >> 5) & 3 } else { h & 0x0f };
            let d = defs.get(&local).ok_or("File FIT bị hỏng")?;
            if p + d.size > end { break; }
            let (mut t, keep) = (None::<u32>, want.contains(&d.num));
            let mut found = Vec::new();
            let mut o = p;
            for &(id, size, ty) in &d.fields {
                // Dấu thời gian có ở mọi loại message và là mốc cho header nén.
                if id == 253 {
                    if let Some(x) = read_uint(buf, o, ty, d.le).filter(|&x| x > 0) { last_t = x as u32; t = Some(last_t); }
                } else if keep && size as usize == size_of(ty) {
                    if let Some(x) = read_uint(buf, o, ty, d.le) { found.push((id, x)); }
                }
                o += size as usize;
            }
            if h & 0x80 != 0 {
                let off = (h & 0x1f) as u32;
                last_t = last_t.wrapping_add((off.wrapping_sub(last_t & 0x1f).wrapping_add(32)) & 0x1f);
                t = Some(last_t);
            }
            if keep { each(Msg { num: d.num, t, fields: found }); }
            p += d.size;
        }
        base = end + 2;
    }
    Ok(())
}

/// "nhịp thấp nhất,giây,giây,…"; rỗng nếu file không có nhịp tim.
pub fn hr_histogram(buf: &[u8]) -> Result<String, String> {
    let mut rec = Vec::new();
    messages(buf, &[20], |m| if let Some(t) = m.t { rec.push((t, m.get(3).unwrap_or(0) as u8)); })?;
    Ok(histogram(&rec))
}

/// Như `hr_histogram`, từ các cặp (thời điểm giây, nhịp tim) đã đọc.
pub fn histogram(rec: &[(u32, u8)]) -> String {
    let mut sec: BTreeMap<u8, u32> = BTreeMap::new();
    for w in rec.windows(2) {
        let dt = w[1].0.wrapping_sub(w[0].0);
        if dt > 0 && dt <= MAX_GAP && w[1].1 > 0 { *sec.entry(w[1].1).or_default() += dt; }
    }
    let (Some((&lo, _)), Some((&hi, _))) = (sec.first_key_value(), sec.last_key_value()) else { return String::new() };
    let mut parts = vec![lo.to_string()];
    parts.extend((lo..=hi).map(|h| sec.get(&h).copied().unwrap_or(0).to_string()));
    parts.join(",")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_fit(body: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(14 + body.len() + 2);
        out.extend_from_slice(&[14, 0x20, 0x00, 0x08]);
        out.extend_from_slice(&(body.len() as u32).to_le_bytes());
        out.extend_from_slice(b".FIT");
        out.extend_from_slice(&[0, 0]);
        out.extend_from_slice(body);
        out.extend_from_slice(&[0, 0]);
        out
    }

    #[test]
    fn histogram_handles_compressed_timestamps_big_endian_and_gaps() {
        // Định nghĩa record (20), big-endian (arch=1), 2 trường: timestamp (253, 4, uint32=6), hr (3, 1, uint8=2) + 1 dev field (2 bytes)
        let mut body = vec![
            0x60, 0, 1, 0, 20, 2,
            253, 4, 6,
            3, 1, 2,
            1, 0, 2, 0,
        ];
        // Bản ghi 1: t=100, hr=140
        body.push(0x00);
        body.extend_from_slice(&100u32.to_be_bytes());
        body.extend_from_slice(&[140, 0, 0]);
        // Bản ghi 2: t=105, hr=142 (+5s ở 142)
        body.push(0x00);
        body.extend_from_slice(&105u32.to_be_bytes());
        body.extend_from_slice(&[142, 0, 0]);
        // Bản ghi 3: header nén local 0, off=(105+10)&31=19 -> t=115 (+10s ở 141)
        body.push(0x80 | 19);
        body.extend_from_slice(&[0, 0, 0, 0, 141, 0, 0]);
        // Bản ghi 4: nhảy 60s (tạm dừng > MAX_GAP), không tính vào histogram
        body.push(0x00);
        body.extend_from_slice(&175u32.to_be_bytes());
        body.extend_from_slice(&[150, 0, 0]);
        let fit = make_fit(&body);
        assert_eq!(unzip_fit(&fit).unwrap(), fit);
        assert_eq!(hr_histogram(&fit).unwrap(), "141,10,5");
    }

    #[test]
    fn invalid_fit_returns_err() {
        assert!(unzip_fit(b"not a zip").is_err());
        assert!(hr_histogram(b"short").unwrap().is_empty());
        assert!(hr_histogram(b"0123456789abcdef").is_err());
    }
}
