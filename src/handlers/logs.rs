use std::{collections::HashMap, io::{Read, Seek, SeekFrom}, path::PathBuf};

use axum::{
    extract::{Query, State},
    response::Response,
};
use serde_json::json;

use crate::handlers::{api_err, api_ok};
use crate::AppState;

/// 单次日志最大读取字节数（严格限制内存消耗，绝不全量读取）
const MAX_BYTES: usize = 64 * 1024;

/// GET /api/logs?type=error|access&lines=100 —— 读取日志末尾 N 行
pub async fn tail_logs(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let cfg = &state.cfg;
    let log_type = params.get("type").map(|s| s.as_str()).unwrap_or("error");
    let path: PathBuf = match log_type {
        "error" => cfg.error_log.clone(),
        "access" => cfg.access_log.clone(),
        other => return api_err(400, format!("未知的日志类型：{other}（可选 error / access）")),
    };

    let lines = params
        .get("lines")
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(100)
        .clamp(1, cfg.max_log_lines);

    if !path.is_file() {
        return api_ok(json!({
            "type": log_type,
            "file": path.display().to_string(),
            "exists": false,
            "count": 0,
            "lines": [],
        }));
    }

    let p = path.clone();
    let result = tokio::task::spawn_blocking(move || tail_file(&p, lines, MAX_BYTES)).await;
    let content = match result {
        Ok(Ok(c)) => c,
        Ok(Err(e)) => return api_err(500, format!("读取日志失败：{e}")),
        Err(e) => return api_err(500, format!("读取日志任务失败：{e}")),
    };

    let out_lines: Vec<&str> = content.lines().collect();
    api_ok(json!({
        "type": log_type,
        "file": path.display().to_string(),
        "exists": true,
        "count": out_lines.len(),
        "lines": out_lines,
    }))
}

/// 从文件末尾反向分块读取，最多 max_lines 行 / max_bytes 字节，绝不载入全量文件
fn tail_file(path: &std::path::Path, max_lines: usize, max_bytes: usize) -> std::io::Result<String> {
    let mut f = std::fs::File::open(path)?;
    let len = f.metadata()?.len();
    if len == 0 {
        return Ok(String::new());
    }

    const CHUNK: u64 = 8192;
    let mut data: Vec<u8> = Vec::new();
    let mut pos = len;

    while pos > 0 && data.len() < max_bytes && data.iter().filter(|&&b| b == b'\n').count() <= max_lines {
        let chunk = CHUNK.min(pos);
        pos -= chunk;
        f.seek(SeekFrom::Start(pos))?;
        let mut buf = vec![0u8; chunk as usize];
        f.read_exact(&mut buf)?;

        let mut merged = Vec::with_capacity(buf.len() + data.len());
        merged.extend_from_slice(&buf);
        merged.extend_from_slice(&data);
        data = merged;
    }

    if data.len() > max_bytes {
        data = data.split_off(data.len() - max_bytes);
    }

    let mut text = String::from_utf8_lossy(&data).into_owned();
    if pos > 0 {
        // 第一行可能被截断，丢弃到第一个换行为止
        match text.find('\n') {
            Some(i) => {
                text.drain(..=i);
            }
            None => text.clear(),
        }
    }

    let all: Vec<&str> = text.lines().collect();
    let start = all.len().saturating_sub(max_lines);
    Ok(all[start..].join("\n"))
}
