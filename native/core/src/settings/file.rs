use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};

use crate::error::{CoreError, ErrorKind};

use super::model::{CommitDraft, RepositoryId};

const SETTINGS_VERSION: u32 = 1;
static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct StoredRepository {
    pub id: RepositoryId,
    pub path: PathBuf,
    pub pinned: bool,
    pub opened_order: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct SettingsData {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub next_repository_seq: u64,
    #[serde(default)]
    pub next_open_seq: u64,
    #[serde(default)]
    pub repositories: Vec<StoredRepository>,
    #[serde(default)]
    pub drafts: BTreeMap<String, CommitDraft>,
}

impl Default for SettingsData {
    fn default() -> Self {
        Self {
            version: SETTINGS_VERSION,
            next_repository_seq: 0,
            next_open_seq: 0,
            repositories: Vec::new(),
            drafts: BTreeMap::new(),
        }
    }
}

fn default_version() -> u32 {
    SETTINGS_VERSION
}

pub(super) fn load_data(path: &Path) -> Result<SettingsData, CoreError> {
    let target = path.display().to_string();
    match fs::read(path) {
        Ok(bytes) => {
            let data: SettingsData = serde_json::from_slice(&bytes).map_err(|error| {
                CoreError::new(
                    ErrorKind::SettingsReadFailed,
                    "读取本机设置",
                    &target,
                    format!("设置文件无法解析：{error}"),
                    "修复或移走损坏的设置文件后重新打开；原文件不会被覆盖",
                )
            })?;
            if data.version != SETTINGS_VERSION {
                return Err(CoreError::new(
                    ErrorKind::SettingsReadFailed,
                    "读取本机设置",
                    &target,
                    format!("不支持的设置文件版本：{}", data.version),
                    "改用当前版本支持的设置文件，或修复版本号后重试；原文件不会被覆盖",
                ));
            }
            Ok(data)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(SettingsData::default()),
        Err(error) => Err(CoreError::new(
            ErrorKind::SettingsReadFailed,
            "读取本机设置",
            &target,
            format!("无法读取设置文件：{error}"),
            "确认设置文件可读取，或重新指定设置文件路径；原文件不会被覆盖",
        )),
    }
}

pub(super) fn save_data(path: &Path, data: &SettingsData) -> Result<(), CoreError> {
    let target = path.display().to_string();
    let mut bytes = serde_json::to_vec_pretty(data)
        .map_err(|error| write_error(&target, format!("无法序列化设置内容：{error}")))?;
    bytes.push(b'\n');

    let parent = parent_dir(path);
    if let Err(error) = fs::create_dir_all(parent) {
        return Err(write_error(
            &target,
            format!("无法创建设置目录 {}：{error}", parent.display()),
        ));
    }

    let temp_path = temp_file_path(path, parent);
    let write_result: std::io::Result<()> = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp_path)?;
        file.write_all(&bytes)?;
        file.flush()?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp_path, path)
    })();
    if let Err(error) = write_result {
        let _ = fs::remove_file(&temp_path);
        return Err(write_error(
            &target,
            format!("无法写入并替换设置文件：{error}"),
        ));
    }
    Ok(())
}

fn write_error(target: &str, reason: String) -> CoreError {
    CoreError::new(
        ErrorKind::SettingsWriteFailed,
        "保存本机设置",
        target,
        reason,
        "确认应用数据目录可写后重试；原设置文件保持不变",
    )
}

fn parent_dir(path: &Path) -> &Path {
    match path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent,
        _ => Path::new("."),
    }
}

fn temp_file_path(path: &Path, parent: &Path) -> PathBuf {
    let sequence = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("settings.json");
    parent.join(format!(
        ".{file_name}.tmp-{}-{sequence}",
        std::process::id()
    ))
}
