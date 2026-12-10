use axum::{
    extract::{rejection::JsonRejection, Path, State},
    response::Response,
    Json,
};
use serde::Deserialize;
use serde_json::json;

use crate::handlers::{api_err, api_ok, nginx_ops};
use crate::utils::{backup, path_guard};
use crate::AppState;

/// 配置文件在线编辑上限 1MB
const MAX_CONF_BYTES: usize = 1024 * 1024;

#[derive(Deserialize)]
pub struct CreateBody {
    pub name: String,
    #[serde(default)]
    pub content: String,
}

#[derive(Deserialize)]
pub struct SaveBody {
    pub content: String,
    #[serde(default)]
    pub auto_apply: bool,
}

fn fmt_modified(meta: &std::fs::Metadata) -> String {
    meta.modified()
        .ok()
        .map(|t| chrono::DateTime::<chrono::Local>::from(t).format("%Y-%m-%d %H:%M:%S").to_string())
        .unwrap_or_default()
}

/// GET /api/confs —— 配置文件列表
pub async fn list(State(state): State<AppState>) -> Response {
    let dir = &state.cfg.conf_dir;
    let mut items = Vec::new();

    let mut rd = match tokio::fs::read_dir(dir).await {
        Ok(rd) => rd,
        Err(e) => return api_err(500, format!("读取配置目录失败：{e}")),
    };

    while let Ok(Some(entry)) = rd.next_entry().await {
        let name = entry.file_name().to_string_lossy().to_string();
        if !(name.ends_with(".conf") || name.ends_with(".conf.disabled")) {
            continue;
        }
        let Ok(meta) = entry.metadata().await else { continue };
        if !meta.is_file() {
            continue;
        }
        items.push(json!({
            "name": name,
            "enabled": name.ends_with(".conf"),
            "size": meta.len(),
            "modified": fmt_modified(&meta),
        }));
    }

    items.sort_by(|a, b| {
        a["name"].as_str().unwrap_or_default().cmp(&b["name"].as_str().unwrap_or_default())
    });

    api_ok(json!({ "files": items, "conf_dir": dir.display().to_string() }))
}

/// GET /api/confs/{name} —— 读取配置内容
pub async fn read(State(state): State<AppState>, Path(name): Path<String>) -> Response {
    let path = match path_guard::resolve_conf_path(&state.cfg.conf_dir, &name) {
        Ok(p) => p,
        Err(e) => return api_err(400, e),
    };
    if !path.is_file() {
        return api_err(404, "配置文件不存在");
    }
    let meta = match tokio::fs::metadata(&path).await {
        Ok(m) => m,
        Err(e) => return api_err(500, format!("读取元信息失败：{e}")),
    };
    if meta.len() as usize > MAX_CONF_BYTES {
        return api_err(400, "文件超过 1MB，拒绝在线编辑");
    }
    let content = match tokio::fs::read_to_string(&path).await {
        Ok(c) => c,
        Err(e) => return api_err(500, format!("读取失败：{e}")),
    };
    api_ok(json!({
        "name": name,
        "enabled": name.ends_with(".conf"),
        "size": meta.len(),
        "content": content,
    }))
}

/// POST /api/confs —— 新建配置文件
pub async fn create(
    State(state): State<AppState>,
    body: Result<Json<CreateBody>, JsonRejection>,
) -> Response {
    let Json(body) = match body {
        Ok(b) => b,
        Err(e) => return api_err(400, format!("请求体格式错误：{}", e.body_text())),
    };

    let path = match path_guard::resolve_conf_path(&state.cfg.conf_dir, &body.name) {
        Ok(p) => p,
        Err(e) => return api_err(400, e),
    };
    if path.exists() {
        return api_err(409, "同名配置文件已存在");
    }
    if body.content.len() > MAX_CONF_BYTES {
        return api_err(400, "内容超过 1MB 限制");
    }
    if let Err(e) = tokio::fs::write(&path, body.content.as_bytes()).await {
        return api_err(500, format!("写入失败：{e}"));
    }
    api_ok(json!({ "name": body.name, "created": true }))
}

/// PUT /api/confs/{name} —— 保存配置（自动备份），可选立即校验并重载
///
/// 安全保存工作流：备份旧内容 -> 写入新内容 -> nginx -t（失败绝不 reload）
pub async fn save(
    State(state): State<AppState>,
    Path(name): Path<String>,
    body: Result<Json<SaveBody>, JsonRejection>,
) -> Response {
    let cfg = state.cfg.clone();
    let Json(body) = match body {
        Ok(b) => b,
        Err(e) => return api_err(400, format!("请求体格式错误：{}", e.body_text())),
    };

    let path = match path_guard::resolve_conf_path(&cfg.conf_dir, &name) {
        Ok(p) => p,
        Err(e) => return api_err(400, e),
    };
    if !path.is_file() {
        return api_err(404, "配置文件不存在");
    }
    if body.content.len() > MAX_CONF_BYTES {
        return api_err(400, "内容超过 1MB 限制");
    }

    // 1. 保存前自动快照（旧文件存在时）
    let backup_name = match backup::snapshot(&path, &cfg.backup_dir) {
        Ok(n) => n,
        Err(e) => return api_err(500, format!("创建备份失败：{e}")),
    };
    if backup_name.is_some() {
        backup::prune_backups(&cfg.backup_dir, &name, cfg.max_backups);
    }

    // 2. 写入新内容
    if let Err(e) = tokio::fs::write(&path, body.content.as_bytes()).await {
        return api_err(500, format!("写入失败：{e}"));
    }

    // 3. 可选：校验 + 重载（校验失败绝不 reload）
    let (applied, success, output) = if body.auto_apply {
        let (ok, out) = nginx_ops::test_and_reload(&cfg.nginx_pid_file).await;
        (ok, ok, out)
    } else {
        (false, true, String::new())
    };

    api_ok(json!({
        "name": name,
        "saved": true,
        "backup": backup_name,
        "applied": applied,
        "success": success,
        "output": output,
    }))
}

/// PATCH /api/confs/{name}/toggle —— 启用/禁用（.conf <-> .conf.disabled 重命名）
pub async fn toggle(State(state): State<AppState>, Path(name): Path<String>) -> Response {
    let cfg = state.cfg.clone();
    let path = match path_guard::resolve_conf_path(&cfg.conf_dir, &name) {
        Ok(p) => p,
        Err(e) => return api_err(400, e),
    };
    if !path.is_file() {
        return api_err(404, "配置文件不存在");
    }

    let (new_name, becoming_enabled) = if let Some(base) = name.strip_suffix(".conf.disabled") {
        (format!("{base}.conf"), true)
    } else if let Some(base) = name.strip_suffix(".conf") {
        (format!("{base}.conf.disabled"), false)
    } else {
        return api_err(400, "文件名必须以 .conf 或 .conf.disabled 结尾");
    };

    let new_path = match path_guard::resolve_conf_path(&cfg.conf_dir, &new_name) {
        Ok(p) => p,
        Err(e) => return api_err(400, e),
    };
    if new_path.exists() {
        return api_err(409, "目标文件名已存在，无法切换");
    }

    // 记录操作前的配置校验结果：若操作前就校验失败，说明错误来自其他配置文件，
    // 此时不应回滚本次操作，否则会造成“坏配置永远删不掉/停不掉”的死锁。
    let baseline_ok = matches!(nginx_ops::run_nginx(&["-t"]).await, Ok((true, _)));

    if let Err(e) = tokio::fs::rename(&path, &new_path).await {
        return api_err(500, format!("重命名失败：{e}"));
    }

    let (success, output) = nginx_ops::test_and_reload(&cfg.nginx_pid_file).await;
    if !success {
        if baseline_ok {
            // 本次切换引入了新错误：回滚重命名
            let _ = tokio::fs::rename(&new_path, &path).await;
            return api_ok(json!({
                "name": name,
                "enabled": !becoming_enabled,
                "success": false,
                "reverted": true,
                "output": output,
            }));
        }
        // 操作前配置本身已失效：保留本次切换结果，仅提示错误
        return api_ok(json!({
            "name": new_name,
            "enabled": becoming_enabled,
            "success": false,
            "reverted": false,
            "output": output,
        }));
    }

    api_ok(json!({
        "name": new_name,
        "enabled": becoming_enabled,
        "success": true,
        "output": output,
    }))
}

/// DELETE /api/confs/{name} —— 删除配置（删除前自动留存最终备份，删除导致校验失败时自动恢复）
pub async fn delete(State(state): State<AppState>, Path(name): Path<String>) -> Response {
    let cfg = state.cfg.clone();
    let path = match path_guard::resolve_conf_path(&cfg.conf_dir, &name) {
        Ok(p) => p,
        Err(e) => return api_err(400, e),
    };
    if !path.is_file() {
        return api_err(404, "配置文件不存在");
    }

    let was_enabled = name.ends_with(".conf");
    // 记录删除前的配置校验结果：若删除前就已校验失败，错误来自其他配置文件，
    // 此时删除操作本身无错，不应恢复文件（否则坏配置会永远删不掉）。
    let baseline_ok = if was_enabled {
        matches!(nginx_ops::run_nginx(&["-t"]).await, Ok((true, _)))
    } else {
        true
    };

    let backup_name = match backup::snapshot(&path, &cfg.backup_dir) {
        Ok(n) => n,
        Err(e) => return api_err(500, format!("创建备份失败：{e}")),
    };
    if backup_name.is_some() {
        backup::prune_backups(&cfg.backup_dir, &name, cfg.max_backups);
    }

    if let Err(e) = tokio::fs::remove_file(&path).await {
        return api_err(500, format!("删除失败：{e}"));
    }

    if was_enabled {
        let (ok, output) = nginx_ops::test_and_reload(&cfg.nginx_pid_file).await;
        if !ok {
            if baseline_ok {
                // 删除导致校验失败（例如其他配置引用了该文件）：从最终备份恢复
                if let Some(b) = &backup_name {
                    let _ = tokio::fs::copy(cfg.backup_dir.join(b), &path).await;
                }
                return api_ok(json!({
                    "deleted": false,
                    "success": false,
                    "restored": true,
                    "backup": backup_name,
                    "output": output,
                }));
            }
            // 删除前配置本身已失效：保持删除结果，仅提示其他配置仍有错误
            return api_ok(json!({
                "deleted": true,
                "success": false,
                "restored": false,
                "backup": backup_name,
                "output": output,
            }));
        }
        return api_ok(json!({ "deleted": true, "success": true, "backup": backup_name, "output": output }));
    }

    api_ok(json!({
        "deleted": true,
        "success": true,
        "backup": backup_name,
        "output": "文件已删除（禁用状态，无需重载）",
    }))
}
