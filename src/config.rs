use std::{env, net::SocketAddr, path::PathBuf, time::Duration};

const DEFAULT_PORT: &str = "8088";
const DEFAULT_SESSION_TTL_HOURS: &str = "168";
const DEFAULT_MAX_LOG_LINES: &str = "200";
const DEFAULT_MAX_BACKUPS: &str = "10";

#[derive(Debug, Clone)]
pub struct Config {
    /// 管理后台监听端口
    pub port: u16,
    /// 管理员登录密码（必填，过短拒绝启动）
    pub password: String,
    /// 会话有效期
    pub session_ttl: Duration,
    /// Nginx conf.d 目录（容器内默认 /etc/nginx/conf.d）
    pub conf_dir: PathBuf,
    /// 备份快照目录（容器内默认 /var/lib/ngx-lite/backups）
    pub backup_dir: PathBuf,
    /// Nginx 错误日志路径
    pub error_log: PathBuf,
    /// Nginx 访问日志路径
    pub access_log: PathBuf,
    /// Nginx pid 文件（用于运行状态探针）
    pub nginx_pid_file: PathBuf,
    /// 单次日志最多读取行数
    pub max_log_lines: usize,
    /// 每个配置文件最多保留的备份份数
    pub max_backups: usize,
}

fn env_or(key: &str, default: &str) -> String {
    env::var(key)
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| default.to_string())
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        let password = env::var("NGX_LITE_PASSWORD").unwrap_or_default();
        if password.trim().chars().count() < 6 {
            return Err(
                "环境变量 NGX_LITE_PASSWORD 未设置或长度小于 6 个字符，为防止误开无鉴权实例，拒绝启动"
                    .into(),
            );
        }

        let port = env_or("NGX_LITE_PORT", DEFAULT_PORT)
            .parse::<u16>()
            .map_err(|_| "NGX_LITE_PORT 格式错误（应为 1-65535 的整数）")?;

        let ttl_hours = env_or("NGX_LITE_SESSION_TTL_HOURS", DEFAULT_SESSION_TTL_HOURS)
            .parse::<u64>()
            .map_err(|_| "NGX_LITE_SESSION_TTL_HOURS 格式错误（应为正整数小时）")?;

        let max_log_lines = env_or("NGX_LITE_MAX_LOG_LINES", DEFAULT_MAX_LOG_LINES)
            .parse::<usize>()
            .map_err(|_| "NGX_LITE_MAX_LOG_LINES 格式错误")?
            .clamp(1, 500);

        let max_backups = env_or("NGX_LITE_MAX_BACKUPS", DEFAULT_MAX_BACKUPS)
            .parse::<usize>()
            .map_err(|_| "NGX_LITE_MAX_BACKUPS 格式错误")?
            .clamp(1, 100);

        Ok(Self {
            port,
            password,
            session_ttl: Duration::from_secs(ttl_hours.saturating_mul(3600)),
            conf_dir: PathBuf::from(env_or("NGX_LITE_CONF_DIR", "/etc/nginx/conf.d")),
            backup_dir: PathBuf::from(env_or("NGX_LITE_BACKUP_DIR", "/var/lib/ngx-lite/backups")),
            error_log: PathBuf::from(env_or("NGX_LITE_ERROR_LOG", "/var/log/nginx/error.log")),
            access_log: PathBuf::from(env_or("NGX_LITE_ACCESS_LOG", "/var/log/nginx/access.log")),
            nginx_pid_file: PathBuf::from(env_or("NGX_LITE_NGINX_PID", "/run/nginx.pid")),
            max_log_lines,
            max_backups,
        })
    }

    pub fn addr(&self) -> SocketAddr {
        use std::net::{IpAddr, Ipv4Addr};
        SocketAddr::new(IpAddr::V4(Ipv4Addr::UNSPECIFIED), self.port)
    }
}
