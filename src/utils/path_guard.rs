use std::path::{Path, PathBuf};

/// 校验配置文件名：仅允许 [a-zA-Z0-9._-]，必须以 .conf 或 .conf.disabled 结尾，
/// 严禁 ".."、前导点，杜绝路径穿越。
pub fn validate_conf_name(name: &str) -> Result<(), String> {
    if name.is_empty() || name.len() > 128 {
        return Err("文件名长度不合法".into());
    }
    if name.starts_with('.') || name.contains("..") {
        return Err("文件名包含非法字符（禁止 .. 与前导点）".into());
    }
    if !name
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-')
    {
        return Err("文件名仅允许字母、数字、点、下划线和中划线".into());
    }
    if !(name.ends_with(".conf") || name.ends_with(".conf.disabled")) {
        return Err("文件名必须以 .conf 或 .conf.disabled 结尾".into());
    }
    Ok(())
}

/// 解析配置文件真实路径，并通过规范化路径前缀二次确认目标严格位于 conf_dir 之内
pub fn resolve_conf_path(conf_dir: &Path, name: &str) -> Result<PathBuf, String> {
    validate_conf_name(name)?;
    let target = conf_dir.join(name);

    let canon_dir = conf_dir
        .canonicalize()
        .map_err(|e| format!("配置目录不可访问：{e}"))?;
    let canon_target = if target.exists() {
        target
            .canonicalize()
            .map_err(|e| format!("路径解析失败：{e}"))?
    } else {
        canon_dir.join(name)
    };
    if !canon_target.starts_with(&canon_dir) {
        return Err("非法路径：目标文件不在配置目录内".into());
    }
    Ok(canon_target)
}

/// 校验备份文件名：必须是 `<conf_name>.<时间戳>.bak` 形式
pub fn validate_backup_name(backup_name: &str, conf_name: &str) -> Result<(), String> {
    validate_conf_name(conf_name)?;
    if !backup_name
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-')
    {
        return Err("备份文件名包含非法字符".into());
    }
    let prefix = format!("{conf_name}.");
    if !backup_name.starts_with(&prefix) || !backup_name.ends_with(".bak") {
        return Err("备份文件名不合法".into());
    }
    if backup_name.contains('/') || backup_name.contains('\\') || backup_name.contains("..") {
        return Err("备份文件名包含非法字符".into());
    }
    Ok(())
}

/// 解析备份文件真实路径（同样做规范化前缀校验）
pub fn resolve_backup_path(
    backup_dir: &Path,
    conf_name: &str,
    backup_name: &str,
) -> Result<PathBuf, String> {
    validate_backup_name(backup_name, conf_name)?;
    let target = backup_dir.join(backup_name);

    let canon_dir = backup_dir
        .canonicalize()
        .map_err(|e| format!("备份目录不可访问：{e}"))?;
    let canon_target = if target.exists() {
        target
            .canonicalize()
            .map_err(|e| format!("路径解析失败：{e}"))?
    } else {
        canon_dir.join(backup_name)
    };
    if !canon_target.starts_with(&canon_dir) {
        return Err("非法路径：目标文件不在备份目录内".into());
    }
    Ok(canon_target)
}
