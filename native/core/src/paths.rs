use std::path::{Component, Path, PathBuf};

/// 规范化已存在的路径，并去掉 Windows 扩展长度前缀，便于展示和持久化。
pub(crate) fn canonicalize_existing(path: &Path) -> std::io::Result<PathBuf> {
    let canonical = std::fs::canonicalize(path)?;
    Ok(strip_verbatim_prefix(canonical))
}

#[cfg(windows)]
pub(crate) fn strip_verbatim_prefix(path: PathBuf) -> PathBuf {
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
pub(crate) fn strip_verbatim_prefix(path: PathBuf) -> PathBuf {
    path
}

/// 纯词法规范化路径，不要求目标仍存在于磁盘（适用于已删除或重命名旧路径）。
pub(crate) fn lexical_normalize(path: &Path) -> PathBuf {
    let stripped = strip_verbatim_prefix(path.to_path_buf());
    let mut parts: Vec<Component<'_>> = Vec::new();
    for component in stripped.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => match parts.last() {
                Some(Component::Normal(_)) => {
                    parts.pop();
                }
                Some(Component::RootDir | Component::Prefix(_)) => {}
                _ => parts.push(component),
            },
            other => parts.push(other),
        }
    }
    let mut out = PathBuf::new();
    for part in parts {
        out.push(part.as_os_str());
    }
    out
}

/// 按组件边界剥离目录前缀，返回 Git 风格的 `/` 相对路径。
///
/// 当 `candidate` 恰好等于 `base` 时返回 `Some("")`；不在目录内或含非 UTF-8 组件时返回 `None`。
pub(crate) fn relative_git_path(base: &Path, candidate: &Path) -> Option<String> {
    let base_norm = lexical_normalize(base);
    let cand_norm = lexical_normalize(candidate);
    let mut base_iter = base_norm.components();
    let mut cand_iter = cand_norm.components();

    for base_comp in &mut base_iter {
        let cand_comp = cand_iter.next()?;
        if !component_eq(base_comp, cand_comp) {
            return None;
        }
    }

    let mut rel_segments: Vec<&str> = Vec::new();
    for rest in cand_iter {
        match rest {
            Component::Normal(seg) => rel_segments.push(seg.to_str()?),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    Some(rel_segments.join("/"))
}

fn component_eq(left: Component<'_>, right: Component<'_>) -> bool {
    #[cfg(windows)]
    {
        left.as_os_str()
            .to_string_lossy()
            .eq_ignore_ascii_case(&right.as_os_str().to_string_lossy())
            || left.as_os_str().to_string_lossy().to_lowercase()
                == right.as_os_str().to_string_lossy().to_lowercase()
    }
    #[cfg(not(windows))]
    {
        left == right
    }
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
    relative_git_path(root, candidate).is_some()
}
