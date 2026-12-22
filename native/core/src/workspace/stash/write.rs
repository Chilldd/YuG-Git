use crate::error::CoreError;
use crate::git::stash as git_stash;
use crate::git::status::{self, ParsedHead};
use crate::git::worktree::WorktreeContext;
use crate::git::GitCli;

use super::super::model::OverviewRefresh;
use super::super::overview;
use super::super::failure;
use super::super::write_locks::ActiveWriteGuard;
use super::support::{
    invalid_request, read_refresh, validate_stash_reference, validated_commit_id,
};
use super::validation::{
    classify_stash_failure, preflight_stash_write, verify_stash_target,
};
use super::{CreateStashRequest, StashActionResult, OP_APPLY, OP_CREATE, OP_DROP, OP_POP};

pub(crate) fn create_stash(
    git: &GitCli,
    ctx: &WorktreeContext,
    request: CreateStashRequest,
    write_guard: &ActiveWriteGuard,
) -> Result<StashActionResult, CoreError> {
    preflight_stash_write(git, ctx, OP_CREATE, true)?;
    let status = status::read_status_for_preflight(git, &ctx.root, OP_CREATE)?;
    if let ParsedHead::Unborn { branch } = &status.head {
        return Err(invalid_request(
            OP_CREATE,
            branch.as_str(),
            "当前分支尚无首次提交，暂不支持创建暂存",
            "请先创建首次提交后再使用暂存箱",
        ));
    }
    failure::ensure_no_conflicts(
        &status.files,
        ctx,
        OP_CREATE,
        "请先解决所有文件冲突后再试",
    )?;

    let (before_count, before_oid) =
        git_stash::stash_reflog_snapshot(git, &ctx.root, OP_CREATE)?;
    let message = request
        .message
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty());

    let output = git_stash::run_stash_push(
        git,
        &ctx.root,
        message,
        request.include_untracked,
        OP_CREATE,
    )?;
    if !output.success {
        return Err(classify_stash_failure(
            ctx,
            "refs/stash",
            OP_CREATE,
            &output,
        ));
    }

    let (after_count, after_oid) = git_stash::stash_reflog_snapshot(git, &ctx.root, OP_CREATE)?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    // 优先通过 reflog 条目数或栈顶 OID 变化判定已写入；同一秒内推送完全相同的改动与说明时，
    // Git 在新旧 OID 相等下会复用现有 reflog 条目但仍清空工作区，此时以固定英文前缀确认已保存。
    let saved = after_count > before_count
        || after_oid != before_oid
        || stdout
            .lines()
            .any(|line| line.starts_with("Saved working directory and index state "));
    if !saved {
        let reason = if request.include_untracked {
            "当前工作树没有可暂存的改动或未跟踪文件"
        } else {
            "当前工作树没有可暂存的已跟踪改动（如仅存在未跟踪文件，请勾选“包含未跟踪文件”）"
        };
        return Err(invalid_request(
            OP_CREATE,
            ctx.root.display().to_string(),
            reason,
            "确认工作区存在需要暂存的改动后重试",
        ));
    }

    let (ov, refresh_error) = read_refresh(git, ctx, write_guard).into_parts();
    Ok(StashActionResult {
        reference: "stash@{0}".to_owned(),
        conflicted: false,
        conflicted_paths: Vec::new(),
        partial_warning: None,
        overview: ov,
        refresh_error,
    })
}

pub(crate) fn apply_stash(
    git: &GitCli,
    ctx: &WorktreeContext,
    reference: &str,
    commit_id: &str,
    write_guard: &ActiveWriteGuard,
) -> Result<StashActionResult, CoreError> {
    apply_or_pop_stash(git, ctx, reference, commit_id, false, write_guard)
}

pub(crate) fn pop_stash(
    git: &GitCli,
    ctx: &WorktreeContext,
    reference: &str,
    commit_id: &str,
    write_guard: &ActiveWriteGuard,
) -> Result<StashActionResult, CoreError> {
    apply_or_pop_stash(git, ctx, reference, commit_id, true, write_guard)
}

pub(crate) fn drop_stash(
    git: &GitCli,
    ctx: &WorktreeContext,
    reference: &str,
    commit_id: &str,
    write_guard: &ActiveWriteGuard,
) -> Result<StashActionResult, CoreError> {
    validate_stash_reference(reference, OP_DROP)?;
    let expected_commit = validated_commit_id(commit_id, OP_DROP)?;
    preflight_stash_write(git, ctx, OP_DROP, false)?;
    verify_stash_target(git, ctx, reference, &expected_commit, OP_DROP)?;

    let output = git_stash::run_stash_drop(git, &ctx.root, reference, OP_DROP)?;
    if !output.success {
        return Err(classify_stash_failure(ctx, reference, OP_DROP, &output));
    }

    let (ov, refresh_error) = read_refresh(git, ctx, write_guard).into_parts();
    Ok(StashActionResult {
        reference: reference.to_owned(),
        conflicted: false,
        conflicted_paths: Vec::new(),
        partial_warning: None,
        overview: ov,
        refresh_error,
    })
}

fn apply_or_pop_stash(
    git: &GitCli,
    ctx: &WorktreeContext,
    reference: &str,
    commit_id: &str,
    pop: bool,
    write_guard: &ActiveWriteGuard,
) -> Result<StashActionResult, CoreError> {
    let operation = if pop { OP_POP } else { OP_APPLY };
    validate_stash_reference(reference, operation)?;
    let expected_commit = validated_commit_id(commit_id, operation)?;
    preflight_stash_write(git, ctx, operation, true)?;
    let status = status::read_status_for_preflight(git, &ctx.root, operation)?;
    failure::ensure_no_conflicts(
        &status.files,
        ctx,
        operation,
        "请先解决所有文件冲突后再试",
    )?;
    verify_stash_target(git, ctx, reference, &expected_commit, operation)?;

    let output = if pop {
        git_stash::run_stash_pop(git, &ctx.root, reference, operation)?
    } else {
        git_stash::run_stash_apply(git, &ctx.root, reference, operation)?
    };

    if output.success {
        let (ov, refresh_error) = read_refresh(git, ctx, write_guard).into_parts();
        return Ok(StashActionResult {
            reference: reference.to_owned(),
            conflicted: false,
            conflicted_paths: Vec::new(),
            partial_warning: None,
            overview: ov,
            refresh_error,
        });
    }

    let write_snapshot = write_guard.current_seq();
    let refreshed = overview::read_overview_with_context(git, ctx);
    let conflicted_paths: Vec<String> = refreshed
        .as_ref()
        .map(|ov| {
            ov.files
                .iter()
                .filter(|file| file.is_unmerged())
                .map(|file| file.path.clone())
                .collect()
        })
        .unwrap_or_default();

    if !conflicted_paths.is_empty() {
        if refreshed.is_ok() {
            write_guard.mark_consumed(write_snapshot);
        }
        let partial_warning = if pop {
            Some("应用暂存时产生冲突，该暂存记录已保留在暂存箱中，未自动删除".to_owned())
        } else {
            None
        };
        let (ov, refresh_error) = OverviewRefresh::from_result(refreshed).into_parts();
        return Ok(StashActionResult {
            reference: reference.to_owned(),
            conflicted: true,
            conflicted_paths,
            partial_warning,
            overview: ov,
            refresh_error,
        });
    }

    let combined_lower = format!(
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    )
    .to_ascii_lowercase();

    // 若未跟踪文件恢复失败（如同名文件已存在），Git 可能已应用跟踪改动但保留了 stash 记录。
    if combined_lower.contains("already exists, no checkout")
        || combined_lower.contains("could not restore untracked files")
    {
        if refreshed.is_ok() {
            write_guard.mark_consumed(write_snapshot);
        }
        let stash_kept = git_stash::resolve_stash_ref(git, &ctx.root, reference, operation)
            .ok()
            .flatten()
            .as_deref()
            == Some(expected_commit.as_str());
        let warning = if pop && stash_kept {
            "部分未跟踪文件因工作区已存在同名文件而未能恢复，跟踪改动可能已应用，且该暂存记录已保留在暂存箱中".to_owned()
        } else {
            "部分未跟踪文件因工作区已存在同名文件而未能恢复，请核对工作区改动".to_owned()
        };
        let (ov, refresh_error) = OverviewRefresh::from_result(refreshed).into_parts();
        return Ok(StashActionResult {
            reference: reference.to_owned(),
            conflicted: false,
            conflicted_paths: Vec::new(),
            partial_warning: Some(warning),
            overview: ov,
            refresh_error,
        });
    }

    Err(classify_stash_failure(ctx, reference, operation, &output))
}
