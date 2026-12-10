# ngx-lite

轻量级 Nginx 配置与运维控制台。单个二进制内嵌 Web 前端，与原生 Nginx 同容器运行，用浏览器即可完成站点配置的编写、校验、启停、备份回滚与日志查看。

![ngx-lite 控制台界面](docs/screenshot.png)

## 特性

- 配置文件在线编辑：新建（内置反向代理 / HTTPS / HTTP→HTTPS 模板）、保存、启用/禁用、删除
- Nginx 配置语法高亮：指令、注释、字符串、变量、IP 与数字分色显示，支持 Tab 缩进与 Ctrl+S 保存
- 查找替换：`Ctrl+F` 查找、`Ctrl+H` 打开替换，匹配项在编辑器中高亮，支持上一个/下一个、单个替换与全部替换
- 安全保存流程：保存前自动快照备份 → 写入 → `nginx -t` 校验 → 校验通过才 `reload`，失败可通过历史备份一键回滚
- 坏配置可自救：启动时若 `nginx -t` 失败不会退出，管理界面照常可用；删除/禁用操作即使其他配置有错也照常生效，不会被反复回滚
- 历史版本：每次保存/删除自动留存备份，可查看任意快照内容并按时间回滚（下拉以时间显示，悬停可见完整文件名），超出上限自动清理最旧备份
- 运行状态：Nginx 版本、PID、内存占用、启用/禁用配置数量
- 日志查看：错误日志 / 访问日志按末尾 N 行分块读取，不会整文件载入内存
- 非 Docker 依赖：零数据库，配置即文件，状态存于容器内进程内存
- 响应式界面：浅色/暗色自适应，侧栏与控制台面板可拖拽调整大小，支持手机浏览器访问
- 单管理员密码登录：常量时间比对、登录失败限流锁定、HttpOnly + SameSite=Strict 会话 Cookie

## 快速开始

### Docker Compose（推荐）

```bash
# 1. 准备目录
mkdir -p conf.d backups

# 2. 启动（示例见仓库内 docker-compose.yml，按需修改镜像地址与密码）
docker compose up -d
```

访问 `http://<服务器IP>:8088`，输入环境变量 `NGX_LITE_PASSWORD` 设置的密码登录。

> 默认的 `docker-compose.yml` 将管理端口绑定在 `127.0.0.1:8088`，如需远程访问请使用 HTTPS 反向代理（如 Caddy / Traefik / 另一个 Nginx）转发，不建议直接暴露到公网。

### docker run

```bash
docker run -d --name ngx-lite --restart unless-stopped \
  -e TZ=Asia/Shanghai \
  -e NGX_LITE_PASSWORD='请替换为强密码' \
  -p 80:80 -p 443:443 -p 127.0.0.1:8088:8088 \
  -v /path/to/conf.d:/etc/nginx/conf.d \
  -v /path/to/backups:/var/lib/ngx-lite/backups \
  -v /path/to/certs:/etc/nginx/certs:ro \
  ghcr.io/<你的用户名>/ngx-lite:latest
```

### 从源码构建

```bash
# 本地编译（需 Rust 工具链）
cargo build --release

# 或直接用开发用 Compose 构建镜像
docker compose -f docker-compose.dev.yml up -d --build
```

开发用 Compose 会挂载仓库下的 `./data/conf.d` 与 `./data/backups`，管理端口 8088，数据面端口 8080→80。

## 配置项

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `NGX_LITE_PASSWORD` | 无（必填） | 管理员登录密码，少于 6 个字符将拒绝启动 |
| `NGX_LITE_PORT` | `8088` | 管理后台监听端口 |
| `NGX_LITE_SESSION_TTL_HOURS` | `168` | 登录会话有效期（小时） |
| `NGX_LITE_CONF_DIR` | `/etc/nginx/conf.d` | Nginx 站点配置目录（文件名需以 `.conf` 或 `.conf.disabled` 结尾） |
| `NGX_LITE_BACKUP_DIR` | `/var/lib/ngx-lite/backups` | 历史备份存放目录 |
| `NGX_LITE_MAX_BACKUPS` | `10` | 每个配置文件保留的备份份数（1–100） |
| `NGX_LITE_MAX_LOG_LINES` | `200` | 单次日志查看最多行数（1–500） |
| `NGX_LITE_ERROR_LOG` | `/var/log/nginx/error.log` | 错误日志路径 |
| `NGX_LITE_ACCESS_LOG` | `/var/log/nginx/access.log` | 访问日志路径 |
| `NGX_LITE_NGINX_PID` | `/run/nginx.pid` | Nginx PID 文件路径 |
| `TOKIO_WORKER_THREADS` | `1` | 管理服务工作线程数 |

端口说明：`8088` 为管理后台，`80/443` 为 Nginx 数据面。

## 使用说明

1. 左侧选择模板并点击「新建」，输入文件名即可创建；未写后缀会自动补全 `.conf`
2. 编辑内容后使用「保存」（仅写盘）或「保存并应用」（写盘 + 校验 + 重载）
3. 「启用/禁用」通过重命名 `.conf` ↔ `.conf.disabled` 实现；如果配置原本就校验失败，切换仍会生效，只提示其他配置仍有错误，不会自动回滚
4. 「历史备份」下拉按时间显示（悬停可看完整文件名），可选择任意快照查看或回滚；「删除」前会自动留存最终备份
5. 有未保存修改时，切换文件/启停/删除等操作会有确认提示，关闭页面也会提醒
6. 底部控制台可执行 `nginx -t` 校验、重载 Nginx、查看错误/访问日志
7. 侧栏右边缘、控制台上边缘可拖拽调整大小；窄屏下侧栏变为抽屉，通过左上角菜单按钮打开

## 安全建议

- 使用足够强度的管理员密码，不要使用示例密码
- 管理端口不要直接暴露公网，建议通过 HTTPS 反向代理访问，并配合 IP 白名单 / Basic Auth / VPN
- 证书目录以只读方式挂载（`:ro`），由宿主机上的 ACME 工具（acme.sh、certbot、面板工具等）负责续期；续期后可执行 `docker compose exec ngx-lite nginx -s reload`
- 所有写操作都会先备份并在 `nginx -t` 失败时中止重载；仍建议将 `conf.d` 与 `backups` 目录纳入宿主机的定期备份
- 服务已内置：常量时间密码比对、单 IP 失败 5 次锁定 10 分钟、HttpOnly + SameSite=Strict Cookie、禁止 MIME 嗅探 / iframe 嵌套 / 外链的 CSP 与安全响应头、API 响应禁止缓存

## API 概览

除 `/api/health` 与 `/api/login` 外，其余接口需要有效会话（Cookie 或 `Authorization: Bearer <token>`）。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/health` | 存活探针 |
| `POST` | `/api/login` | 登录，成功后下发会话 Cookie |
| `POST` | `/api/logout` | 退出登录 |
| `GET` | `/api/status` | Nginx 运行状态与配置数量 |
| `GET` | `/api/confs` | 配置文件列表 |
| `POST` | `/api/confs` | 新建配置文件 |
| `GET` | `/api/confs/{name}` | 读取配置内容 |
| `PUT` | `/api/confs/{name}` | 保存配置（自动备份，可选校验并重载） |
| `DELETE` | `/api/confs/{name}` | 删除配置（自动备份；若删除前配置已失效，则保留删除结果） |
| `PATCH` | `/api/confs/{name}/toggle` | 启用/禁用（按操作前校验基线决定是否回滚） |
| `GET` | `/api/confs/{name}/backups` | 历史备份列表 |
| `GET` | `/api/confs/{name}/backups/{backup}` | 查看指定快照内容 |
| `POST` | `/api/confs/{name}/restore` | 回滚到指定快照 |
| `POST` | `/api/nginx/test` | 执行 `nginx -t` |
| `POST` | `/api/nginx/reload` | 校验并重载 Nginx（未运行时自动启动） |
| `GET` | `/api/logs?type=error\|access&lines=200` | 查看日志末尾若干行 |

## 目录结构

```text
ngx-lite/
├── src/                  # Rust 管理服务（axum）
│   ├── main.rs           # 路由、静态资源、安全响应头
│   ├── auth.rs           # 登录、会话、防暴力破解
│   ├── config.rs         # 环境变量配置
│   ├── handlers/         # 配置读写 / 备份 / 日志 / Nginx 操作
│   └── utils/            # 备份与路径安全校验
├── web/                  # 内嵌前端（原生 HTML/CSS/JS，无需构建）
├── nginx/nginx.conf      # 容器内 Nginx 主配置
├── Dockerfile            # 多阶段构建：Rust 编译 → Alpine + Nginx
├── entrypoint.sh         # 启动 Nginx 与管理服务
├── docker-compose.yml    # 生产部署示例
└── docker-compose.dev.yml# 本地源码构建
```

## 许可

本仓库未附带开源许可文件，如需对外分发请先补充 License。
