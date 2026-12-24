use std::fs;
use std::path::{Path, PathBuf};

use crate::error::{CoreError, ErrorKind};
use crate::paths::{canonicalize_existing, same_path};

use super::executor::GitCli;
use super::{execute, invalid_output, CommandOutput};

const LOCK_FILES: &[&str] = &["index.lock", "HEAD.lock", "packed-refs.lock"];
const REFTABLE_LOCK_FILE: &str = "reftable/tables.list.lock";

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

/// 在已知的 `git_dir` 中检查常见 Git 写锁，避免重复启动 `rev-parse`；发现锁时只报告，不删除也不覆盖。
pub(crate) fn find_lock_file_in_git_dir(git_dir: &Path) -> Option<PathBuf> {
    for name in LOCK_FILES {
        let candidate = git_dir.join(name);
        if candidate.exists() {
            return Some(candidate);
        }
    }
    None
}

/// 同时检查当前工作树的 `git_dir` 与仓库共享的 `git_common_dir` 中的常见 Git 写锁。
pub(crate) fn find_lock_file_in_context(ctx: &WorktreeContext) -> Option<PathBuf> {
    find_lock_file_in_dirs(&ctx.git_dir, &ctx.git_common_dir)
}

/// 按工作树元数据目录与公共元数据目录检查锁文件，覆盖 reftable 锁，供写前校验与监听退避共用。
pub(crate) fn find_lock_file_in_dirs(
    git_dir: &Path,
    git_common_dir: &Path,
) -> Option<PathBuf> {
    if let Some(lock) = find_lock_file_in_git_dir(git_dir) {
        return Some(lock);
    }
    if !same_path(git_dir, git_common_dir) {
        if let Some(lock) = find_lock_file_in_git_dir(git_common_dir) {
            return Some(lock);
        }
    }
    let reftable_lock = git_common_dir.join(REFTABLE_LOCK_FILE);
    if reftable_lock.exists() {
        return Some(reftable_lock);
    }
    None
}

/// 判断当前工作树或公共元数据目录是否存在任何 Git 锁文件。
pub(crate) fn has_git_lock_files(git_dir: &Path, git_common_dir: &Path) -> bool {
    find_lock_file_in_dirs(git_dir, git_common_dir).is_some()
}

/// 检查 Stash 写操作相关的所有锁文件：包含工作树与公共锁以及 `refs/stash.lock`。
pub(crate) fn find_stash_lock_file(ctx: &WorktreeContext) -> Option<PathBuf> {
    if let Some(lock) = find_lock_file_in_context(ctx) {
        return Some(lock);
    }
    let stash_lock = ctx.git_common_dir.join("refs").join("stash.lock");
    if stash_lock.exists() {
        return Some(stash_lock);
    }
    None
}

/// 通用 Git 锁冲突错误；提示等待其他操作结束后重试，不删除锁文件。
pub(crate) fn locked_error(operation: &'static str, lock_path: &Path) -> CoreError {
    CoreError::new(
        ErrorKind::GitLocked,
        operation,
        lock_path.display().to_string(),
        format!(
            "Git 锁文件存在，可能有其他 Git 操作正在进行：{}",
            lock_path.display()
        ),
        "等待其他 Git 操作结束后重试；确认没有进程使用后由用户自行处理锁文件，本操作不会删除锁文件",
    )
}

/// 提交专用的 Git 锁冲突错误，保留重新生成提交预览的提示。
pub(crate) fn locked_error_for_commit(operation: &'static str, lock_path: &Path) -> CoreError {
    CoreError::new(
        ErrorKind::GitLocked,
        operation,
        lock_path.display().to_string(),
        format!(
            "Git 锁文件存在，可能有其他 Git 操作正在进行：{}",
            lock_path.display()
        ),
        "等待其他 Git 操作结束后重新生成预览；确认没有进程使用后由用户自行处理锁文件，本操作不会删除锁文件",
    )
}

/// 写操作共用前置校验：解析工作树路径、执行调用方附加校验、拦截进行中操作与 Git 写锁。
pub(crate) fn validate_write_preflight(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
    target: impl Into<String>,
    ongoing_next_step: &'static str,
    extra: impl FnOnce(&WorktreeContext) -> Result<(), CoreError>,
) -> Result<WorktreeContext, CoreError> {
    let ctx = validate_and_resolve_paths(git, root, operation)?;
    validate_write_preflight_with_context(git, &ctx, operation, target, ongoing_next_step, extra)?;
    Ok(ctx)
}

/// 在已解析的工作树上下文上执行写前校验，供复用上下文的调用方避免重复解析路径。
pub(crate) fn validate_write_preflight_with_context(
    git: &GitCli,
    ctx: &WorktreeContext,
    operation: &'static str,
    target: impl Into<String>,
    ongoing_next_step: &'static str,
    extra: impl FnOnce(&WorktreeContext) -> Result<(), CoreError>,
) -> Result<(), CoreError> {
    extra(ctx)?;
    if let Some(op) = super::operations::detect_operation(git, &ctx.root, &ctx.git_dir) {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            operation,
            target.into(),
            format!(
                "仓库正在进行{}操作，暂不允许{}",
                op.display_name(),
                operation
            ),
            ongoing_next_step,
        ));
    }
    if let Some(lock_path) = find_lock_file_in_context(&ctx) {
        return Err(locked_error(operation, &lock_path));
    }
    Ok(())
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

const REPO_STATUS_FLAGS: [&str; 4] = [
    "--no-optional-locks",
    "rev-parse",
    "--is-inside-work-tree",
    "--is-bare-repository",
];

fn canonical_worktree_directory(
    path: &Path,
    operation: &'static str,
    access_label: &str,
    not_dir_reason: &str,
    next_step: &'static str,
) -> Result<PathBuf, CoreError> {
    let canonical = canonicalize_existing(path).map_err(|error| {
        CoreError::new(
            ErrorKind::RepositoryUnavailable,
            operation,
            path.display().to_string(),
            format!("无法访问{access_label}：{error}"),
            next_step,
        )
    })?;
    if !canonical.is_dir() {
        return Err(repository_unavailable(
            operation,
            &canonical,
            not_dir_reason,
        ));
    }
    Ok(canonical)
}

fn rev_parse_worktree(
    git: &GitCli,
    canonical: &Path,
    operation: &'static str,
    extra_args: &[&str],
    failure_label: &str,
) -> Result<CommandOutput, CoreError> {
    let target = canonical.display().to_string();
    let mut args: Vec<&str> = REPO_STATUS_FLAGS.to_vec();
    args.extend_from_slice(extra_args);
    let output = execute(git, canonical, &args, operation, &target)?;
    if !output.success {
        return match probe_repository(git, canonical, operation)? {
            RepoKind::Bare => Err(bare_unsupported(operation, canonical)),
            RepoKind::NotWorktree => Err(repository_unavailable(
                operation,
                canonical,
                "所选目录不在 Git 工作树中",
            )),
            RepoKind::Worktree => Err(CoreError::new(
                ErrorKind::GitCommandFailed,
                operation,
                target,
                format!("{failure_label}（{}）", output.exit_description()),
                "确认仓库状态后重试",
            )
            .with_stderr(&output.stderr)),
        };
    }
    Ok(output)
}

fn parse_rev_parse_lines<'a>(
    output: &'a CommandOutput,
    expected: usize,
    operation: &'static str,
    target: &str,
) -> Result<Vec<&'a str>, CoreError> {
    let text = std::str::from_utf8(&output.stdout)
        .map_err(|_| invalid_output(operation, target, "Git 返回的工作树路径不是有效的 UTF-8"))?;
    let lines: Vec<&str> = text
        .lines()
        .map(|line| line.strip_suffix('\r').unwrap_or(line))
        .collect();
    if lines.len() != expected {
        return Err(invalid_output(
            operation,
            target,
            "Git 返回的工作树路径行数不符合预期",
        ));
    }
    Ok(lines)
}

fn ensure_worktree_repo(
    lines: &[&str],
    operation: &'static str,
    canonical: &Path,
    target: &str,
) -> Result<(), CoreError> {
    match (lines[0], lines[1]) {
        ("true", "false") => Ok(()),
        ("false", "true") => Err(bare_unsupported(operation, canonical)),
        ("false", "false") => Err(repository_unavailable(
            operation,
            canonical,
            "所选目录不在 Git 工作树中",
        )),
        _ => Err(invalid_output(
            operation,
            target,
            "无法识别 Git 返回的仓库类型",
        )),
    }
}

fn canonical_discovered_worktree_root(
    raw: &str,
    operation: &'static str,
) -> Result<PathBuf, CoreError> {
    let root = canonicalize_existing(Path::new(raw)).map_err(|error| {
        repository_unavailable(
            operation,
            Path::new(raw),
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

/// 从任意目录（含仓库子目录）识别工作树根目录。
pub(crate) fn discover_worktree(git: &GitCli, folder: &Path) -> Result<PathBuf, CoreError> {
    discover_worktree_for(git, folder, "打开工作树")
}

fn discover_worktree_for(
    git: &GitCli,
    folder: &Path,
    operation: &'static str,
) -> Result<PathBuf, CoreError> {
    let canonical = canonical_worktree_directory(
        folder,
        operation,
        "所选目录",
        "所选路径不是目录",
        "确认目录存在且有读取权限，或重新选择目录",
    )?;
    let target = canonical.display().to_string();
    let output = rev_parse_worktree(
        git,
        &canonical,
        operation,
        &["--show-toplevel"],
        "读取工作树根目录失败",
    )?;
    let lines = parse_rev_parse_lines(&output, 3, operation, &target)?;
    ensure_worktree_repo(&lines, operation, &canonical, &target)?;
    let root_text = lines[2];
    if root_text.is_empty() {
        return Err(invalid_output(operation, &target, "Git 返回了空路径"));
    }
    canonical_discovered_worktree_root(root_text, operation)
}

/// 单个工作树及其关联 Git 元数据目录的规范化绝对路径。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct GitWorktreePaths {
    pub root: PathBuf,
    pub git_dir: PathBuf,
    pub git_common_dir: PathBuf,
}

/// 单次操作流程内复用的工作树上下文。
pub(crate) type WorktreeContext = GitWorktreePaths;

/// 确认记录的根目录仍是同一个工作树根目录，并单次解析工作树与 Git 元数据目录。
///
/// Git 会从子目录向上查找仓库；如果原仓库的元数据被移走，直接在该目录执行
/// Git 会读到父仓库。正常路径下仅执行 1 次 `git rev-parse`，失败时再回退探测以
/// 保持裸仓库与非工作树的精确错误分类。
pub(crate) fn validate_and_resolve_paths(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<GitWorktreePaths, CoreError> {
    if let Some(cached) = git.cached_worktree_paths(root) {
        if cached_paths_still_bound(&cached, root) {
            return Ok(cached);
        }
    }
    let resolved = resolve_paths_via_git(git, root, operation)?;
    git.cache_worktree_paths(root, &resolved);
    Ok(resolved)
}

fn resolve_paths_via_git(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<GitWorktreePaths, CoreError> {
    let canonical = canonical_worktree_directory(
        root,
        operation,
        "工作树目录",
        "工作树路径不是目录",
        "确认目录存在且有读取权限，或在仓库列表中重新定位",
    )?;
    let target = canonical.display().to_string();
    let output = rev_parse_worktree(
        git,
        &canonical,
        operation,
        &["--show-toplevel", "--absolute-git-dir", "--git-common-dir"],
        "读取工作树元数据路径失败",
    )?;
    let lines = parse_rev_parse_lines(&output, 5, operation, &target)?;
    ensure_worktree_repo(&lines, operation, &canonical, &target)?;
    let discovered = canonical_discovered_worktree_root(lines[2], operation)?;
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

    let git_dir = resolve_directory_path(&canonical, lines[3], operation, "仓库元数据目录")?;
    let git_common_dir =
        resolve_directory_path(&canonical, lines[4], operation, "仓库公共元数据目录")?;

    Ok(GitWorktreePaths {
        root: discovered,
        git_dir,
        git_common_dir,
    })
}

/// 复用缓存的上下文前，只通过文件系统确认根目录、`.git` 入口与元数据目录仍绑定到同一工作树；
/// 任何不一致都回退完整解析，以保持目录被移走或替换为父仓库时的精确错误分类。
pub(crate) fn reuse_or_validate_paths(
    git: &GitCli,
    cached: Option<&GitWorktreePaths>,
    root: &Path,
    operation: &'static str,
) -> Result<GitWorktreePaths, CoreError> {
    if let Some(cached) = cached {
        if cached_paths_still_bound(cached, root) {
            return Ok(cached.clone());
        }
    }
    validate_and_resolve_paths(git, root, operation)
}

fn cached_paths_still_bound(paths: &GitWorktreePaths, root: &Path) -> bool {
    let Ok(canonical) = canonicalize_existing(root) else {
        return false;
    };
    if !canonical.is_dir() || !same_path(&canonical, &paths.root) {
        return false;
    }
    if !paths.git_dir.is_dir()
        || !paths.git_common_dir.is_dir()
        || !paths.git_dir.join("HEAD").is_file()
        || !paths.git_common_dir.join("objects").is_dir()
    {
        return false;
    }
    if !dot_git_points_to(&paths.root, &paths.git_dir) {
        return false;
    }
    if !same_path(&paths.git_dir, &paths.git_common_dir) {
        let Some(common_dir) = read_first_trimmed_line(&paths.git_dir.join("commondir")) else {
            return false;
        };
        let resolved = resolve_git_metadata_path(&paths.git_dir, &common_dir);
        match canonicalize_existing(&resolved) {
            Ok(actual) if same_path(&actual, &paths.git_common_dir) => {}
            _ => return false,
        }
    }
    true
}

fn dot_git_points_to(root: &Path, expected_git_dir: &Path) -> bool {
    let dot_git = root.join(".git");
    let Ok(metadata) = fs::metadata(&dot_git) else {
        return false;
    };
    if metadata.is_dir() {
        return canonicalize_existing(&dot_git)
            .is_ok_and(|actual| same_path(&actual, expected_git_dir));
    }
    if !metadata.is_file() {
        return false;
    }
    let Some(pointer) = read_git_dir_pointer(&dot_git) else {
        return false;
    };
    let resolved = resolve_git_metadata_path(root, &pointer);
    canonicalize_existing(&resolved).is_ok_and(|actual| same_path(&actual, expected_git_dir))
}

fn read_first_trimmed_line(path: &Path) -> Option<String> {
    let content = fs::read_to_string(path).ok()?;
    let line = content.lines().next()?.trim();
    (!line.is_empty()).then(|| line.to_owned())
}

fn read_git_dir_pointer(path: &Path) -> Option<String> {
    let line = read_first_trimmed_line(path)?;
    let pointer = line.strip_prefix("gitdir:")?.trim();
    (!pointer.is_empty()).then(|| pointer.to_owned())
}

fn resolve_git_metadata_path(base: &Path, pointer: &str) -> PathBuf {
    let path = Path::new(pointer);
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        base.join(path)
    }
}

fn resolve_directory_path(
    base: &Path,
    raw: &str,
    operation: &'static str,
    label: &str,
) -> Result<PathBuf, CoreError> {
    if raw.is_empty() {
        return Err(invalid_output(
            operation,
            &base.display().to_string(),
            format!("Git 返回了空的{label}路径"),
        ));
    }
    let path = Path::new(raw);
    let joined = if path.is_relative() {
        base.join(path)
    } else {
        path.to_path_buf()
    };
    let canonical = canonicalize_existing(&joined).map_err(|error| {
        repository_unavailable(operation, base, format!("{label}不可访问：{error}"))
    })?;
    if !canonical.is_dir() {
        return Err(repository_unavailable(
            operation,
            base,
            format!("{label}不存在"),
        ));
    }
    Ok(canonical)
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
    validate_and_resolve_paths(git, root, operation).map(|paths| paths.root)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn lock_detection_covers_worktree_common_and_reftable_locks() {
        let dir = tempfile::tempdir().expect("tempdir");
        let worktree_git = dir.path().join("worktree-git");
        let common = dir.path().join("common-git");
        fs::create_dir_all(&worktree_git).expect("create worktree git dir");
        fs::create_dir_all(common.join("reftable")).expect("create reftable dir");

        assert!(!has_git_lock_files(&worktree_git, &common));

        let index_lock = worktree_git.join("index.lock");
        fs::write(&index_lock, b"").expect("create index.lock");
        assert_eq!(
            find_lock_file_in_dirs(&worktree_git, &common),
            Some(index_lock.clone())
        );
        fs::remove_file(&index_lock).expect("remove index.lock");

        let reftable_lock = common.join("reftable").join("tables.list.lock");
        fs::write(&reftable_lock, b"").expect("create reftable lock");
        assert_eq!(
            find_lock_file_in_dirs(&worktree_git, &common),
            Some(reftable_lock)
        );
        assert!(has_git_lock_files(&worktree_git, &common));
    }
}
