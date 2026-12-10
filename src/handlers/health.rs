use axum::{extract::State, response::Response};
use serde_json::json;

use crate::{handlers::api_ok, AppState};

/// Nginx 版本在进程生命周期内不会变化，首次探测后缓存，避免每次状态查询都拉起子进程
static NGINX_VERSION: std::sync::OnceLock<String> = std::sync::OnceLock::new();

/// GET /api/health —— 存活探针（免鉴权，仅返回基础状态，不泄露敏感信息）
pub async fn health() -> Response {
    api_ok(json!({ "status": "alive" }))
}

/// GET /api/status —— Nginx 运行状态（PID、内存、版本、配置文件数）
pub async fn status(State(state): State<AppState>) -> Response {
    let cfg = &state.cfg;

    let version = match NGINX_VERSION.get() {
        Some(v) => v.clone(),
        None => {
            let v = match crate::handlers::nginx_ops::run_nginx(&["-v"]).await {
                Ok((_, out)) => out
                    .lines()
                    .find_map(|l| l.trim().split("nginx/").nth(1).map(|v| format!("nginx/{v}")))
                    .unwrap_or_else(|| "unknown".into()),
                Err(_) => "unknown".into(),
            };
            let _ = NGINX_VERSION.set(v.clone());
            v
        }
    };

    let (running, pid, mem_kb) = nginx_pid_info(&cfg.nginx_pid_file);

    let (mut enabled_count, mut disabled_count) = (0u32, 0u32);
    if let Ok(mut rd) = tokio::fs::read_dir(&cfg.conf_dir).await {
        while let Ok(Some(entry)) = rd.next_entry().await {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.ends_with(".conf") {
                enabled_count += 1;
            } else if name.ends_with(".conf.disabled") {
                disabled_count += 1;
            }
        }
    }

    api_ok(json!({
        "nginx_running": running,
        "nginx_pid": pid,
        "nginx_version": version,
        "memory_rss_kb": mem_kb,
        "conf_enabled": enabled_count,
        "conf_disabled": disabled_count,
        "conf_dir": cfg.conf_dir.display().to_string(),
        "backup_dir": cfg.backup_dir.display().to_string(),
    }))
}

/// 读取 pid 文件 + /proc 探测 Nginx 运行状态与内存（非 Linux 环境优雅降级）
fn nginx_pid_info(pid_file: &std::path::Path) -> (bool, Option<u32>, Option<u64>) {
    let pid = match std::fs::read_to_string(pid_file)
        .ok()
        .and_then(|s| s.trim().parse::<u32>().ok())
    {
        Some(p) => p,
        None => return (false, None, None),
    };

    let proc_dir = std::path::PathBuf::from(format!("/proc/{pid}"));
    if !proc_dir.exists() {
        return (false, Some(pid), None);
    }

    let mem_kb = std::fs::read_to_string(proc_dir.join("status")).ok().and_then(|s| {
        s.lines()
            .find(|l| l.starts_with("VmRSS:"))
            .and_then(|l| l.split_whitespace().nth(1).and_then(|v| v.parse::<u64>().ok()))
    });

    (true, Some(pid), mem_kb)
}
