use std::{net::SocketAddr, time::Duration};

use axum::{
    extract::{rejection::JsonRejection, ConnectInfo, Request, State},
    http::{header, HeaderMap},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use rand::{rngs::OsRng, RngCore};
use serde::Deserialize;
use serde_json::json;

use crate::handlers::{api_err, api_ok};
use crate::AppState;

pub const TOKEN_COOKIE: &str = "ngx_lite_token";
const MAX_FAILS: u32 = 5;
const LOCK_SECS: u64 = 600; // 单 IP 连续失败 5 次锁定 10 分钟
const FAIL_RECORD_TTL: Duration = Duration::from_secs(LOCK_SECS);

#[derive(Debug, Clone)]
pub struct Session {
    #[allow(dead_code)]
    pub created: std::time::Instant,
    pub expires: std::time::Instant,
}

#[derive(Debug, Clone)]
pub struct FailRecord {
    pub count: u32,
    pub locked_until: Option<std::time::Instant>,
    pub last_fail: std::time::Instant,
}

#[derive(Deserialize)]
pub struct LoginBody {
    pub password: String,
}

/// 常量时间比对，防止时序攻击
fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// 从 Cookie 或 Authorization: Bearer 中提取会话 Token
fn extract_token(headers: &HeaderMap) -> Option<String> {
    if let Some(cookie) = headers.get(header::COOKIE).and_then(|v| v.to_str().ok()) {
        for pair in cookie.split(';') {
            let pair = pair.trim();
            if let Some(value) = pair.strip_prefix(TOKEN_COOKIE).and_then(|v| v.strip_prefix('=')) {
                if !value.is_empty() {
                    return Some(value.to_string());
                }
            }
        }
    }
    if let Some(auth) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) {
        if let Some(value) = auth.strip_prefix("Bearer ") {
            let value = value.trim();
            if !value.is_empty() {
                return Some(value.to_string());
            }
        }
    }
    None
}

pub async fn login(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    body: Result<Json<LoginBody>, JsonRejection>,
) -> Response {
    let Json(body) = match body {
        Ok(b) => b,
        Err(e) => return api_err(400, format!("请求体格式错误：{}", e.body_text())),
    };

    let ip = addr.ip();
    let now = std::time::Instant::now();

    // 防暴力破解：先清理过期条目，再检查是否处于锁定状态
    {
        let mut fails = state.fails.lock().unwrap();
        fails.retain(|_, r| {
            r.locked_until
                .map(|until| until > now)
                .unwrap_or_else(|| now.duration_since(r.last_fail) < FAIL_RECORD_TTL)
        });
        if let Some(r) = fails.get(&ip) {
            if let Some(until) = r.locked_until {
                if until > now {
                    return api_err(429, "失败次数过多，已临时锁定，请 10 分钟后再试");
                }
            }
        }
    }

    if !constant_time_eq(body.password.as_bytes(), state.cfg.password.as_bytes()) {
        let mut fails = state.fails.lock().unwrap();
        let rec = fails
            .entry(ip)
            .or_insert(FailRecord { count: 0, locked_until: None, last_fail: now });
        rec.count += 1;
        rec.last_fail = now;
        if rec.count >= MAX_FAILS {
            rec.locked_until = Some(now + Duration::from_secs(LOCK_SECS));
            rec.count = 0;
            return api_err(429, "失败次数过多，已临时锁定，请 10 分钟后再试");
        }
        return api_err(401, "密码错误");
    }

    state.fails.lock().unwrap().remove(&ip);

    // 生成 32 字节高熵随机 Token（64 位 Hex）
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    let token: String = bytes.iter().map(|b| format!("{b:02x}")).collect();

    let ttl = state.cfg.session_ttl;
    state.insert_session(token.clone(), ttl);

    let cookie = format!(
        "{TOKEN_COOKIE}={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age={}",
        ttl.as_secs()
    );
    let mut resp = api_ok(json!({
        "token": token,
        "ttl_hours": ttl.as_secs() / 3600
    }))
    .into_response();
    if let Ok(v) = header::HeaderValue::from_str(&cookie) {
        resp.headers_mut().append(header::SET_COOKIE, v);
    }
    resp
}

pub async fn logout(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if let Some(token) = extract_token(&headers) {
        state.remove_session(&token);
    }
    let cookie = format!("{TOKEN_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0");
    let mut resp = api_ok(json!({ "logged_out": true })).into_response();
    if let Ok(v) = header::HeaderValue::from_str(&cookie) {
        resp.headers_mut().append(header::SET_COOKIE, v);
    }
    resp
}

/// 鉴权中间件：除放行路径外，所有 /api/* 必须携带有效会话
pub async fn auth_middleware(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let valid = extract_token(req.headers())
        .map(|t| state.verify_session(&t))
        .unwrap_or(false);
    if valid {
        next.run(req).await
    } else {
        api_err(401, "未登录或会话已过期")
    }
}
