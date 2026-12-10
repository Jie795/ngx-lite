use std::time::Duration;

use axum::{extract::State, response::Response};
use serde_json::json;

use crate::{handlers::api_ok, AppState};

/// 子进程执行超时上限（防挂死）
const CMD_TIMEOUT: Duration = Duration::from_secs(10);

/// 执行 nginx 子命令，合并 stdout/stderr 文本输出
pub async fn run_nginx(args: &[&str]) -> Result<(bool, String), String> {
    let output = tokio::time::timeout(CMD_TIMEOUT, tokio::process::Command::new("nginx").args(args).output())
        .await
        .map_err(|_| format!("命令执行超时（>{}s）", CMD_TIMEOUT.as_secs()))?
        .map_err(|e| format!("无法执行 nginx 子进程：{e}（当前环境未安装 Nginx？）"))?;

    let mut text = String::new();
    if !output.stdout.is_empty() {
        text.push_str(&String::from_utf8_lossy(&output.stdout));
    }
    if !output.stderr.is_empty() {
        if !text.is_empty() {
            text.push('\n');
        }
        text.push_str(&String::from_utf8_lossy(&output.stderr));
    }
    Ok((output.status.success(), text.trim().to_string()))
}

/// 判断 Nginx 主进程是否在运行（以 pid 文件 + /proc 为准）
pub fn is_running(pid_file: &std::path::Path) -> bool {
    let pid = match std::fs::read_to_string(pid_file)
        .ok()
        .and_then(|s| s.trim().parse::<u32>().ok())
    {
        Some(p) => p,
        None => return false,
    };
    if !std::path::Path::new("/proc").exists() {
        // 非 Linux 环境无法探测进程，退化为按 reload 处理，避免重复启动
        return true;
    }
    std::path::Path::new(&format!("/proc/{pid}")).exists()
}

/// nginx -t 校验 + 通过后 reload；若 Nginx 尚未运行则直接启动。
/// 校验失败绝不 reload / 启动（防写崩核心）。
pub async fn test_and_reload(pid_file: &std::path::Path) -> (bool, String) {
    let (ok, out) = match run_nginx(&["-t"]).await {
        Ok(r) => r,
        Err(e) => return (false, e),
    };
    if !ok {
        return (false, format!("nginx -t 校验失败，已中止重载：\n{out}"));
    }

    if !is_running(pid_file) {
        let (ok2, out2) = match run_nginx(&[]).await {
            Ok(r) => r,
            Err(e) => return (false, format!("nginx -t 通过，但启动失败：{e}")),
        };
        return (ok2, format!("nginx -t 通过\nnginx 已启动\n{out2}"));
    }

    let (ok2, out2) = match run_nginx(&["-s", "reload"]).await {
        Ok(r) => r,
        Err(e) => return (false, format!("nginx -t 通过，但 reload 失败：{e}")),
    };
    (ok2, format!("nginx -t 通过\n{out2}"))
}

/// POST /api/nginx/test —— 手动语法校验
pub async fn test() -> Response {
    let (ok, out) = match run_nginx(&["-t"]).await {
        Ok(r) => r,
        Err(e) => (false, e),
    };
    api_ok(json!({ "success": ok, "command": "nginx -t", "output": out }))
}

/// POST /api/nginx/reload —— 校验并平滑重载（未运行时自动启动）
pub async fn reload(State(state): State<AppState>) -> Response {
    let (ok, out) = test_and_reload(&state.cfg.nginx_pid_file).await;
    api_ok(json!({ "success": ok, "command": "nginx -t && nginx -s reload", "output": out }))
}
