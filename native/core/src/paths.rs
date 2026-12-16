use std::path::{Path, PathBuf};

/// 规范化已存在的路径，并去掉 Windows 扩展长度前缀，便于展示和持久化。
pub(crate) fn canonicalize_existing(path: &Path) -> std::io::Result<PathBuf> {
    let canonical = std::fs::canonicalize(path)?;
    Ok(strip_verbatim_prefix(canonical))
}

#[cfg(windows)]
fn strip_verbatim_prefix(path: PathBuf) -> PathBuf {
    use std::ffi::OsString;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};

    let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    const PREFIX: [u16; 4] = [b'\\' as u16, b'\\' as u16, b'?' as u16, b'\\' as u16];
    if !wide.starts_with(&PREFIX) {
        return path;
    }
    let rest = &wide[PREFIX.len()..];
    const UNC_PREFIX: [u16; 4] = [b'U' as u16, b'N' as u16, b'C' as u16, b'\\' as u16];
    if rest.starts_with(&UNC_PREFIX) {
        let mut unc = vec![b'\\' as u16, b'\\' as u16];
        unc.extend_from_slice(&rest[UNC_PREFIX.len()..]);
        return PathBuf::from(OsString::from_wide(&unc));
    }
    PathBuf::from(OsString::from_wide(rest))
}

#[cfg(not(windows))]
fn strip_verbatim_prefix(path: PathBuf) -> PathBuf {
    path
}

/// 按平台规则比较两个已经规范化的工作树路径。
pub(crate) fn same_path(left: &Path, right: &Path) -> bool {
    #[cfg(windows)]
    {
        fn key(path: &Path) -> String {
            path.as_os_str()
                .to_string_lossy()
                .replace('/', "\\")
                .to_lowercase()
        }
        key(left) == key(right)
    }
    #[cfg(not(windows))]
    {
        left == right
    }
}

/// 生成按平台规则比较两个路径时使用的稳定键。
pub(crate) fn path_key(path: &Path) -> String {
    #[cfg(windows)]
    {
        path.as_os_str()
            .to_string_lossy()
            .replace('/', "\\")
            .to_lowercase()
    }
    #[cfg(not(windows))]
    {
        path.to_string_lossy().into_owned()
    }
}

/// 判断已存在的候选路径是否位于已存在的工作树根目录内。
pub(crate) fn path_is_within(root: &Path, candidate: &Path) -> bool {
    let root = path_key(root);
    let candidate = path_key(candidate);
    #[cfg(windows)]
    {
        let root = root.trim_end_matches('\\');
        let candidate_trimmed = candidate.trim_end_matches('\\');
        candidate_trimmed == root || candidate_trimmed.starts_with(&format!("{root}\\"))
    }
    #[cfg(not(windows))]
    {
        let root = root.trim_end_matches('/');
        let candidate_trimmed = candidate.trim_end_matches('/');
        candidate_trimmed == root || candidate_trimmed.starts_with(&format!("{root}/"))
    }
}
