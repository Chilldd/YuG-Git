use std::ffi::OsString;
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};

const MAX_SYMLINK_RESOLVE_DEPTH: usize = 32;

/// Git 相对路径校验失败的结构化原因，由调用方按场景映射为各自错误文案。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum GitRelativePathError {
    Empty,
    Nul,
    TrailingSlash,
    NotRelative,
    UnsafeSegment,
}

impl GitRelativePathError {
    /// 提交快照路径校验使用的细粒度提示。
    pub(crate) fn snapshot_reason(self) -> &'static str {
        match self {
            Self::Empty => "未指定文件路径",
            Self::Nul => "文件路径包含 NUL 字符",
            Self::TrailingSlash => "路径是目录或不是普通文件",
            Self::NotRelative => "路径不是工作树相对路径",
            Self::UnsafeSegment => "路径包含越界或非法的目录部分",
        }
    }
}

/// 校验 Git 相对路径，统一拒绝反斜杠、盘符前缀、绝对路径、空路径段与越界片段。
pub(crate) fn validate_git_relative_path(path: &str) -> Result<(), GitRelativePathError> {
    if path.is_empty() {
        return Err(GitRelativePathError::Empty);
    }
    if path.contains('\0') {
        return Err(GitRelativePathError::Nul);
    }
    if path.ends_with('/') {
        return Err(GitRelativePathError::TrailingSlash);
    }
    if path.starts_with('/')
        || path.starts_with('\\')
        || path.contains('\\')
        || has_drive_prefix(path)
    {
        return Err(GitRelativePathError::NotRelative);
    }
    if path
        .split('/')
        .any(|segment| segment.is_empty() || segment == "." || segment == "..")
    {
        return Err(GitRelativePathError::UnsafeSegment);
    }
    Ok(())
}

fn has_drive_prefix(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

/// 规范化已存在的路径，并去掉 Windows 扩展长度前缀，便于展示和持久化。
pub(crate) fn canonicalize_existing(path: &Path) -> io::Result<PathBuf> {
    let canonical = fs::canonicalize(path)?;
    Ok(strip_verbatim_prefix(canonical))
}

/// 规范化可能尚不存在的路径：逐段解析最近已存在的祖先目录（含符号链接、NTFS 联接及符号链接后的 `..`），
/// 并在其后拼接剩余尚不存在的相对路径组件。
pub(crate) fn canonicalize_with_existing_ancestor(path: &Path) -> io::Result<PathBuf> {
    canonicalize_with_existing_ancestor_depth(path, 0)
}

fn canonicalize_with_existing_ancestor_depth(path: &Path, depth: usize) -> io::Result<PathBuf> {
    if depth > MAX_SYMLINK_RESOLVE_DEPTH {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "符号链接层级过深或存在循环",
        ));
    }

    if let Ok(canonical) = canonicalize_existing(path) {
        return Ok(canonical);
    }

    let stripped = strip_verbatim_prefix(path.to_path_buf());
    let mut resolved = PathBuf::new();
    let mut missing_tail: Vec<OsString> = Vec::new();

    for component in stripped.components() {
        match component {
            Component::Prefix(prefix) => resolved.push(prefix.as_os_str()),
            Component::RootDir => resolved.push(component.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                if missing_tail.pop().is_none() {
                    resolved.push(Component::ParentDir);
                    resolved = match canonicalize_existing(&resolved) {
                        Ok(canon) => canon,
                        Err(error) if error.kind() == io::ErrorKind::NotFound => {
                            let lex = lexical_normalize(&resolved);
                            canonicalize_existing(&lex).unwrap_or(lex)
                        }
                        Err(error) => return Err(error),
                    };
                }
            }
            Component::Normal(segment) => {
                if !missing_tail.is_empty() {
                    missing_tail.push(segment.to_os_string());
                    continue;
                }
                let next = resolved.join(segment);
                match canonicalize_existing(&next) {
                    Ok(canon) => resolved = canon,
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {
                        match fs::symlink_metadata(&next) {
                            Ok(meta) if meta.file_type().is_symlink() => {
                                let link_target = fs::read_link(&next)?;
                                let target_abs = if link_target.is_absolute() {
                                    link_target
                                } else {
                                    resolved.join(link_target)
                                };
                                resolved = canonicalize_with_existing_ancestor_depth(
                                    &target_abs,
                                    depth + 1,
                                )?;
                            }
                            Ok(_) | Err(_) => {
                                missing_tail.push(segment.to_os_string());
                            }
                        }
                    }
                    Err(error) => return Err(error),
                }
            }
        }
    }

    for segment in missing_tail {
        resolved.push(segment);
    }
    Ok(strip_verbatim_prefix(resolved))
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonicalize_with_existing_ancestor_resolves_nonexistent_children_and_parent_dots() {
        let dir = tempfile::tempdir().expect("tempdir");
        let base = canonicalize_existing(dir.path()).expect("canonicalize tempdir");
        let sub = base.join("existing");
        fs::create_dir_all(&sub).expect("create sub");

        let resolved = canonicalize_with_existing_ancestor(&sub.join("missing/nested/../leaf"))
            .expect("resolve nonexistent nested path");
        assert_eq!(resolved, sub.join("missing").join("leaf"));
    }

    #[test]
    fn validate_git_relative_path_rejects_cross_platform_unsafe_forms() {
        validate_git_relative_path("src/app/state.ts").expect("safe relative path");
        assert_eq!(
            validate_git_relative_path(""),
            Err(GitRelativePathError::Empty)
        );
        assert_eq!(
            validate_git_relative_path("a\0b.txt"),
            Err(GitRelativePathError::Nul)
        );
        assert_eq!(
            validate_git_relative_path("dir/"),
            Err(GitRelativePathError::TrailingSlash)
        );
        for path in ["/etc/passwd", "\\server\\share", "a\\b.txt", "C:/repo/a.txt", "c:relative"] {
            assert_eq!(
                validate_git_relative_path(path),
                Err(GitRelativePathError::NotRelative),
                "{path}"
            );
        }
        for path in ["a//b.txt", "./a.txt", "a/./b.txt", "a/../b.txt", "../outside.txt"] {
            assert_eq!(
                validate_git_relative_path(path),
                Err(GitRelativePathError::UnsafeSegment),
                "{path}"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn canonicalize_with_existing_ancestor_resolves_symlinked_and_dangling_parents() {
        use std::os::unix::fs::symlink;

        let dir = tempfile::tempdir().expect("tempdir");
        let base = canonicalize_existing(dir.path()).expect("canonicalize tempdir");
        let target = base.join("real").join("inner");
        fs::create_dir_all(&target).expect("create target");

        let link = base.join("link-to-inner");
        symlink(&target, &link).expect("create symlink");

        let resolved = canonicalize_with_existing_ancestor(&link.join("future/wt"))
            .expect("resolve through symlink");
        assert_eq!(resolved, target.join("future").join("wt"));

        let escaped = canonicalize_with_existing_ancestor(&link.join("../sibling"))
            .expect("resolve parent traversal after symlink");
        assert_eq!(escaped, base.join("real").join("sibling"));

        let dangling = base.join("dangling-link");
        symlink(target.join("not-yet"), &dangling).expect("create dangling symlink");
        let resolved_dangling = canonicalize_with_existing_ancestor(&dangling.join("wt"))
            .expect("resolve through dangling symlink");
        assert_eq!(resolved_dangling, target.join("not-yet").join("wt"));
    }
}
