use std::path::{Path, PathBuf};

use crate::error::{CoreError, ErrorKind};
use crate::paths::{canonicalize_existing, same_path};

use super::executor::GitCli;
use super::{execute, invalid_output, run_in_worktree};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RepoKind {
    Worktree,
    Bare,
    NotWorktree,
}

pub(crate) fn bare_unsupported(operation: &'static str, dir: &Path) -> CoreError {
    CoreError::new(
        ErrorKind::BareRepositoryUnsupported,
        operation,
        dir.display().to_string(),
        "裸仓库没有工作目录，本期暂不支持",
        "请选择包含工作目录的普通仓库或关联工作树",
    )
}

pub(crate) fn repository_unavailable(
    operation: &'static str,
    dir: &Path,
    reason: impl Into<String>,
) -> CoreError {
    CoreError::new(
        ErrorKind::RepositoryUnavailable,
        operation,
        dir.display().to_string(),
        reason,
        "确认目录存在且仍是 Git 工作树，或在仓库列表中重新定位",
    )
}

pub(crate) fn probe_repository(
    git: &GitCli,
    dir: &Path,
    operation: &'static str,
) -> Result<RepoKind, CoreError> {
    let target = dir.display().to_string();
    let output = execute(
        git,
        dir,
        &[
            "--no-optional-locks",
            "rev-parse",
            "--is-inside-work-tree",
            "--is-bare-repository",
        ],
        operation,
        &target,
    )?;
    if !output.success {
        return Ok(RepoKind::NotWorktree);
    }
    let text = std::str::from_utf8(&output.stdout)
        .map_err(|_| invalid_output(operation, &target, "仓库探测输出不是有效的 UTF-8"))?;
    let mut lines = text.lines();
    match (lines.next(), lines.next()) {
        (Some("true"), Some("false")) => Ok(RepoKind::Worktree),
        (Some("false"), Some("true")) => Ok(RepoKind::Bare),
        (Some("false"), Some("false")) => Ok(RepoKind::NotWorktree),
        _ => Err(invalid_output(
            operation,
            &target,
            "无法识别 Git 返回的仓库类型",
        )),
    }
}

/// 从任意目录（含仓库子目录）识别工作树根目录。
pub(crate) fn discover_worktree(git: &GitCli, folder: &Path) -> Result<PathBuf, CoreError> {
    discover_worktree_for(git, folder, "打开工作树")
}

fn discover_worktree_for(
    git: &GitCli,
    folder: &Path,
    operation: &'static str,
) -> Result<PathBuf, CoreError> {
    let canonical = canonicalize_existing(folder).map_err(|error| {
        CoreError::new(
            ErrorKind::RepositoryUnavailable,
            operation,
            folder.display().to_string(),
            format!("无法访问所选目录：{error}"),
            "确认目录存在且有读取权限，或重新选择目录",
        )
    })?;
    if !canonical.is_dir() {
        return Err(repository_unavailable(
            operation,
            &canonical,
            "所选路径不是目录",
        ));
    }

    match probe_repository(git, &canonical, operation)? {
        RepoKind::Bare => return Err(bare_unsupported(operation, &canonical)),
        RepoKind::NotWorktree => {
            return Err(repository_unavailable(
                operation,
                &canonical,
                "所选目录不在 Git 工作树中",
            ));
        }
        RepoKind::Worktree => {}
    }

    let target = canonical.display().to_string();
    let output = execute(
        git,
        &canonical,
        &["--no-optional-locks", "rev-parse", "--show-toplevel"],
        operation,
        &target,
    )?;
    if !output.success {
        return Err(CoreError::new(
            ErrorKind::GitCommandFailed,
            operation,
            target,
            format!("读取工作树根目录失败（{}）", output.exit_description()),
            "确认仓库状态后重试",
        )
        .with_stderr(&output.stderr));
    }
    let root_text = decode_path_line(&output.stdout, operation, &target)?;
    let root = canonicalize_existing(Path::new(&root_text)).map_err(|error| {
        repository_unavailable(
            operation,
            Path::new(&root_text),
            format!("无法访问 Git 返回的工作树根目录：{error}"),
        )
    })?;
    if !root.is_dir() {
        return Err(repository_unavailable(
            operation,
            &root,
            "Git 返回的工作树根目录不是目录",
        ));
    }
    Ok(root)
}

/// 确认记录的根目录仍是同一个工作树根目录。
///
/// Git 会从子目录向上查找仓库；如果原仓库的元数据被移走，直接在该目录执行
/// Git 会读到父仓库。所有绑定工作树的读取入口都先经过这里，避免把父仓库
/// 的状态误当成本工作树的状态。
pub(crate) fn validate_worktree_root(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<PathBuf, CoreError> {
    let canonical = canonicalize_existing(root).map_err(|error| {
        CoreError::new(
            ErrorKind::RepositoryUnavailable,
            operation,
            root.display().to_string(),
            format!("无法访问工作树目录：{error}"),
            "确认目录存在且有读取权限，或在仓库列表中重新定位",
        )
    })?;
    if !canonical.is_dir() {
        return Err(repository_unavailable(
            operation,
            &canonical,
            "工作树路径不是目录",
        ));
    }
    let discovered = discover_worktree_for(git, &canonical, operation)?;
    if !same_path(&discovered, &canonical) {
        return Err(CoreError::new(
            ErrorKind::RepositoryUnavailable,
            operation,
            canonical.display().to_string(),
            format!(
                "目录当前属于另一个工作树（{}），已不对应原来的工作树根目录",
                discovered.display()
            ),
            "请在仓库列表中重新定位该仓库，选择当前的工作树目录",
        ));
    }
    Ok(discovered)
}

pub(crate) fn resolve_git_dir(git: &GitCli, root: &Path) -> Result<PathBuf, CoreError> {
    resolve_git_dir_with_operation(git, root, "读取仓库元数据目录")
}

pub(crate) fn resolve_git_dir_with_operation(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<PathBuf, CoreError> {
    let output = run_in_worktree(
        git,
        root,
        &["--no-optional-locks", "rev-parse", "--absolute-git-dir"],
        operation,
    )?;
    let target = root.display().to_string();
    let git_dir_text = decode_path_line(&output.stdout, operation, &target)?;
    let git_dir = PathBuf::from(git_dir_text);
    if !git_dir.is_dir() {
        return Err(repository_unavailable(
            operation,
            root,
            "仓库元数据目录不存在",
        ));
    }
    Ok(git_dir)
}

fn decode_path_line(
    bytes: &[u8],
    operation: &'static str,
    target: &str,
) -> Result<String, CoreError> {
    let text = std::str::from_utf8(bytes)
        .map_err(|_| invalid_output(operation, target, "Git 返回的路径不是有效的 UTF-8"))?;
    let trimmed = text.strip_suffix('\n').unwrap_or(text);
    let trimmed = trimmed.strip_suffix('\r').unwrap_or(trimmed);
    if trimmed.is_empty() {
        return Err(invalid_output(operation, target, "Git 返回了空路径"));
    }
    Ok(trimmed.to_owned())
}
