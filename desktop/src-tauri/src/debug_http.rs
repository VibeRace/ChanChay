//! Chỉ có ở bản debug: phục vụ cùng giao diện và API qua http://127.0.0.1:<RUNLAB_DEBUG_PORT> để kiểm thử
//! bằng trình duyệt. Bản phát hành không biên dịch phần này.
use crate::{desk_api, Desk};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;

pub fn serve(st: Desk, port: u16) {
    let Ok(listener) = TcpListener::bind(("127.0.0.1", port)) else { eprintln!("debug http: cổng {port} đang bận"); return };
    eprintln!("debug http: http://127.0.0.1:{port}/");
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let st = st.clone();
            std::thread::spawn(move || {
                let mut r = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                if r.read_line(&mut line).is_err() { return; }
                let mut parts = line.split_whitespace();
                let (method, target) = (parts.next().unwrap_or("GET").to_string(), parts.next().unwrap_or("/").to_string());
                let mut len = 0usize;
                loop {
                    let mut h = String::new();
                    if r.read_line(&mut h).is_err() || h.trim().is_empty() { break; }
                    if let Some(v) = h.to_ascii_lowercase().strip_prefix("content-length:") { len = v.trim().parse().unwrap_or(0); }
                }
                let mut body = vec![0; len];
                if len > 0 && r.read_exact(&mut body).is_err() { return; }
                let req = tauri::http::Request::builder().method(method.as_str()).uri(format!("http://127.0.0.1{target}")).body(body).unwrap();
                let res = tauri::async_runtime::block_on(desk_api::handle(&st, req));
                let mut out = format!("HTTP/1.1 {}\r\nContent-Length: {}\r\nConnection: close\r\n", res.status().as_u16(), res.body().len());
                for (k, v) in res.headers() { out += &format!("{}: {}\r\n", k, v.to_str().unwrap_or("")); }
                out += "\r\n";
                let mut s = stream;
                let _ = s.write_all(out.as_bytes());
                let _ = s.write_all(res.body());
            });
        }
    });
}
