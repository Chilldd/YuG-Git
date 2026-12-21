use crate::error::{CoreError, ErrorKind};
use crate::git::branches::parse_affected_paths_from_stderr;
use crate::git::worktree::{self, WorktreeContext};
use crate::git::CommandOutput;

use super::super::remote::classify_common_remote_failure;
use super::{OP_DELETE, OP_UPDATE_AND_MERGE};

pub(super) fn classify_switch_failure(
    ctx: &WorktreeContext,
    branch: &str,
    operation: &'static str,
    output: &CommandOutput,
) -> CoreError {
    if let Some(lock) = worktree::find_lock_file_in_context(ctx) {
        return worktree::locked_error(operation, &lock).with_stderr(&output.stderr);
    }
    let paths = parse_affected_paths_from_stderr(&output.stderr);
    let lower = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();

    if !paths.is_empty()
        || lower.contains("would be overwritten by checkout")
        || lower.contains("local changes to the following files")
        || lower.contains("untracked working tree files would be overwritten")
    {
        return CoreError::new(
            ErrorKind::LocalChangesBlocked,
            operation,
            branch,
            "本地未提交改动或未跟踪文件会被切换操作覆盖，已中止切换",
            "请先提交、暂存或撤销受影响文件的改动后再切换分支",
        )
        .with_paths(paths)
        .with_stderr(&output.stderr);
    }

    if let Some(lock_error) = lock_error_from_stderr(operation, branch, &lower, &output.stderr) {
        return lock_error;
    }

    CoreError::new(
        ErrorKind::GitCommandFailed,
        operation,
        branch,
        format!("{operation}失败（{}）", output.exit_description()),
        "展开诊断输出查看 Git 原始错误并处理后重试",
    )
    .with_paths(paths)
    .with_stderr(&output.stderr)
}

pub(super) fn classify_merge_failure(
    ctx: &WorktreeContext,
    branch: &str,
    operation: &'static str,
    output: &CommandOutput,
) -> CoreError {
    if let Some(lock) = worktree::find_lock_file_in_context(ctx) {
        return worktree::locked_error(operation, &lock).with_stderr(&output.stderr);
    }
    let paths = parse_affected_paths_from_stderr(&output.stderr);
    let lower = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();

    if !paths.is_empty()
        || lower.contains("would be overwritten by merge")
        || lower.contains("local changes to the following files")
        || lower.contains("untracked working tree files would be overwritten")
    {
        return CoreError::new(
            ErrorKind::LocalChangesBlocked,
            operation,
            branch,
            "本地未提交改动或未跟踪文件会被合并操作覆盖，已中止合并",
            "请先提交、暂存或撤销受影响文件的改动后再执行合并",
        )
        .with_paths(paths)
        .with_stderr(&output.stderr);
    }

    if lower.contains("refusing to merge unrelated histories") {
        return CoreError::new(
            ErrorKind::GitCommandFailed,
            operation,
            branch,
            format!("分支 {branch} 与当前分支没有共同提交历史，已拒绝合并"),
            "请确认目标分支是否正确；如确需合并无关历史请在终端处理",
        )
        .with_stderr(&output.stderr);
    }

    if let Some(lock_error) = lock_error_from_stderr(operation, branch, &lower, &output.stderr) {
        return lock_error;
    }

    CoreError::new(
        ErrorKind::GitCommandFailed,
        operation,
        branch,
        format!("{operation}失败（{}）", output.exit_description()),
        "展开诊断输出查看 Git 原始错误并处理后重试",
    )
    .with_paths(paths)
    .with_stderr(&output.stderr)
}

pub(super) fn classify_target_fetch_failure(
    ctx: &WorktreeContext,
    remote: &str,
    branch: &str,
    output: &CommandOutput,
) -> CoreError {
    if let Some(lock) = worktree::find_lock_file_in_context(ctx) {
        return worktree::locked_error(OP_UPDATE_AND_MERGE, &lock).with_stderr(&output.stderr);
    }
    let lower = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();

    if lower.contains("refusing to fetch into branch")
        || lower.contains("checked out at")
        || lower.contains("used by worktree at")
    {
        return CoreError::new(
            ErrorKind::GitCommandFailed,
            OP_UPDATE_AND_MERGE,
            branch,
            format!("目标分支 {branch} 正被其他工作树检出，无法直接更新其本地引用"),
            "请先在对应工作树中更新该分支，或直接执行普通合并",
        )
        .with_stderr(&output.stderr);
    }

    if lower.contains("non-fast-forward")
        || lower.contains("[rejected]")
        || lower.contains("not possible to fast-forward")
    {
        return CoreError::new(
            ErrorKind::GitCommandFailed,
            OP_UPDATE_AND_MERGE,
            branch,
            format!("目标分支 {branch} 与远端已分叉，无法仅快进更新，已中止操作"),
            "未修改当前分支，请先处理目标分支与远端的分叉后再合并",
        )
        .with_stderr(&output.stderr);
    }

    if lower.contains("couldn't find remote ref") {
        return CoreError::new(
            ErrorKind::GitCommandFailed,
            OP_UPDATE_AND_MERGE,
            branch,
            format!("远端 {remote} 中不存在分支 {branch} 对应的上游引用"),
            "请核对上游分支是否已被删除或重命名",
        )
        .with_stderr(&output.stderr);
    }

    classify_common_remote_failure(ctx, OP_UPDATE_AND_MERGE, output)
}

pub(super) fn classify_delete_failure(
    ctx: &WorktreeContext,
    branch: &str,
    force: bool,
    output: &CommandOutput,
) -> CoreError {
    if let Some(lock) = worktree::find_lock_file_in_context(ctx) {
        return worktree::locked_error(OP_DELETE, &lock).with_stderr(&output.stderr);
    }
    let lower = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();

    if !force && lower.contains("not fully merged") {
        return CoreError::new(
            ErrorKind::BranchNotMerged,
            OP_DELETE,
            branch,
            format!("分支 {branch} 包含尚未合并的提交，已阻止普通删除"),
            "如确认放弃这些提交，可在二次确认后执行强制删除",
        )
        .with_stderr(&output.stderr);
    }

    if lower.contains("used by worktree at") || lower.contains("checked out at") {
        return CoreError::new(
            ErrorKind::GitCommandFailed,
            OP_DELETE,
            branch,
            format!("分支 {branch} 正被其他工作树检出，无法删除"),
            "请先在其他工作树切换分支或移除该工作树后再删除",
        )
        .with_stderr(&output.stderr);
    }

    if let Some(lock_error) = lock_error_from_stderr(OP_DELETE, branch, &lower, &output.stderr) {
        return lock_error;
    }

    CoreError::new(
        ErrorKind::GitCommandFailed,
        OP_DELETE,
        branch,
        format!("删除分支失败（{}）", output.exit_description()),
        "展开诊断输出查看 Git 原始错误并处理后重试",
    )
    .with_stderr(&output.stderr)
}

fn lock_error_from_stderr(
    operation: &'static str,
    branch: &str,
    lower_stderr: &str,
    stderr: &[u8],
) -> Option<CoreError> {
    if lower_stderr.contains("unable to create") && lower_stderr.contains(".lock") {
        Some(
            CoreError::new(
                ErrorKind::GitLocked,
                operation,
                branch,
                format!("Git 锁文件被占用，未能完成{operation}"),
                "等待其他 Git 操作结束后重试",
            )
            .with_stderr(stderr),
        )
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::branch::{OP_MERGE, OP_SWITCH};
    use std::path::PathBuf;
    fn context() -> WorktreeContext {
        let root = PathBuf::from("virtual-branch-test");
        WorktreeContext {
            git_dir: root.join(".git"),
            git_common_dir: root.join(".git"),
            root,
        }
    }
    fn output(stderr: &str) -> CommandOutput {
        CommandOutput {
            success: false,
            exit_code: Some(1),
            stdout: Vec::new(),
            stderr: stderr.as_bytes().to_vec(),
            stdout_truncated: false,
        }
    }
    #[test]
    fn classifies_switch_local_changes_and_lock_failures() {
        let ctx = context();
        let error = classify_switch_failure(
            &ctx,
            "feature",
            OP_SWITCH,
            &output("error: Your local changes to the following files would be overwritten by checkout:\n\tfile.txt\n"),
        );
        assert_eq!(error.kind(), ErrorKind::LocalChangesBlocked);
        assert_eq!(error.affected_paths(), &["file.txt".to_owned()]);
    }
    #[test]
    fn classifies_merge_unrelated_histories_and_overwrite_failures() {
        let ctx = context();
        let error = classify_merge_failure(
            &ctx,
            "feature",
            OP_MERGE,
            &output("fatal: refusing to merge unrelated histories\n"),
        );
        assert_eq!(error.kind(), ErrorKind::GitCommandFailed);
        assert!(error.reason().contains("没有共同提交历史"));
        let error = classify_merge_failure(
            &ctx,
            "feature",
            OP_MERGE,
            &output("error: The following untracked working tree files would be overwritten by merge:\n\tfile.txt\n"),
        );
        assert_eq!(error.kind(), ErrorKind::LocalChangesBlocked);
    }
    #[test]
    fn classifies_target_fetch_failures() {
        let ctx = context();
        let error = classify_target_fetch_failure(
            &ctx,
            "origin",
            "feature",
            &output("fatal: couldn't find remote ref feature\n"),
        );
        assert_eq!(error.kind(), ErrorKind::GitCommandFailed);
        assert!(error.reason().contains("不存在分支 feature 对应的上游引用"));
        let error = classify_target_fetch_failure(
            &ctx,
            "origin",
            "feature",
            &output("! [rejected] feature -> feature (non-fast-forward)\n"),
        );
        assert_eq!(error.kind(), ErrorKind::GitCommandFailed);
        assert!(error.reason().contains("与远端已分叉"));
    }
    #[test]
    fn classifies_delete_not_merged_and_checked_out_failures() {
        let ctx = context();
        let error = classify_delete_failure(
            &ctx,
            "feature",
            false,
            &output("error: The branch 'feature' is not fully merged.\n"),
        );
        assert_eq!(error.kind(), ErrorKind::BranchNotMerged);
        let error = classify_delete_failure(
            &ctx,
            "feature",
            false,
            &output("fatal: 'feature' is checked out at 'D:/repo'\n"),
        );
        assert_eq!(error.kind(), ErrorKind::GitCommandFailed);
        assert!(error.reason().contains("正被其他工作树检出"));
    }

    #[test]
    fn classifies_lock_stderr_fallback_for_switch_merge_and_delete() {
        let ctx = context();
        let lock_output = output("fatal: Unable to create '/repo/.git/packed-refs.lock': File exists.\n");
        let switch_error = classify_switch_failure(&ctx, "feature", OP_SWITCH, &lock_output);
        assert_eq!(switch_error.kind(), ErrorKind::GitLocked);
        let merge_error = classify_merge_failure(&ctx, "feature", OP_MERGE, &lock_output);
        assert_eq!(merge_error.kind(), ErrorKind::GitLocked);
        let delete_error = classify_delete_failure(&ctx, "feature", false, &lock_output);
        assert_eq!(delete_error.kind(), ErrorKind::GitLocked);
    }
}
