pub mod conf;
pub mod health;
pub mod history;
pub mod logs;
pub mod nginx_ops;

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;

/// 统一成功响应：{ code: 200, msg: "ok", data }
pub fn api_ok(data: serde_json::Value) -> Response {
    (StatusCode::OK, Json(json!({ "code": 200, "msg": "ok", "data": data }))).into_response()
}

/// 统一错误响应：HTTP 状态与业务 code 保持一致
pub fn api_err(code: u16, msg: impl Into<String>) -> Response {
    let status = StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_REQUEST);
    (
        status,
        Json(json!({ "code": code, "msg": msg.into(), "data": serde_json::Value::Null })),
    )
        .into_response()
}
