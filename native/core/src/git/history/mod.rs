use std::path::Path;

use crate::error::{CoreError, ErrorKind};

use super::executor::GitCli;
use super::refs_fast;
use super::status::validate_oid;
use super::worktree::WorktreeContext;
use super::{execute, invalid_output, run_in_worktree};

use super::history_parse::{parse_name_status_output, parse_refs_output};
pub(crate) use super::history_parse::{
    ParsedCommit, ParsedCommitFile, ParsedCommitStatus, ParsedRefs,
};

mod log;
mod rev_list;

pub(crate) use log::{
    read_all_branches_commits_window, read_commits_by_oids, read_commits_window,
    read_single_commit, read_single_commit_with_first_parent_files, search_history_oids,
};
pub(crate) use rev_list::{read_all_branches_topo_commit_ids, read_topo_commit_ids};

/// 校验完整提交 ID 指向仓库中的提交对象，拒绝标签、树、二进制对象或不存在的 ID。
pub(crate) fn ensure_commit(
    git: &GitCli,
    root: &Path,
    commit_id: &str,
    operation: &'static str,
) -> Result<(), CoreError> {
    let output = execute(
        git,
        root,
        &["--no-optional-locks", "cat-file", "-t", commit_id],
        operation,
        commit_id,
    )?;
    if !output.success {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            operation,
            commit_id,
            "指定的提交不存在或无法读取",
            "使用历史列表返回的完整提交 ID 重新查询",
        )
        .with_stderr(&output.stderr));
    }
    let kind = std::str::from_utf8(&output.stdout)
        .map_err(|_| invalid_output(operation, commit_id, "对象类型输出不是有效的 UTF-8"))?;
    if kind.trim() != "commit" {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            operation,
            commit_id,
            "指定的对象不是提交",
            "使用历史列表返回的完整提交 ID 重新查询",
        ));
    }
    Ok(())
}

/// 在已知工作树上下文下读取当前 HEAD 提交，优先走 files 后端直读。
pub(crate) fn resolve_head_commit_in_context(
    git: &GitCli,
    ctx: &WorktreeContext,
    operation: &'static str,
) -> Result<Option<String>, CoreError> {
    if git.allows_direct_git_fast_path() {
        if let Some(resolved) = refs_fast::resolve_head_commit(&ctx.git_dir, &ctx.git_common_dir) {
            return Ok(resolved);
        }
    }
    resolve_head_commit(git, &ctx.root, operation)
}

/// 读取当前 HEAD 指向的提交；尚无提交的分支返回 `None`。
pub(crate) fn resolve_head_commit(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<Option<String>, CoreError> {
    let target = root.display().to_string();
    let head = execute(
        git,
        root,
        &[
            "--no-optional-locks",
            "rev-parse",
            "--verify",
            "--quiet",
            "HEAD",
        ],
        operation,
        &target,
    )?;
    if head.success {
        let commit_id = decode_line(&head.stdout, operation, &target)?;
        validate_oid(&commit_id, "HEAD 提交 ID")
            .map_err(|error| invalid_output(operation, &target, error.message))?;
        return Ok(Some(commit_id));
    }

    let symbolic = execute(
        git,
        root,
        &["--no-optional-locks", "symbolic-ref", "--quiet", "HEAD"],
        operation,
        &target,
    )?;
    if !symbolic.success {
        return Err(CoreError::new(
            ErrorKind::RepositoryUnavailable,
            operation,
            target,
            "无法解析当前 HEAD 指向的提交",
            "确认仓库状态完整后在仓库列表中重新定位",
        )
        .with_stderr(&head.stderr));
    }
    let branch_ref = decode_line(&symbolic.stdout, operation, &target)?;
    if !branch_ref.starts_with("refs/heads/") || branch_ref.len() <= "refs/heads/".len() {
        return Err(invalid_output(
            operation,
            &target,
            "HEAD 指向了无效的分支引用",
        ));
    }
    let exists = execute(
        git,
        root,
        &[
            "--no-optional-locks",
            "show-ref",
            "--verify",
            "--quiet",
            &branch_ref,
        ],
        operation,
        &target,
    )?;
    if exists.success {
        return Err(CoreError::new(
            ErrorKind::RepositoryUnavailable,
            operation,
            target,
            format!("分支引用 {branch_ref} 存在但无法读取其提交"),
            "确认仓库对象完整后在仓库列表中重新定位",
        )
        .with_stderr(&head.stderr));
    }
    if exists.exit_code == Some(1) {
        return Ok(None);
    }
    Err(CoreError::new(
        ErrorKind::GitCommandFailed,
        operation,
        target,
        format!("读取分支引用失败（{}）", exists.exit_description()),
        "查看诊断信息并确认仓库状态后重试",
    )
    .with_stderr(&exists.stderr))
}

pub(crate) fn read_refs_in_context(
    git: &GitCli,
    ctx: &WorktreeContext,
    operation: &'static str,
) -> Result<ParsedRefs, CoreError> {
    if git.allows_direct_git_fast_path() {
        if let Some(fast) = refs_fast::read_refs(&ctx.git_dir, &ctx.git_common_dir) {
            return Ok(fast);
        }
    }
    read_refs(git, &ctx.root, operation)
}

pub(crate) fn read_refs(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<ParsedRefs, CoreError> {
    let target = root.display().to_string();
    let output = run_in_worktree(
        git,
        root,
        &[
            "--no-optional-locks",
            "for-each-ref",
            "--sort=refname",
            "--format=%(refname)%00%(objecttype)%00%(objectname)%00%(*objecttype)%00%(*objectname)",
            "refs/heads",
            "refs/tags",
        ],
        operation,
    )?;
    parse_refs_output(&output.stdout)
        .map_err(|error| invalid_output(operation, &target, error.message))
}

pub(crate) fn read_changed_files(
    git: &GitCli,
    root: &Path,
    base_oid: &str,
    commit_oid: &str,
    operation: &'static str,
) -> Result<Vec<ParsedCommitFile>, CoreError> {
    let target = root.display().to_string();
    let output = run_in_worktree(
        git,
        root,
        &[
            "-c",
            "core.quotePath=false",
            "--no-optional-locks",
            "--literal-pathspecs",
            "diff",
            "--name-status",
            "-z",
            "--find-renames",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            base_oid,
            commit_oid,
            "--",
        ],
        operation,
    )?;
    parse_name_status_output(&output.stdout)
        .map_err(|error| invalid_output(operation, &target, error.message))
}

fn decode_line(bytes: &[u8], operation: &'static str, target: &str) -> Result<String, CoreError> {
    let text = std::str::from_utf8(bytes)
        .map_err(|_| invalid_output(operation, target, "Git 返回的提交 ID 不是有效的 UTF-8"))?;
    let trimmed = text.strip_suffix('\n').unwrap_or(text);
    let trimmed = trimmed.strip_suffix('\r').unwrap_or(trimmed);
    if trimmed.is_empty() {
        return Err(invalid_output(operation, target, "Git 返回了空提交 ID"));
    }
    Ok(trimmed.to_owned())
}
