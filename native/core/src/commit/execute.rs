use std::collections::HashSet;
use std::path::Path;

use crate::error::{CoreError, ErrorKind};
use crate::git::commit as git_commit;
use crate::git::entries;
use crate::git::history;
use crate::git::operations;
use crate::git::worktree::{self, WorktreeContext};
use crate::git::GitCli;
use crate::settings::RepositoryId;

use super::errors::{append_paths_to_error, commit_result_unknown, version_changed};
use super::intent::{record_registrations, rollback_registrations, IntentRegistration};
use super::model::{CommitPreview, CommitRequest, CommittedCommit};
use super::validate;
use super::verify;

const OPERATION: &str = "提交所选文件";

pub(crate) fn execute_commit_in_context(
    git: &GitCli,
    worktree_id: &RepositoryId,
    context: &WorktreeContext,
    request: CommitRequest,
) -> Result<(CommittedCommit, WorktreeContext), CoreError> {
    let preview = request.into_preview();
    let ctx = context.clone();
    let commit_env = git_commit::read_commit_env(git, &ctx.root, OPERATION)?;
    let prepared = validate::validate_preview(
        git,
        worktree_id,
        &ctx,
        &preview,
        commit_env.core_filemode,
        commit_env.core_autocrlf_enabled,
        OPERATION,
    )?;
    if let Some(lock) = worktree::find_lock_file_in_context(&ctx) {
        return Err(worktree::locked_error_for_commit(OPERATION, &lock));
    }
    if !commit_env.has_strict_identity {
        git_commit::ensure_identity_strict(git, &ctx.root, OPERATION)?;
    }

    let registrations =
        if prepared.preserve_filemode_in_isolated_index || prepared.untracked_paths.is_empty() {
            Vec::new()
        } else {
            prepare_untracked_files(git, &ctx, &preview, &prepared.untracked_paths)?
        };
    if let Some(lock) = worktree::find_lock_file_in_context(&ctx) {
        let kept = rollback_registrations(git, &ctx.root, &registrations, OPERATION);
        return Err(append_paths_to_error(
            worktree::locked_error_for_commit(OPERATION, &lock),
            kept,
        ));
    }

    let commit_result = if prepared.preserve_filemode_in_isolated_index {
        let mode_endpoints: Vec<(String, Option<String>)> = preview
            .files
            .iter()
            .flat_map(|file| file.paths.iter())
            .map(|endpoint| {
                (
                    endpoint.path.clone(),
                    endpoint.worktree.as_ref().map(|wt| wt.mode.clone()),
                )
            })
            .collect();
        git_commit::run_commit_with_preserved_modes(
            git,
            &ctx.root,
            preview.head.as_deref(),
            &preview.message,
            &mode_endpoints,
            preview.amend,
            OPERATION,
        )
    } else {
        git_commit::run_commit_only(
            git,
            &ctx.root,
            &preview.message,
            &prepared.endpoints,
            preview.amend,
            OPERATION,
        )
    };

    let committed = match commit_result {
        Ok(output) if output.success => finish_success(git, &ctx, &preview)?,
        Ok(output) => return Err(handle_failure(git, &ctx, &preview, &registrations, &output)),
        Err(error) => {
            return handle_execution_error(git, &ctx.root, &preview, &registrations, error)
                .map(|committed| (committed, ctx));
        }
    };
    Ok((committed, ctx))
}

fn prepare_untracked_files(
    git: &GitCli,
    ctx: &WorktreeContext,
    preview: &CommitPreview,
    untracked_paths: &[String],
) -> Result<Vec<IntentRegistration>, CoreError> {
    let output = git_commit::intent_add(git, &ctx.root, untracked_paths, OPERATION)?;
    if !output.success {
        if let Some(lock) = worktree::find_lock_file_in_context(ctx) {
            return Err(worktree::locked_error_for_commit(OPERATION, &lock));
        }
        return Err(CoreError::new(
            ErrorKind::GitCommandFailed,
            OPERATION,
            ctx.root.display().to_string(),
            format!("未跟踪文件意向添加失败（{}）", output.exit_description()),
            "查看诊断信息并确认暂存区状态后重新生成预览；不会改用全量暂存",
        )
        .with_stderr(&output.stderr));
    }
    let registrations =
        match record_registrations(git, &ctx.root, preview, untracked_paths, OPERATION) {
            Ok(registrations) => registrations,
            Err(error) => {
                return Err(append_paths_to_error(error, untracked_paths.to_vec()));
            }
        };
    if operations::detect_operation(git, &ctx.root, &ctx.git_dir).is_some() {
        let kept = rollback_registrations(git, &ctx.root, &registrations, OPERATION);
        let error = version_changed(
            OPERATION,
            &ctx.root,
            "意向添加后工作树出现了进行中的 Git 操作，整个工作树当前只读",
            untracked_paths.iter().cloned().collect(),
        );
        return Err(append_paths_to_error(error, kept));
    }
    Ok(registrations)
}

fn finish_success(
    git: &GitCli,
    ctx: &WorktreeContext,
    preview: &CommitPreview,
) -> Result<CommittedCommit, CoreError> {
    // 追加提交（amend）需要对比旧 HEAD 与新提交的树差异，不能复用相对父提交的默认 diff。
    let combined_diff = if preview.amend {
        None
    } else {
        entries::read_head_commit_and_tree_diff(git, &ctx.root, OPERATION).ok()
    };
    let (new_commit, parent_ids, diff_entries) = match combined_diff {
        Some(result) => (result.commit_id, result.parent_ids, Some(result.entries)),
        None => match entries::read_head_commit_and_parents(git, &ctx.root, OPERATION) {
            Ok((new_commit, parent_ids)) => (new_commit, parent_ids, None),
            Err(error) => {
                return Err(commit_result_unknown(
                    OPERATION,
                    &ctx.root,
                    &preview.branch,
                    preview.head.as_deref(),
                    format!(
                        "提交命令已成功退出，但无法读取新的 HEAD 或父提交：{}",
                        error.reason()
                    ),
                    preview_paths(preview),
                ));
            }
        },
    };
    let actual_branch =
        match entries::read_symbolic_branch_in_git_dir(git, &ctx.root, &ctx.git_dir, OPERATION) {
            Ok(branch) => branch,
            Err(error) => {
                return Err(commit_result_unknown(
                    OPERATION,
                    &ctx.root,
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
    let expected_parents = &preview.expected_parents;
    if actual_branch.as_deref() != Some(preview.branch.as_str()) || parent_ids != *expected_parents
    {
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
            &ctx.root,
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
        &ctx.root,
        preview,
        &new_commit,
        parent_ids,
        actual_branch.as_deref(),
        diff_entries,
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
    ctx: &WorktreeContext,
    preview: &CommitPreview,
    registrations: &[IntentRegistration],
    output: &crate::git::CommandOutput,
) -> CoreError {
    let current_head = history::resolve_head_commit(git, &ctx.root, OPERATION);
    let current_branch =
        entries::read_symbolic_branch_in_git_dir(git, &ctx.root, &ctx.git_dir, OPERATION);
    let (current_head, current_branch) = match (current_head, current_branch) {
        (Ok(head), Ok(branch)) => (head, branch),
        (head_result, branch_result) => {
            let reason = match (head_result, branch_result) {
                (Err(error), _) | (_, Err(error)) => error.reason().to_owned(),
                _ => unreachable!("successful reads are handled above"),
            };
            return commit_result_unknown(
                OPERATION,
                &ctx.root,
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
            &ctx.root,
            &preview.branch,
            preview.head.as_deref(),
            format!(
                "提交命令失败（{}）后分支或 HEAD 已与预览不一致，无法确定是否由本次提交造成",
                output.exit_description()
            ),
            preview_paths(preview),
        );
    }

    if let Some(lock) = worktree::find_lock_file_in_context(ctx) {
        let kept = rollback_registrations(git, &ctx.root, registrations, OPERATION);
        return append_paths_to_error(worktree::locked_error_for_commit(OPERATION, &lock), kept);
    }

    let failure =
        if let Err(identity_error) = git_commit::ensure_identity(git, &ctx.root, OPERATION) {
            identity_error
        } else {
            CoreError::new(
                ErrorKind::GitCommandFailed,
                OPERATION,
                ctx.root.display().to_string(),
                format!("Git 提交命令失败（{}）", output.exit_description()),
                "查看诊断信息并确认仓库状态后重试；不会自动重试",
            )
            .with_stderr(&output.stderr)
        };
    let kept = rollback_registrations(git, &ctx.root, registrations, OPERATION);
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
    let mut seen = HashSet::with_capacity(preview.files.len());
    let mut paths = Vec::with_capacity(preview.files.len());
    for file in &preview.files {
        for endpoint in &file.paths {
            if seen.insert(endpoint.path.as_str()) {
                paths.push(endpoint.path.clone());
            }
        }
    }
    paths
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commit::model::{CommitFileAction, CommitFilePreview, CommitPathAction, CommitPathPreview};
    use std::path::PathBuf;

    #[test]
    fn preview_paths_deduplicates_while_preserving_first_seen_order() {
        let preview = CommitPreview {
            worktree_id: RepositoryId::new("repo-1".to_owned()),
            worktree_root: PathBuf::from("."),
            branch: "main".to_owned(),
            head: None,
            amend: false,
            expected_parents: vec![],
            rewrite_published_warning: false,
            message: "msg".to_owned(),
            files: vec![
                CommitFilePreview {
                    path: "b.txt".to_owned(),
                    original_path: Some("a.txt".to_owned()),
                    action: CommitFileAction::Renamed,
                    paths: vec![
                        CommitPathPreview {
                            path: "a.txt".to_owned(),
                            action: CommitPathAction::Deleted,
                            staged: None,
                            worktree: None,
                        },
                        CommitPathPreview {
                            path: "b.txt".to_owned(),
                            action: CommitPathAction::Added,
                            staged: None,
                            worktree: None,
                        },
                    ],
                },
                CommitFilePreview {
                    path: "c.txt".to_owned(),
                    original_path: None,
                    action: CommitFileAction::Added,
                    paths: vec![
                        CommitPathPreview {
                            path: "a.txt".to_owned(),
                            action: CommitPathAction::Added,
                            staged: None,
                            worktree: None,
                        },
                        CommitPathPreview {
                            path: "c.txt".to_owned(),
                            action: CommitPathAction::Added,
                            staged: None,
                            worktree: None,
                        },
                    ],
                },
            ],
        };
        assert_eq!(preview_paths(&preview), vec!["a.txt", "b.txt", "c.txt"]);
    }
}
