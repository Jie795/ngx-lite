# ngx-lite 整体开发文档

> **项目定位**：面向 1G 内存等低配服务器的超轻量 Nginx 配置与运行管理控制台。  
> **核心架构**：单个 Docker 容器内同时运行 **原生 Nginx** 与 **Rust 编写的轻量管理服务（内嵌极简 Web 前端）**；SSL 证书由宿主机 `1Panel` 自动续期并只读挂载进容器，续期后通过触发容器重启或重载使新证书生效。  
> **资源目标**：常规运行状态下容器总内存占用控制在 **15 MB ~ 35 MB** 以内。

---

## 一、 技术选型与架构设计

### 1. 技术栈约束（低内存优先）

| 层级 | 选型 | 说明 |
| --- | --- | --- |
| **管理后端** | Rust（`axum` + `tokio`） | 异步轻量、无 GC 常驻开销，单二进制交付 |
| **前端界面** | 原生 HTML5 + CSS3 + Vanilla JS（或零构建轻量单页） | 通过 `rust-embed` 直接编译进 Rust 二进制，不引入重型前端框架与构建产物 |
| **数据面** | 原生 `nginx`（Alpine 官方精简包） | 稳定省内存，与管理进程分离，即使管理端异常也不影响流量转发 |
| **进程托管** | 轻量入口脚本 `entrypoint.sh`（或极简进程守护） | 容器启动时拉起 `nginx` 与 `ngx-lite`，正确转发 `SIGTERM` 信号，防止僵尸进程 |
| **存储设计** | **零外部数据库**（纯文件系统） | 配置即文件（`conf.d/*.conf`），历史快照存本地目录并自动轮转清理 |
| **证书方案** | 宿主机 `1Panel` 申请与续期 → 只读挂载进容器 | 避免容器内重复维护 ACME 挑战与 DNS 凭据 |
| **构建发布** | GitHub Actions 交叉编译 / 多阶段构建 → 推送 GHCR | 1G 服务器只执行 `docker compose pull && up -d`，绝不在服务器上编译 |

---

### 2. 运行架构图

```text
                        ┌─────────────────────────────────────────┐
                        │           宿主机 (1G 内存 VPS)            │
                        │                                         │
                        │  ┌─────────────┐    续期写入证书文件      │
                        │  │   1Panel    │ ───────────┐           │
                        │  └─────────────┘            ▼           │
                        │                    /opt/ngx-lite/certs  │
                        │                    /opt/ngx-lite/conf.d │
                        │                             │ (volumes) │
┌──────────────┐        │  ┌──────────────────────────┼────────┐  │
│  公网流量     │ 80/443 │  │  Docker 容器: ngx-lite  ▼        │  │
│  (HTTPS/HTTP)├────────┼─►│  ┌──────────────────────────────┐ │  │
└──────────────┘        │  │  │         原生 Nginx           │ │  │
                        │  │  │  读取 conf.d/*.conf & certs  │ │  │
                        │  │  └──────────────▲───────────────┘ │  │
                        │  │                 │ nginx -t /      │  │
┌──────────────┐        │  │                 │ nginx -s reload │  │
│  管理员浏览器  │ 管理端口│  │  ┌──────────────┴───────────────┐ │  │
│  (Web UI)    ├────────┼─►│  │     ngx-lite (Rust 单二进制)  │ │  │
└──────────────┘        │  │  │  鉴权 / 配置读写 / 备份 / 日志 │ │  │
                        │  │  └──────────────────────────────┘ │  │
                        │  └───────────────────────────────────┘  │
                        └─────────────────────────────────────────┘
```

---

## 二、 目录结构规划

```text
ngx-lite/
├── Cargo.toml                  # Rust 依赖定义（启用 release 体积与性能优化）
├── Cargo.lock
├── Dockerfile                  # 多阶段构建：builder 编译 Rust → runtime 极简 Alpine + Nginx
├── docker-compose.yml          # 生产部署示例（含内存限制与目录挂载）
├── entrypoint.sh               # 容器启动脚本：校验配置 → 启动 Nginx → 启动 ngx-lite
├── nginx/
│   └── nginx.conf              # 基础主配置（include /etc/nginx/conf.d/*.conf）
├── src/
│   ├── main.rs                 # 程序入口、路由注册、静态资源托管、优雅退出
│   ├── config.rs               # 环境变量读取（端口、管理密码、目录路径、日志行数限制）
│   ├── auth.rs                 # 登录接口、会话 Token 签发/校验中间件、防爆破限流
│   ├── handlers/
│   │   ├── mod.rs
│   │   ├── health.rs           # 健康检查与 Nginx 运行状态探针
│   │   ├── conf.rs             # 配置文件列表、读取、新建、保存、启停、删除
│   │   ├── history.rs          # 历史备份列表、查看快照、一键回滚
│   │   ├── nginx_ops.rs        # 执行 nginx -t 语法校验、nginx -s reload 重载
│   │   └── logs.rs             # 读取 Nginx error.log / access.log 末尾 N 行
│   └── utils/
│       ├── mod.rs
│       ├── path_guard.rs       # 路径穿越防护（严格限制只能操作指定目录下的合法文件名）
│       └── backup.rs           # 保存前自动快照 + 保留最近 N 份清理逻辑
├── web/                        # 内嵌静态前端（编译时打包进二进制）
│   ├── index.html              # 主界面（登录遮罩 + 左侧文件树 + 右侧编辑区 + 底部输出台）
│   ├── style.css               # 极简暗色/浅色自适应样式
│   └── app.js                  # Fetch 封装、鉴权处理、快捷模板插入、交互逻辑
└── .github/
    └── workflows/
        └── docker-publish.yml  # 推送代码后自动构建镜像并发布到 GHCR
```

---

## 三、 核心功能模块设计

### 1. 鉴权与安全机制（零数据库依赖）

#### （1）配置项（环境变量）
* `NGX_LITE_PORT`：管理后台监听端口，默认 `8088`（**强烈建议生产环境仅绑定内网/VPN 网卡或配合防火墙白名单暴露，不直接裸露在公网**）。
* `NGX_LITE_PASSWORD`：**必填**，管理员登录密码（启动时若未配置或过短则拒绝启动，防止误开无鉴权实例）。
* `NGX_LITE_SESSION_TTL_HOURS`：登录会话有效期（小时），默认 `168`（7 天）。

#### （2）鉴权流程
1. **登录接口 `POST /api/login`**：
   * 校验请求密码（使用常量时间比对防止时序攻击）。
   * **防暴力破解**：内存中维护一个轻量 `HashMap<IpAddr, FailRecord>`，单 IP 连续失败 `5` 次后锁定 `10` 分钟（顺带清理过期条目防止内存增长）。
   * 校验通过后生成随机高熵 Token（32 字节 Hex），存入内存会话表（记录创建时间与过期时间），通过 `HttpOnly; SameSite=Strict` Cookie（或响应体 Token）下发。
2. **鉴权中间件**：
   * 放行路径：`/`、`GET /static/*`、`POST /api/login`、`GET /api/health`（仅返回基础存活状态，不泄露敏感信息）。
   * 其余所有 `/api/*` 请求必须校验有效会话凭证，无效或过期统一返回 `401 Unauthorized`。
3. **路径安全守卫（`path_guard.rs`）**：
   * 所有涉及文件名的接口，严格校验文件名仅允许 `[a-zA-Z0-9._-]`，必须以 `.conf` 或 `.conf.disabled` 结尾，严禁出现 `..`、`/`、`\`，并通过规范化路径前缀二次确认目标文件严格位于 `CONF_DIR` 之内。

---

### 2. 配置文件管理闭环

#### （1）文件生命周期与状态约定
* **启用状态**：`example.com.conf`（Nginx 主配置通过 `include /etc/nginx/conf.d/*.conf;` 自动加载）。
* **禁用状态**：`example.com.conf.disabled`（重命名后缀即可实现一键停用某个站点，无需删除文件）。
* **新建模板支持**：前端提供一键填充常用片段，减少手写出错率：
  * 反向代理模板（含 `Host`、`X-Real-IP`、`X-Forwarded-For`、WebSocket 升级头）
  * HTTPS 站点模板（预填 `1Panel` 挂载证书标准路径 `/etc/nginx/certs/<域名>/fullchain.pem` 与 `privkey.pem`）
  * HTTP 自动跳转 HTTPS 模板

#### （2）安全保存与重载工作流（防写崩核心）
点击 **「保存并应用」** 时，后端按以下原子化思路执行：
1. 若原文件存在，先将旧内容复制写入 `BACKUP_DIR/<文件名>.<时间戳>.bak`（每个文件最多保留最近 `10` 份备份，超出自动删最旧的）。
2. 将新内容写入目标 `.conf` 文件。
3. 执行子进程 `nginx -t`（设置 `10s` 超时控制）：
   * **若 `nginx -t` 成功（退出码 `0`）**：自动继续执行 `nginx -s reload`，返回成功状态与命令输出。
   * **若 `nginx -t` 失败（退出码非 `0`）**：**立即中断，绝不执行 `reload`**；界面高亮展示完整报错行号与原因。同时提供 **「一键回滚到上一版」** 按钮（也可在后端配置选项中支持“校验失败自动回滚旧文件”）。

---

### 3. 证书自动续期联动（1Panel + 挂载方案）

#### （1）目录挂载约定
宿主机创建持久化目录（例如 `/opt/ngx-lite`）：
* `/opt/ngx-lite/conf.d` → 挂载到容器 `/etc/nginx/conf.d`（读写）
* `/opt/ngx-lite/backups` → 挂载到容器 `/var/lib/ngx-lite/backups`（读写）
* `/opt/ngx-lite/certs`（或直接挂载 `1Panel` 证书存储目录）→ 挂载到容器 `/etc/nginx/certs`（**只读 `:ro`**）

#### （2）1Panel 续期后自动生效
在 `1Panel` 证书管理的「自动续期后执行脚本」中填入重启或重载命令：
* **方式 A（最直接，与你的预期一致）**：
  ```bash
  docker restart ngx-lite
  ```
* **方式 B（零中断平滑重载，推荐）**：
  ```bash
  docker exec ngx-lite sh -c "nginx -t && nginx -s reload"
  ```
*(注：若在 `1Panel` 宿主机端触发，可直接执行上述命令；可选在脚本末尾顺便请求你 `World` 系统的 `/api/send/msg` 发送续期成功/失败通知。)*

---

### 4. 日志查看（严格限制内存消耗）

* **绝对禁止全量读取日志文件**（防止日志文件变大时瞬间撑爆 1G 内存）。
* 后端实现**从文件末尾反向读取（Tail）**逻辑，限制单次最多读取最后 `200` 行或最大 `64 KB` 数据。
* Nginx 主配置中开启日志精简或配合 Docker `json-file` 日志轮转（`max-size: "10m"`, `max-file: "3"`），避免容器磁盘膨胀。

---

## 四、 后端 REST API 接口定义

统一响应格式：
```json
{
  "code": 200,
  "msg": "ok",
  "data": {}
}
```

| 方法 | 路径 | 说明 | 请求体 / 参数 |
| --- | --- | --- | --- |
| `GET` | `/api/health` | 存活探针（免鉴权） | 无 |
| `POST` | `/api/login` | 管理员登录 | `{"password": "xxx"}` |
| `POST` | `/api/logout` | 退出登录并销毁当前会话 | 无 |
| `GET` | `/api/status` | 获取 Nginx 运行状态（PID、内存占用、版本、配置文件数） | 无 |
| `GET` | `/api/confs` | 获取 `conf.d` 下所有配置文件列表（名称、是否启用、大小、更新时间） | 无 |
| `GET` | `/api/confs/{name}` | 读取指定配置文件文本内容 | Path: `name` |
| `POST` | `/api/confs` | 新建配置文件 | `{"name": "app.conf", "content": "..."}` |
| `PUT` | `/api/confs/{name}` | 保存配置（自动备份），可选是否立即执行校验与重载 | `{"content": "...", "auto_apply": true}` |
| `PATCH` | `/api/confs/{name}/toggle` | 启用/禁用配置（在 `.conf` 与 `.conf.disabled` 间切换并重载） | 无 |
| `DELETE` | `/api/confs/{name}` | 删除配置文件（删除前自动留存一份最终备份） | 无 |
| `GET` | `/api/confs/{name}/backups` | 获取指定配置文件的历史版本列表 | Path: `name` |
| `POST` | `/api/confs/{name}/restore` | 回滚到指定历史版本 | `{"backup_name": "app.conf.20261209_080000.bak"}` |
| `POST` | `/api/nginx/test` | 手动执行 `nginx -t` 并返回终端输出 | 无 |
| `POST` | `/api/nginx/reload` | 手动执行 `nginx -t && nginx -s reload` | 无 |
| `GET` | `/api/logs` | 读取 Nginx 错误日志或访问日志末尾 N 行 | Query: `?type=error&lines=100` |

---

## 五、 部署与构建配置参考

### 1. `Cargo.toml` 关键优化配置
为了让编译出的二进制体积最小、内存占用最低，务必配置 `release` profile：

```toml
[package]
name = "ngx-lite"
version = "0.1.0"
edition = "2021"

[dependencies]
axum = "0.7"
tokio = { version = "1", features = ["rt-multi-thread", "macros", "process", "fs", "net", "signal", "time"] }
serde = { version = "1", features = ["derive"] }
serde_json = "1"
rust-embed = "8"
mime_guess = "2"
chrono = "0.4"
rand = "0.8"

[profile.release]
opt-level = "z"       # 优化二进制体积
lto = true            # 开启链接时优化
codegen-units = 1     # 单编译单元提升优化率
strip = true          # 剥离调试符号，大幅减小文件体积
panic = "abort"       # 减小异常处理体积开销
```
*(注：在 1G 机器运行时，`tokio` 可通过环境变量 `TOKIO_WORKER_THREADS=1` 或代码内配置单/双工作线程，进一步降低线程栈内存占用。)*

---

### 2. `Dockerfile`（Alpine 极简运行环境）

```dockerfile
# 阶段 1：编译 Rust 二进制
FROM rust:1.83-alpine AS builder
WORKDIR /app
RUN apk add --no-cache musl-dev
COPY Cargo.toml Cargo.lock ./
COPY src ./src
COPY web ./web
RUN cargo build --release

# 阶段 2：最终运行镜像（仅包含 Alpine + Nginx + 单二进制）
FROM alpine:3.20
RUN apk add --no-cache nginx tzdata \
    && cp /usr/share/zoneinfo/Asia/Shanghai /etc/localtime \
    && echo "Asia/Shanghai" > /etc/timezone \
    && mkdir -p /etc/nginx/conf.d /etc/nginx/certs /var/lib/ngx-lite/backups /run/nginx

COPY nginx/nginx.conf /etc/nginx/nginx.conf
COPY --from=builder /app/target/release/ngx-lite /usr/local/bin/ngx-lite
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

EXPOSE 80 443 8088
ENTRYPOINT ["/entrypoint.sh"]
```

---

### 3. `entrypoint.sh`（双进程启动与信号传递）

```sh
#!/bin/sh
set -e

# 1. 启动前先检查 Nginx 配置语法，若外部挂载配置有误直接暴露日志
nginx -t

# 2. 后台启动 Nginx（daemon on 由 nginx.conf 控制）
nginx

# 3. 捕获退出信号，确保容器停止时优雅关闭 Nginx
cleanup() {
    echo "Stopping nginx..."
    nginx -s quit || true
}
trap cleanup TERM INT

# 4. 前台运行 ngx-lite 管理服务（单工作线程省内存）
export TOKIO_WORKER_THREADS=${TOKIO_WORKER_THREADS:-1}
exec /usr/local/bin/ngx-lite
```

---

### 4. `docker-compose.yml`（生产部署模板）

```yaml
services:
  ngx-lite:
    image: ghcr.io/你的用户名/ngx-lite:latest
    container_name: ngx-lite
    restart: unless-stopped
    network_mode: host # 或按需映射 80:80、443:443、127.0.0.1:8088:8088
    environment:
      - TZ=Asia/Shanghai
      - NGX_LITE_PORT=8088
      - NGX_LITE_PASSWORD=请替换为强密码
      - TOKIO_WORKER_THREADS=1
    volumes:
      - /opt/ngx-lite/conf.d:/etc/nginx/conf.d
      - /opt/ngx-lite/backups:/var/lib/ngx-lite/backups
      - /opt/1panel/你的证书实际路径:/etc/nginx/certs:ro
    deploy:
      resources:
        limits:
          memory: 96M # 硬性内存天花板，保护 1G 宿主机不被意外撑爆
    logging:
      driver: "json-file"
      options:
        max-size: "10m"
        max-file: "3"
```

---

## 六、 分阶段开发路线图（方便逐步让 AI 生成代码）

为防止一次性让 AI 生成过多文件导致编译报错难以排查，建议按以下 **4 个里程碑** 逐步推进：

1. **阶段 1：最小可运行骨架（MVP）**
   * 实现 `config.rs`、`auth.rs`（登录 + 内存 Session + 防爆破）与 `health.rs`。
   * 前端做好极简登录页和基础布局框架，通过 `rust-embed` 打包进二进制，确认本地运行内存 `< 10 MB`。
2. **阶段 2：配置文件 CRUD 与历史备份**
   * 实现 `path_guard.rs`、`backup.rs` 与 `handlers/conf.rs`、`handlers/history.rs`。
   * 打通前端配置文件列表、在线编辑、新建模板、启用/禁用以及历史快照回滚。
3. **阶段 3：Nginx 命令执行与日志 Tail**
   * 实现 `handlers/nginx_ops.rs`（带超时的 `nginx -t` 与 `nginx -s reload`）与 `handlers/logs.rs`（末尾行读取）。
   * 串联前端「保存并应用」按钮与底部控制台输出面板。
4. **阶段 4：容器化与 GitHub Actions 自动发布**
   * 编写 `Dockerfile`、`entrypoint.sh`、`nginx/nginx.conf` 与 `.github/workflows/docker-publish.yml`。
   * 推送到 GitHub 自动打出镜像，在 1G 服务器上拉取启动，替换掉原有的 `Nginx-UI` 并观察内存释放效果。