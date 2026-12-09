use std::{fs, path::Path};

use chrono::Local;
use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct BackupMeta {
    pub backup_name: String,
    pub size: u64,
    pub modified: String,
}

/// 时间戳：20261210_153045_123（同秒内多次保存也唯一）
pub fn timestamp() -> String {
    Local::now().format("%Y%m%d_%H%M%S_%3f").to_string()
}

/// 若原文件存在，复制写入 `<name>.<时间戳>.bak`；返回备份文件名（原文件不存在时返回 None）
pub fn snapshot(file: &Path, backup_dir: &Path) -> std::io::Result<Option<String>> {
    if !file.is_file() {
        return Ok(None);
    }
    fs::create_dir_all(backup_dir)?;
    let name = file
        .file_name()
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, "无效文件名"))?;
    let backup_name = format!("{}.{}.bak", name.to_string_lossy(), timestamp());
    fs::copy(file, backup_dir.join(&backup_name))?;
    Ok(Some(backup_name))
}

/// 列出某配置文件的历史备份（文件名含时间戳，字典序即时间序），按最新在前排序
pub fn list_backups(backup_dir: &Path, conf_name: &str) -> std::io::Result<Vec<BackupMeta>> {
    let prefix = format!("{conf_name}.");
    let mut list = Vec::new();
    if !backup_dir.is_dir() {
        return Ok(list);
    }
    for entry in fs::read_dir(backup_dir)? {
        let entry = entry?;
        let fname = entry.file_name().to_string_lossy().to_string();
        if !fname.starts_with(&prefix) || !fname.ends_with(".bak") {
            continue;
        }
        let meta = entry.metadata()?;
        let modified = meta
            .modified()
            .ok()
            .map(|t| chrono::DateTime::<Local>::from(t).format("%Y-%m-%d %H:%M:%S").to_string())
            .unwrap_or_default();
        list.push(BackupMeta { backup_name: fname, size: meta.len(), modified });
    }
    list.sort_by(|a, b| b.backup_name.cmp(&a.backup_name));
    Ok(list)
}

/// 每个配置文件最多保留 keep 份备份，超出自动删除最旧的
pub fn prune_backups(backup_dir: &Path, conf_name: &str, keep: usize) {
    if let Ok(list) = list_backups(backup_dir, conf_name) {
        for old in list.into_iter().skip(keep) {
            let _ = fs::remove_file(backup_dir.join(old.backup_name));
        }
    }
}
