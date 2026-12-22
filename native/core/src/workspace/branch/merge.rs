use std::path::Path;

use crate::error::{CoreError, ErrorKind};
use crate::git::branches;
use crate::git::operations::{self, ParsedOperation};
use crate::git::remote as git_remote;
use crate::git::worktree::WorktreeContext;
use crate::git::worktree_manage;
use crate::git::GitCli;

use super::super::model::{AbortMergeResult, BranchOpRefresh, MergeBranchResult, OngoingOperation};
use super::super::overview;
use super::super::write_locks::ActiveWriteGuard;
use super::classify::{classify_merge_failure, classify_target_fetch_failure};
use super::{
    preflight, refresh_overview, require_normal_current_branch, OP_ABORT_MERGE, OP_MERGE,
    OP_UPDATE_AND_MERGE,
};

pub(crate) fn merge_branch(
    git: &GitCli,
    ctx: &WorktreeContext,
    branch: &str,
    write_guard: &ActiveWriteGuard,
) -> Result<MergeBranchResult, CoreError> {
    if branch.trim().is_empty() {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_MERGE,
            branch,
            "未指定要合并的目标分支",
            "请选择一个本地分支后再合并",
        ));
    }
    let status = preflight(git, ctx, OP_MERGE)?;
    let current_branch = require_normal_current_branch(&status.head, &ctx.root, OP_MERGE)?;
    if current_branch == branch {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_MERGE,
            branch,
            format!("不能将当前分支 {branch} 合并到自身"),
            "请选择其他本地分支进行合并",
        ));
    }

    if branches::resolve_local_branch_commit(git, &ctx.root, branch, OP_MERGE)?.is_none() {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_MERGE,
            branch,
            format!("本地分支 {branch} 不存在"),
            "请刷新分支列表后重新选择",
        ));
    }

    execute_merge(
        git,
        ctx,
        &current_branch,
        branch,
        false,
        OP_MERGE,
        write_guard,
    )
}

pub(crate) fn update_and_merge_branch(
    git: &GitCli,
    ctx: &WorktreeContext,
    branch: &str,
    write_guard: &ActiveWriteGuard,
) -> Result<MergeBranchResult, CoreError> {
    if branch.trim().is_empty() {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_UPDATE_AND_MERGE,
            branch,
            "未指定要更新并合入的目标分支",
            "请选择一个本地分支后再执行",
        ));
    }
    let status = preflight(git, ctx, OP_UPDATE_AND_MERGE)?;
    let current_branch =
        require_normal_current_branch(&status.head, &ctx.root, OP_UPDATE_AND_MERGE)?;
    if current_branch == branch {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_UPDATE_AND_MERGE,
            branch,
            format!("不能对当前所在分支 {branch} 执行“更新并合入”"),
            "如需更新当前分支请直接使用拉取，或选择其他分支合入当前分支",
        ));
    }

    let Some(before_target_commit) =
        branches::resolve_local_branch_commit(git, &ctx.root, branch, OP_UPDATE_AND_MERGE)?
    else {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_UPDATE_AND_MERGE,
            branch,
            format!("本地分支 {branch} 不存在"),
            "请刷新分支列表后重新选择",
        ));
    };

    let (remote, remote_ref) =
        resolve_target_upstream(git, &ctx.root, branch, OP_UPDATE_AND_MERGE)?;

    let fetch_output =
        git_remote::run_fetch_ref(git, &ctx.root, &remote, &remote_ref, OP_UPDATE_AND_MERGE)?;
    if !fetch_output.success {
        return Err(classify_target_fetch_failure(
            ctx,
            &remote,
            branch,
            &fetch_output,
        ));
    }

    let fetched_commit = branches::resolve_fetch_head_commit(git, &ctx.root, OP_UPDATE_AND_MERGE)?;
    let merge_base = branches::resolve_merge_base_commit(
        git,
        &ctx.root,
        &before_target_commit,
        &fetched_commit,
        OP_UPDATE_AND_MERGE,
    )?;
    let updated_target = if fetched_commit == before_target_commit
        || merge_base.as_deref() == Some(fetched_commit.as_str())
    {
        // 本地目标分支与远端一致或严格超前时，直接保留本地提交并执行合并。
        false
    } else if merge_base.as_deref() == Some(before_target_commit.as_str()) {
        let worktrees = worktree_manage::list_worktrees(git, &ctx.root, OP_UPDATE_AND_MERGE)?;
        if worktrees
            .iter()
            .any(|entry| !entry.bare && entry.branch.as_deref() == Some(branch))
        {
            return Err(CoreError::new(
                ErrorKind::GitCommandFailed,
                OP_UPDATE_AND_MERGE,
                branch,
                format!("目标分支 {branch} 正被其他工作树检出，无法直接更新其本地引用"),
                "请先在对应工作树中更新该分支，或直接执行普通合并",
            ));
        }
        let update_output = branches::update_local_branch_ref(
            git,
            &ctx.root,
            branch,
            &fetched_commit,
            &before_target_commit,
            OP_UPDATE_AND_MERGE,
        )?;
        if !update_output.success {
            return Err(classify_target_fetch_failure(
                ctx,
                &remote,
                branch,
                &update_output,
            ));
        }
        true
    } else {
        let diagnostics = format!(
            "local refs/heads/{branch}={before_target_commit}\nremote {remote} {remote_ref}={fetched_commit}\n"
        );
        return Err(CoreError::new(
            ErrorKind::GitCommandFailed,
            OP_UPDATE_AND_MERGE,
            branch,
            format!("目标分支 {branch} 与远端已分叉，无法仅快进更新，已中止操作"),
            "未修改当前分支，请先处理目标分支与远端的分叉后再合并",
        )
        .with_stderr(diagnostics.as_bytes()));
    };

    execute_merge(
        git,
        ctx,
        &current_branch,
        branch,
        updated_target,
        OP_UPDATE_AND_MERGE,
        write_guard,
    )
}

fn resolve_target_upstream(
    git: &GitCli,
    root: &Path,
    branch: &str,
    operation: &'static str,
) -> Result<(String, String), CoreError> {
    let (configured_remote, configured_merge) =
        branches::read_branch_tracking_config(git, root, branch, operation)?;

    if let (Some(remote), Some(merge)) = (configured_remote, configured_merge) {
        git_remote::validate_remote_name(&remote, operation, branch)?;
        let remote_ref = if merge.starts_with("refs/") {
            merge
        } else {
            format!("refs/heads/{merge}")
        };
        return Ok((remote, remote_ref));
    }

    let remotes = git_remote::list_remotes(git, root, operation)?;
    if remotes.is_empty() {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            operation,
            branch,
            format!("当前仓库尚未配置远端地址，无法更新分支 {branch}"),
            "请先为仓库添加远端地址并为目标分支设置上游跟踪后再试",
        ));
    }

    let hint_remote = if remotes.iter().any(|item| item == "origin") {
        "origin".to_owned()
    } else if remotes.len() == 1 {
        remotes[0].clone()
    } else {
        remotes.join("、")
    };
    Err(CoreError::new(
        ErrorKind::InvalidRequest,
        operation,
        branch,
        format!("目标分支 {branch} 未配置上游跟踪分支，无法自动从远端更新"),
        format!(
            "请先为分支 {branch} 配置上游跟踪（如 {hint_remote}/{branch}），或直接执行普通合并"
        ),
    ))
}

fn execute_merge(
    git: &GitCli,
    ctx: &WorktreeContext,
    current_branch: &str,
    target_branch: &str,
    updated_target: bool,
    operation: &'static str,
    write_guard: &ActiveWriteGuard,
) -> Result<MergeBranchResult, CoreError> {
    let output = branches::run_merge(git, &ctx.root, target_branch, operation)?;
    if output.success {
        let (already_up_to_date, fast_forward) = parse_merge_status(&output.stdout, &output.stderr);
        let refresh = refresh_overview(git, ctx, write_guard);
        return Ok(MergeBranchResult {
            target_branch: target_branch.to_owned(),
            current_branch: current_branch.to_owned(),
            conflicted: false,
            conflicted_paths: Vec::new(),
            already_up_to_date,
            fast_forward,
            updated_target,
            refresh,
        });
    }

    let in_merge_state =
        operations::detect_operation(git, &ctx.root, &ctx.git_dir) == Some(ParsedOperation::Merge);
    let write_snapshot = write_guard.current_seq();
    let refreshed = overview::read_overview_with_context(git, ctx);
    let has_unmerged = refreshed
        .as_ref()
        .map(|ov| {
            ov.operation == Some(OngoingOperation::Merge)
                || ov.files.iter().any(|file| file.is_unmerged())
        })
        .unwrap_or(false);

    if in_merge_state || has_unmerged {
        let (conflicted_paths, refresh) = match refreshed {
            Ok(ov) => {
                write_guard.mark_consumed(write_snapshot);
                let paths = ov
                    .files
                    .iter()
                    .filter(|file| file.is_unmerged())
                    .map(|file| file.path.clone())
                    .collect();
                (paths, BranchOpRefresh::Refreshed(ov))
            }
            Err(err) => (Vec::new(), BranchOpRefresh::Failed(err)),
        };
        return Ok(MergeBranchResult {
            target_branch: target_branch.to_owned(),
            current_branch: current_branch.to_owned(),
            conflicted: true,
            conflicted_paths,
            already_up_to_date: false,
            fast_forward: false,
            updated_target,
            refresh,
        });
    }

    Err(classify_merge_failure(
        ctx,
        target_branch,
        operation,
        &output,
    ))
}

fn parse_merge_status(stdout: &[u8], stderr: &[u8]) -> (bool, bool) {
    let mut already_up_to_date = false;
    let mut fast_forward = false;
    for stream in [stdout, stderr] {
        for line in String::from_utf8_lossy(stream).lines() {
            let status = line.trim_end();
            if status.eq_ignore_ascii_case("already up to date.")
                || status.eq_ignore_ascii_case("already up-to-date.")
            {
                already_up_to_date = true;
            } else if status.eq_ignore_ascii_case("fast-forward") {
                fast_forward = true;
            }
        }
    }
    (already_up_to_date, fast_forward)
}

pub(crate) fn abort_merge(
    git: &GitCli,
    ctx: &WorktreeContext,
    write_guard: &ActiveWriteGuard,
) -> Result<AbortMergeResult, CoreError> {
    let target = ctx.root.display().to_string();
    if operations::detect_operation(git, &ctx.root, &ctx.git_dir) != Some(ParsedOperation::Merge) {
        return Err(CoreError::new(
            ErrorKind::InvalidRequest,
            OP_ABORT_MERGE,
            target,
            "当前工作树没有正在进行的合并操作",
            "请刷新工作树状态后确认",
        ));
    }
    let output = branches::run_merge_abort(git, &ctx.root, OP_ABORT_MERGE)?;
    if !output.success {
        return Err(CoreError::new(
            ErrorKind::GitCommandFailed,
            OP_ABORT_MERGE,
            target,
            format!("中止合并失败（{}）", output.exit_description()),
            "请检查工作树状态后重试，或在命令行执行 git merge --abort",
        )
        .with_stderr(&output.stderr));
    }
    let refresh = refresh_overview(git, ctx, write_guard);
    Ok(AbortMergeResult { refresh })
}

#[cfg(test)]
mod tests {
    use super::parse_merge_status;

    #[test]
    fn parses_merge_status_only_from_standalone_status_lines() {
        let (up_to_date, fast_forward) = parse_merge_status(
            b"Merge made by the 'ort' strategy.\n fast-forward.txt | 1 +\n already up to date.txt | 1 +\n 2 files changed, 2 insertions(+)\n",
            b"",
        );
        assert!(!up_to_date);
        assert!(!fast_forward);

        let (up_to_date, fast_forward) = parse_merge_status(
            b"Updating 1111111..2222222\nFast-forward\n a.txt | 1 +\n",
            b"",
        );
        assert!(!up_to_date);
        assert!(fast_forward);

        let (up_to_date, fast_forward) = parse_merge_status(b"Already up to date.\r\n", b"");
        assert!(up_to_date);
        assert!(!fast_forward);

        let (up_to_date, fast_forward) = parse_merge_status(b"Already up-to-date.\n", b"");
        assert!(up_to_date);
        assert!(!fast_forward);
    }
}
