use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::error::{CoreError, ErrorKind};

static TEMP_INDEX_COUNTER: AtomicU64 = AtomicU64::new(0);

pub(super) fn format_alternate_object_dir(path: &Path) -> String {
    let raw = path.to_string_lossy();
    #[cfg(windows)]
    let needs_quote = raw.contains(';') || raw.contains('"') || raw.contains('\n');
    #[cfg(not(windows))]
    let needs_quote = raw.contains(':') || raw.contains('"') || raw.contains('\n');

    if !needs_quote {
        return raw.into_owned();
    }
    let mut escaped = String::with_capacity(raw.len() + 2);
    escaped.push('"');
    for ch in raw.chars() {
        match ch {
            '\\' => escaped.push_str("\\\\"),
            '"' => escaped.push_str("\\\""),
            '\n' => escaped.push_str("\\n"),
            other => escaped.push(other),
        }
    }
    escaped.push('"');
    escaped
}

/// RAII 临时索引与临时对象目录，Drop 时自动清理整个目录。
pub(super) struct TempGitIndexEnv {
    dir: PathBuf,
    pub(super) index_file: PathBuf,
    pub(super) objects_dir: PathBuf,
}

impl TempGitIndexEnv {
    pub(super) fn create(operation: &'static str, target: &str) -> Result<Self, CoreError> {
        let base_dir = std::env::temp_dir();
        let pid = std::process::id();
        for _ in 0..64 {
            let seq = TEMP_INDEX_COUNTER.fetch_add(1, Ordering::Relaxed);
            let dir = base_dir.join(format!("yug-git-hash-env-{pid}-{seq}"));
            match fs::create_dir(&dir) {
                Ok(()) => {
                    let objects_dir = dir.join("objects");
                    let index_file = dir.join("index");
                    let guard = Self {
                        dir,
                        index_file,
                        objects_dir,
                    };
                    fs::create_dir(&guard.objects_dir).map_err(|error| {
                        CoreError::new(
                            ErrorKind::GitCommandFailed,
                            operation,
                            target,
                            format!("创建临时 Git 对象目录失败：{error}"),
                            "检查系统临时目录可用空间和权限后重试",
                        )
                    })?;
                    return Ok(guard);
                }
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => {
                    return Err(CoreError::new(
                        ErrorKind::GitCommandFailed,
                        operation,
                        target,
                        format!("创建临时 Git 索引目录失败：{error}"),
                        "检查系统临时目录可用空间和权限后重试",
                    ));
                }
            }
        }
        Err(CoreError::new(
            ErrorKind::GitCommandFailed,
            operation,
            target,
            "无法在临时目录分配唯一的 Git 临时索引目录",
            "清理系统临时目录后重试",
        ))
    }
}

impl Drop for TempGitIndexEnv {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}
