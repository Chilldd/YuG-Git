use std::path::{Path, PathBuf};

use crate::error::{CoreError, ErrorKind};

use super::executor::GitCli;
use super::worktree;
use super::{execute, execute_with_input, CommandOutput};

const LOCK_FILES: &[&str] = &["index.lock", "HEAD.lock", "packed-refs.lock"];

/// 检查常见 Git 写锁；发现锁时只报告，不删除也不覆盖锁文件。
pub(crate) fn find_lock_file(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<Option<PathBuf>, CoreError> {
    let git_dir = worktree::resolve_git_dir_with_operation(git, root, operation)?;
    for name in LOCK_FILES {
        let candidate = git_dir.join(name);
        if candidate.exists() {
            return Ok(Some(candidate));
        }
    }
    Ok(None)
}

pub(crate) fn locked_error(operation: &'static str, _root: &Path, lock_path: &Path) -> CoreError {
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

pub(crate) fn ensure_identity(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<(), CoreError> {
    let target = root.display().to_string();
    for variable in ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"] {
        let output = execute(git, root, &["var", variable], operation, &target)?;
        if !output.success {
            return Err(CoreError::new(
                ErrorKind::MissingIdentity,
                operation,
                target,
                "缺少 Git 提交身份，无法确定作者或提交者（user.name / user.email）",
                "在仓库或本机 Git 配置中设置 user.name 和 user.email 后重新生成预览并提交",
            )
            .with_stderr(&output.stderr));
        }
    }
    Ok(())
}

pub(crate) fn intent_add(
    git: &GitCli,
    root: &Path,
    paths: &[String],
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    let target = root.display().to_string();
    let mut args = vec!["--literal-pathspecs", "add", "--intent-to-add", "--"];
    args.extend(paths.iter().map(String::as_str));
    execute(git, root, &args, operation, &target)
}

pub(crate) fn remove_intent_entry(
    git: &GitCli,
    root: &Path,
    path: &str,
    operation: &'static str,
) -> Result<bool, CoreError> {
    let target = root.display().to_string();
    let output = execute(
        git,
        root,
        &[
            "--literal-pathspecs",
            "update-index",
            "--force-remove",
            "--",
            path,
        ],
        operation,
        &target,
    )?;
    Ok(output.success)
}

pub(crate) fn run_commit_only(
    git: &GitCli,
    root: &Path,
    message: &str,
    paths: &[String],
    amend: bool,
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    let target = root.display().to_string();
    let mut args = vec!["--literal-pathspecs", "commit"];
    if amend {
        args.push("--amend");
    }
    args.extend(["--only", "-F", "-"]);
    if !paths.is_empty() {
        args.push("--");
        args.extend(paths.iter().map(String::as_str));
    }
    execute_with_input(git, root, &args, message.as_bytes(), operation, &target)
}
