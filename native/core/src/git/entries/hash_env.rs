use std::fs;
use std::path::{Path, PathBuf};

use tempfile::TempDir;

use crate::error::{CoreError, ErrorKind};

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

/// RAII 临时索引与临时对象目录，采用仅属主可访问（Unix `0700`）的随机目录并在 Drop 时自动清理。
pub(super) struct TempGitIndexEnv {
    _dir: TempDir,
    pub(super) index_file: PathBuf,
    pub(super) objects_dir: PathBuf,
}

impl TempGitIndexEnv {
    pub(super) fn create(operation: &'static str, target: &str) -> Result<Self, CoreError> {
        let mut builder = tempfile::Builder::new();
        builder.prefix("yug-git-hash-env-");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            builder.permissions(fs::Permissions::from_mode(0o700));
        }
        let dir = builder.tempdir().map_err(|error| {
            CoreError::new(
                ErrorKind::GitCommandFailed,
                operation,
                target,
                format!("创建临时 Git 索引目录失败：{error}"),
                "检查系统临时目录可用空间和权限后重试",
            )
        })?;
        let objects_dir = dir.path().join("objects");
        let index_file = dir.path().join("index");

        #[allow(unused_mut)]
        let mut dir_builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            dir_builder.mode(0o700);
        }
        dir_builder.create(&objects_dir).map_err(|error| {
            CoreError::new(
                ErrorKind::GitCommandFailed,
                operation,
                target,
                format!("创建临时 Git 对象目录失败：{error}"),
                "检查系统临时目录可用空间和权限后重试",
            )
        })?;

        Ok(Self {
            _dir: dir,
            index_file,
            objects_dir,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn temp_git_index_env_uses_unpredictable_private_dir_and_cleans_up_on_drop() {
        let env1 = TempGitIndexEnv::create("测试", "repo").expect("create env1");
        let env2 = TempGitIndexEnv::create("测试", "repo").expect("create env2");

        let root1 = env1
            .objects_dir
            .parent()
            .expect("env1 root")
            .to_path_buf();
        let root2 = env2
            .objects_dir
            .parent()
            .expect("env2 root")
            .to_path_buf();

        assert_ne!(root1, root2);
        assert!(env1.objects_dir.is_dir());
        assert!(!env1.index_file.exists());

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let root_mode = fs::metadata(&root1).unwrap().permissions().mode() & 0o777;
            let objects_mode = fs::metadata(&env1.objects_dir).unwrap().permissions().mode() & 0o777;
            assert_eq!(root_mode, 0o700, "temp root dir must be owner-only 0700");
            assert_eq!(objects_mode, 0o700, "temp objects dir must be owner-only 0700");
        }

        drop(env1);
        drop(env2);
        assert!(!root1.exists(), "env1 root must be cleaned up on drop");
        assert!(!root2.exists(), "env2 root must be cleaned up on drop");
    }
}
