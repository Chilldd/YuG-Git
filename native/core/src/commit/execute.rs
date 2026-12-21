use std::path::Path;

use crate::error::{CoreError, ErrorKind};
use crate::git::commit as git_commit;
use crate::git::entries;
use crate::git::history;
use crate::git::GitCli;
use crate::settings::RepositoryId;

use super::errors::{append_paths_to_error, commit_result_unknown};
use super::intent::{record_registrations, rollback_registrations, IntentRegistration};
use super::model::{CommitPreview, CommitRequest, CommittedCommit};
use super::validate;
use super::verify;

const OPERATION: &str = "提交所选文件";

pub(crate) fn execute_commit(
    git: &GitCli,
    worktree_id: &RepositoryId,
    root: &Path,
    request: CommitRequest,
) -> Result<CommittedCommit, CoreError> {
    let preview = request.into_preview();
    let prepared = validate::validate_preview(git, worktree_id, root, &preview, &[], OPERATION)?;
    if let Some(lock) = git_commit::find_lock_file(git, root, OPERATION)? {
        return Err(git_commit::locked_error(OPERATION, root, &lock));
    }
    git_commit::ensure_identity(git, root, OPERATION)?;

    let registrations = if prepared.untracked_paths.is_empty() {
        Vec::new()
    } else {
        prepare_untracked_files(git, worktree_id, root, &preview, &prepared.untracked_paths)?
    };
    if let Some(lock) = git_commit::find_lock_file(git, root, OPERATION)? {
        let kept = rollback_registrations(git, root, &registrations, OPERATION);
        return Err(append_paths_to_error(
            git_commit::locked_error(OPERATION, root, &lock),
            kept,
        ));
    }

    match git_commit::run_commit_only(
        git,
        root,
        &preview.message,
        &prepared.endpoints,
        preview.amend,
        OPERATION,
    ) {
        Ok(output) if output.success => finish_success(git, root, &preview),
        Ok(output) => Err(handle_failure(git, root, &preview, &registrations, &output)),
        Err(error) => handle_execution_error(git, root, &preview, &registrations, error),
    }
}

fn prepare_untracked_files(
    git: &GitCli,
    worktree_id: &RepositoryId,
    root: &Path,
    preview: &CommitPreview,
    untracked_paths: &[String],
) -> Result<Vec<IntentRegistration>, CoreError> {
    let output = git_commit::intent_add(git, root, untracked_paths, OPERATION)?;
    if !output.success {
        if let Some(lock) = git_commit::find_lock_file(git, root, OPERATION)? {
            return Err(git_commit::locked_error(OPERATION, root, &lock));
        }
        return Err(CoreError::new(
            ErrorKind::GitCommandFailed,
            OPERATION,
            root.display().to_string(),
            format!("未跟踪文件意向添加失败（{}）", output.exit_description()),
            "查看诊断信息并确认暂存区状态后重新生成预览；不会改用全量暂存",
        )
        .with_stderr(&output.stderr));
    }
    let registrations = match record_registrations(git, root, preview, untracked_paths, OPERATION) {
        Ok(registrations) => registrations,
        Err(error) => {
            return Err(append_paths_to_error(error, untracked_paths.to_vec()));
        }
    };
    if let Err(error) = validate::revalidate_after_intent_add(
        git,
        worktree_id,
        root,
        preview,
        &registrations,
        OPERATION,
    ) {
        let kept = rollback_registrations(git, root, &registrations, OPERATION);
        return Err(append_paths_to_error(error, kept));
    }
    Ok(registrations)
}

fn finish_success(
    git: &GitCli,
    root: &Path,
    preview: &CommitPreview,
) -> Result<CommittedCommit, CoreError> {
    let new_commit = match history::resolve_head_commit(git, root, OPERATION) {
        Ok(Some(commit_id)) => commit_id,
        Ok(None) => {
            return Err(commit_result_unknown(
                OPERATION,
                root,
                &preview.branch,
                preview.head.as_deref(),
                "提交命令已成功退出，但当前 HEAD 尚无可读取的提交",
                preview_paths(preview),
            ));
        }
        Err(error) => {
            return Err(commit_result_unknown(
                OPERATION,
                root,
                &preview.branch,
                preview.head.as_deref(),
                format!(
                    "提交命令已成功退出，但无法读取新的 HEAD：{}",
                    error.reason()
                ),
                preview_paths(preview),
            ));
        }
    };
    let actual_branch = match entries::read_symbolic_branch(git, root, OPERATION) {
        Ok(branch) => branch,
        Err(error) => {
            return Err(commit_result_unknown(
                OPERATION,
                root,
                &preview.branch,
                preview.head.as_deref(),
                format!(
                    "提交命令已成功退出，但无法读取当前分支，无法确认提交归属：{}",
                    error.reason()
                ),
                preview_paths(preview),
            ));
        }
    };
    let parent_ids = match entries::read_commit_parents(git, root, &new_commit, OPERATION) {
        Ok(parent_ids) => parent_ids,
        Err(error) => {
            return Err(commit_result_unknown(
                OPERATION,
                root,
                &preview.branch,
                preview.head.as_deref(),
                format!(
                    "提交命令已成功退出，但无法读取新 HEAD 的父提交，无法确认提交归属：{}",
                    error.reason()
                ),
                preview_paths(preview),
            ));
        }
    };
    let expected_parents = &preview.expected_parents;
    if actual_branch.as_deref() != Some(preview.branch.as_str()) || parent_ids != *expected_parents {
        let actual_branch_text = actual_branch.as_deref().unwrap_or("(分离 HEAD)");
        let expected_parents_text = if expected_parents.is_empty() {
            "(无父提交)".to_owned()
        } else {
            expected_parents.join("、")
        };
        let actual_parents_text = if parent_ids.is_empty() {
            "(无父提交)".to_owned()
        } else {
            parent_ids.join("、")
        };
        return Err(commit_result_unknown(
            OPERATION,
            root,
            &preview.branch,
            preview.head.as_deref(),
            format!(
                "提交命令已成功退出，但当前分支或新 HEAD 的父提交与预览不一致，无法确认该提交由本次操作创建：预期分支 {}，预期父提交 {expected_parents_text}，实际分支 {actual_branch_text}，实际父提交 {actual_parents_text}，实际 HEAD {new_commit}",
                preview.branch,
            ),
            preview_paths(preview),
        ));
    }
    let report = verify::verify_commit(
        git,
        root,
        preview,
        &new_commit,
        parent_ids,
        actual_branch.as_deref(),
        OPERATION,
    );
    Ok(CommittedCommit {
        commit_id: new_commit,
        branch: preview.branch.clone(),
        parent_ids: report.parent_ids,
        verification: report.verification,
    })
}

fn handle_failure(
    git: &GitCli,
    root: &Path,
    preview: &CommitPreview,
    registrations: &[IntentRegistration],
    output: &crate::git::CommandOutput,
) -> CoreError {
    let current_head = history::resolve_head_commit(git, root, OPERATION);
    let current_branch = entries::read_symbolic_branch(git, root, OPERATION);
    let (current_head, current_branch) = match (current_head, current_branch) {
        (Ok(head), Ok(branch)) => (head, branch),
        (head_result, branch_result) => {
            let reason = match (head_result, branch_result) {
                (Err(error), _) | (_, Err(error)) => error.reason().to_owned(),
                _ => unreachable!("successful reads are handled above"),
            };
            return commit_result_unknown(
                OPERATION,
                root,
                &preview.branch,
                preview.head.as_deref(),
                format!(
                    "提交命令失败（{}）后无法读取当前分支或 HEAD：{reason}",
                    output.exit_description()
                ),
                preview_paths(preview),
            );
        }
    };
    if current_head != preview.head || current_branch.as_deref() != Some(preview.branch.as_str()) {
        return commit_result_unknown(
            OPERATION,
            root,
            &preview.branch,
            preview.head.as_deref(),
            format!(
                "提交命令失败（{}）后分支或 HEAD 已与预览不一致，无法确定是否由本次提交造成",
                output.exit_description()
            ),
            preview_paths(preview),
        );
    }

    if let Ok(Some(lock)) = git_commit::find_lock_file(git, root, OPERATION) {
        let kept = rollback_registrations(git, root, registrations, OPERATION);
        return append_paths_to_error(git_commit::locked_error(OPERATION, root, &lock), kept);
    }

    let failure = if let Err(identity_error) = git_commit::ensure_identity(git, root, OPERATION) {
        identity_error
    } else {
        CoreError::new(
            ErrorKind::GitCommandFailed,
            OPERATION,
            root.display().to_string(),
            format!("Git 提交命令失败（{}）", output.exit_description()),
            "查看诊断信息并确认仓库状态后重试；不会自动重试",
        )
        .with_stderr(&output.stderr)
    };
    let kept = rollback_registrations(git, root, registrations, OPERATION);
    append_paths_to_error(failure, kept)
}

fn handle_execution_error(
    git: &GitCli,
    root: &Path,
    preview: &CommitPreview,
    registrations: &[IntentRegistration],
    error: CoreError,
) -> Result<CommittedCommit, CoreError> {
    match error.kind() {
        ErrorKind::GitUnavailable | ErrorKind::RepositoryUnavailable => {
            let kept = rollback_registrations(git, root, registrations, OPERATION);
            Err(append_paths_to_error(error, kept))
        }
        _ => Err(commit_result_unknown(
            OPERATION,
            root,
            &preview.branch,
            preview.head.as_deref(),
            format!("提交进程执行异常：{}", error.reason()),
            preview_paths(preview),
        )),
    }
}

fn preview_paths(preview: &CommitPreview) -> Vec<String> {
    let mut paths = Vec::new();
    for file in &preview.files {
        for endpoint in &file.paths {
            if !paths.contains(&endpoint.path) {
                paths.push(endpoint.path.clone());
            }
        }
    }
    paths
}
