use std::time::Duration;

use axum::response::Response;
use serde_json::json;

use crate::handlers::api_ok;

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

/// nginx -t 校验 + 通过后 reload；校验失败绝不 reload（防写崩核心）
pub async fn test_and_reload() -> (bool, String) {
    let (ok, out) = match run_nginx(&["-t"]).await {
        Ok(r) => r,
        Err(e) => return (false, e),
    };
    if !ok {
        return (false, format!("nginx -t 校验失败，已中止重载：\n{out}"));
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

/// POST /api/nginx/reload —— 校验并平滑重载
pub async fn reload() -> Response {
    let (ok, out) = test_and_reload().await;
    api_ok(json!({ "success": ok, "command": "nginx -t && nginx -s reload", "output": out }))
}
