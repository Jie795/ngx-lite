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

/// GET /api/confs/{name}/backups —— 指定配置文件的历史备份列表（按时间倒序）
pub async fn list(State(state): State<AppState>, Path(name): Path<String>) -> Response {
    if let Err(e) = path_guard::validate_conf_name(&name) {
        return api_err(400, e);
    }
    match backup::list_backups(&state.cfg.backup_dir, &name) {
        Ok(backups) => api_ok(json!({ "name": name, "backups": backups })),
        Err(e) => api_err(500, format!("读取备份列表失败：{e}")),
    }
}

/// GET /api/confs/{name}/backups/{backup_name} —— 查看快照内容
pub async fn read_backup(
    State(state): State<AppState>,
    Path((name, backup_name)): Path<(String, String)>,
) -> Response {
    let path = match path_guard::resolve_backup_path(&state.cfg.backup_dir, &name, &backup_name) {
        Ok(p) => p,
        Err(e) => return api_err(400, e),
    };
    if !path.is_file() {
        return api_err(404, "备份文件不存在");
    }
    match tokio::fs::read_to_string(&path).await {
        Ok(content) => api_ok(json!({ "name": name, "backup_name": backup_name, "content": content })),
        Err(e) => api_err(500, format!("读取备份失败：{e}")),
    }
}

#[derive(Deserialize)]
pub struct RestoreBody {
    pub backup_name: String,
}

/// POST /api/confs/{name}/restore —— 回滚到指定历史版本
pub async fn restore(
    State(state): State<AppState>,
    Path(name): Path<String>,
    body: Result<Json<RestoreBody>, JsonRejection>,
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
    let backup_path = match path_guard::resolve_backup_path(&cfg.backup_dir, &name, &body.backup_name) {
        Ok(p) => p,
        Err(e) => return api_err(400, e),
    };
    if !backup_path.is_file() {
        return api_err(404, "备份文件不存在");
    }

    let enabled = name.ends_with(".conf");
    // 记录回滚前的校验结果：若回滚前配置已失效，错误来自其他配置文件，
    // 不应因校验失败而撤销本次回滚。
    let baseline_ok = if enabled {
        matches!(nginx_ops::run_nginx(&["-t"]).await, Ok((true, _)))
    } else {
        true
    };

    // 回滚前对当前内容再做一次快照，回滚后校验失败时可还原
    let safety = backup::snapshot(&path, &cfg.backup_dir).ok().flatten();

    if let Err(e) = tokio::fs::copy(&backup_path, &path).await {
        return api_err(500, format!("回滚失败：{e}"));
    }

    let (success, output) = if enabled {
        nginx_ops::test_and_reload(&cfg.nginx_pid_file).await
    } else {
        (true, "文件已恢复（禁用状态，无需重载）".to_string())
    };

    if !success {
        if baseline_ok {
            if let Some(s) = &safety {
                let _ = tokio::fs::copy(cfg.backup_dir.join(s), &path).await;
            }
            return api_ok(json!({
                "name": name,
                "restored": false,
                "success": false,
                "output": output,
            }));
        }
        // 回滚前配置本身已失效：保留回滚结果，仅提示错误
        return api_ok(json!({
            "name": name,
            "restored": true,
            "success": false,
            "output": output,
        }));
    }

    api_ok(json!({
        "name": name,
        "restored": true,
        "success": true,
        "output": output,
    }))
}
