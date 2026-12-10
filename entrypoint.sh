#!/bin/sh
set -e

CONF_DIR=/etc/nginx/conf.d
BACKUP_DIR=/var/lib/ngx-lite/backups

mkdir -p "$CONF_DIR" "$BACKUP_DIR" /var/log/nginx

# conf.d 为空时生成一个禁用状态的示例配置，方便首次使用（不影响 nginx -t）
if [ -z "$(ls -A "$CONF_DIR" 2>/dev/null)" ]; then
    cat > "$CONF_DIR/000-sample.conf.disabled" <<'EOF'
# ngx-lite 示例站点配置（当前为禁用状态，不会生效）
# 将本文件重命名为 000-sample.conf 即可启用，或直接删除
server {
    listen 80 default_server;
    server_name _;
    return 404;
}
EOF
fi

# 启动前校验 Nginx 配置语法：配置有误时跳过启动 Nginx，但管理服务仍会启动，便于在线修复
if nginx -t; then
    # 后台启动 Nginx（daemon on 由 nginx.conf 默认控制）
    nginx
else
    echo "[ngx-lite] 警告：Nginx 配置校验未通过，已跳过启动 Nginx；管理界面仍会启动，修正配置后点击「保存并应用」即可自动拉起"
fi

cleanup() {
    echo "Stopping ngx-lite and nginx..."
    [ -n "${APP_PID:-}" ] && kill -TERM "$APP_PID" 2>/dev/null || true
    nginx -s quit 2>/dev/null || true
}
trap cleanup TERM INT

# 前台运行 ngx-lite 管理服务（默认单工作线程，可通过 TOKIO_WORKER_THREADS 调整）
export TOKIO_WORKER_THREADS="${TOKIO_WORKER_THREADS:-1}"
/usr/local/bin/ngx-lite &
APP_PID=$!
wait "$APP_PID" || true

# 应用退出后优雅关闭 Nginx
nginx -s quit 2>/dev/null || true
wait "$APP_PID" 2>/dev/null || true
echo "Bye."
