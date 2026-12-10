# 阶段 1：编译 Rust 二进制（跟踪最新 stable，registry 依赖对 MSRV 要求会持续上移）
FROM rust:1-alpine AS builder
WORKDIR /app
RUN apk add --no-cache musl-dev
# 先只编译依赖：空壳 main 让依赖编译单独成层，改源码时可复用缓存
COPY Cargo.toml Cargo.lock ./
RUN mkdir src && echo 'fn main() {}' > src/main.rs \
    && cargo build --release \
    && rm -rf src

# 再拷贝真实源码，只重编业务代码（touch 避免源码时间戳早于依赖产物导致跳过编译）
COPY src ./src
COPY web ./web
RUN find src -name '*.rs' -exec touch {} + && cargo build --release

# 阶段 2：最终运行镜像（仅包含 Alpine + Nginx + 单二进制）
FROM alpine:3.20
RUN apk add --no-cache nginx tzdata \
    && cp /usr/share/zoneinfo/Asia/Shanghai /etc/localtime \
    && echo "Asia/Shanghai" > /etc/timezone \
    && mkdir -p /etc/nginx/conf.d /etc/nginx/certs /var/lib/ngx-lite/backups /run/nginx /var/log/nginx

COPY nginx/nginx.conf /etc/nginx/nginx.conf
COPY --from=builder /app/target/release/ngx-lite /usr/local/bin/ngx-lite
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

EXPOSE 80 443 8088

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD wget -qO- "http://127.0.0.1:${NGX_LITE_PORT:-8088}/api/health" >/dev/null 2>&1 || exit 1

ENTRYPOINT ["/entrypoint.sh"]
