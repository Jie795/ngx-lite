mod auth;
mod config;
mod handlers;
mod utils;

use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use axum::{
    extract::{Path, Request},
    http::{header, HeaderName, HeaderValue, StatusCode},
    middleware,
    response::{IntoResponse, Response},
    routing::{get, patch, post},
    Router,
};
use rust_embed::RustEmbed;

use auth::{FailRecord, Session};
use config::Config;
use handlers::api_err;

/// 全局共享状态：配置 + 内存会话表 + 登录失败记录表（零数据库）
#[derive(Clone)]
pub struct AppState {
    pub cfg: Arc<Config>,
    pub sessions: Arc<Mutex<HashMap<String, Session>>>,
    pub fails: Arc<Mutex<HashMap<IpAddr, FailRecord>>>,
}

impl AppState {
    pub fn verify_session(&self, token: &str) -> bool {
        let now = Instant::now();
        let mut map = self.sessions.lock().unwrap();
        map.retain(|_, s| s.expires > now); // 惰性清理过期会话
        map.contains_key(token)
    }

    pub fn insert_session(&self, token: String, ttl: Duration) {
        let now = Instant::now();
        let mut map = self.sessions.lock().unwrap();
        map.retain(|_, s| s.expires > now);
        map.insert(token, Session { created: now, expires: now + ttl });
    }

    pub fn remove_session(&self, token: &str) -> bool {
        self.sessions.lock().unwrap().remove(token).is_some()
    }
}

// ---------------- 内嵌静态资源 ----------------

#[derive(RustEmbed)]
#[folder = "web/"]
struct Assets;

async fn index_handler() -> Response {
    serve_asset("index.html")
}

async fn static_handler(Path(path): Path<String>) -> Response {
    serve_asset(&path)
}

fn serve_asset(key: &str) -> Response {
    match Assets::get(key) {
        Some(file) => {
            let mime = mime_guess::from_path(key).first_or_octet_stream().to_string();
            ([(header::CONTENT_TYPE, mime)], file.data.to_vec()).into_response()
        }
        None => api_err(404, "资源不存在"),
    }
}

// ---------------- 安全响应头 ----------------

/// 统一附加安全响应头：禁止 MIME 嗅探、禁止被 iframe 嵌套、限制外链；
/// API 响应额外禁止缓存，避免配置内容/日志被浏览器或代理缓存。
async fn security_headers(req: Request, next: middleware::Next) -> Response {
    let is_api = req.uri().path().starts_with("/api/");
    let mut res = next.run(req).await;
    let headers = res.headers_mut();
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    headers.insert(
        HeaderName::from_static("content-security-policy"),
        HeaderValue::from_static(
            "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; \
             script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        ),
    );
    if is_api {
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    res
}

// ---------------- 优雅退出 ----------------

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        use tokio::signal::unix::{signal, SignalKind};
        match signal(SignalKind::terminate()) {
            Ok(mut s) => {
                s.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };

    #[cfg(not(unix))]
    let terminate = async {
        std::future::pending::<()>().await;
    };

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    println!("[ngx-lite] 收到退出信号，正在关闭管理服务...");
}

#[tokio::main]
async fn main() {
    let cfg = match Config::from_env() {
        Ok(c) => Arc::new(c),
        Err(e) => {
            eprintln!("[ngx-lite] 启动失败：{e}");
            std::process::exit(1);
        }
    };

    for dir in [&cfg.conf_dir, &cfg.backup_dir] {
        if let Err(e) = std::fs::create_dir_all(dir) {
            eprintln!("[ngx-lite] 警告：无法创建目录 {}：{e}", dir.display());
        }
    }

    println!(
        "[ngx-lite] 管理服务启动：http://{}（配置目录：{}）",
        cfg.addr(),
        cfg.conf_dir.display()
    );

    let state = AppState {
        cfg: cfg.clone(),
        sessions: Arc::new(Mutex::new(HashMap::new())),
        fails: Arc::new(Mutex::new(HashMap::new())),
    };

    // 受鉴权保护的业务路由
    let protected = Router::new()
        .route("/api/logout", post(auth::logout))
        .route("/api/status", get(handlers::health::status))
        .route("/api/confs", get(handlers::conf::list).post(handlers::conf::create))
        .route(
            "/api/confs/:name",
            get(handlers::conf::read)
                .put(handlers::conf::save)
                .delete(handlers::conf::delete),
        )
        .route("/api/confs/:name/toggle", patch(handlers::conf::toggle))
        .route("/api/confs/:name/backups", get(handlers::history::list))
        .route("/api/confs/:name/backups/:backup_name", get(handlers::history::read_backup))
        .route("/api/confs/:name/restore", post(handlers::history::restore))
        .route("/api/nginx/test", post(handlers::nginx_ops::test))
        .route("/api/nginx/reload", post(handlers::nginx_ops::reload))
        .route("/api/logs", get(handlers::logs::tail_logs))
        .route_layer(middleware::from_fn_with_state(state.clone(), auth::auth_middleware));

    let app = Router::new()
        .route("/", get(index_handler))
        .route("/static/*path", get(static_handler))
        .route("/api/health", get(handlers::health::health))
        .route("/api/login", post(auth::login))
        .merge(protected)
        .with_state(state)
        .layer(middleware::from_fn(security_headers));

    let listener = match tokio::net::TcpListener::bind(cfg.addr()).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("[ngx-lite] 端口 {} 绑定失败：{e}", cfg.port);
            std::process::exit(1);
        }
    };

    axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
        .with_graceful_shutdown(shutdown_signal())
        .await
        .unwrap();
}

// 引用 StatusCode 以免未使用告警（api_err 内部使用）
#[allow(dead_code)]
fn _status_marker() -> StatusCode {
    StatusCode::OK
}
