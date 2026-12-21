use crate::error::{CoreError, ErrorKind};
use crate::git::history::ParsedCommitFile;
use crate::git::stash::ParsedStashEntry;
use crate::git::status::validate_oid;
use crate::git::worktree::WorktreeContext;
use crate::git::GitCli;
use crate::history::map_commit_file_status;

use super::super::model::OverviewRefresh;
use super::super::overview;
use super::super::write_locks::ActiveWriteGuard;
use super::{StashEntry, StashFileChange, StashFileSource};

pub(super) fn validate_stash_reference(
    reference: &str,
    operation: &'static str,
) -> Result<(), CoreError> {
    let valid = reference
        .strip_prefix("stash@{")
        .and_then(|rest| rest.strip_suffix('}'))
        .is_some_and(|digits| !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()));
    if !valid {
        return Err(invalid_request(
            operation,
            reference,
            "暂存引用格式无效（应为 stash@{n}）",
            "请从暂存箱列表中选择有效条目后重试",
        ));
    }
    Ok(())
}

pub(super) fn validated_commit_id(raw: &str, operation: &'static str) -> Result<String, CoreError> {
    if raw.is_empty() {
        return Err(invalid_request(
            operation,
            raw,
            "未指定暂存提交 ID",
            "请使用暂存列表返回的完整提交 ID",
        ));
    }
    validate_oid(raw, "暂存提交 ID").map_err(|_| {
        invalid_request(
            operation,
            raw,
            "暂存提交 ID 必须是完整的 40 位或 64 位十六进制值",
            "请使用暂存列表返回的完整提交 ID",
        )
    })?;
    Ok(raw.to_ascii_lowercase())
}

pub(super) fn map_entry(parsed: ParsedStashEntry) -> StashEntry {
    StashEntry {
        index: parsed.index,
        reference: parsed.reference,
        commit_id: parsed.commit_id,
        branch: parsed.branch,
        message: parsed.message,
        created_at: parsed.created_at,
    }
}

pub(super) fn map_stash_file(file: ParsedCommitFile, source: StashFileSource) -> StashFileChange {
    StashFileChange {
        path: file.path,
        original_path: file.original_path,
        status: map_commit_file_status(file.status),
        source,
    }
}

pub(super) fn read_refresh(
    git: &GitCli,
    ctx: &WorktreeContext,
    write_guard: &ActiveWriteGuard,
) -> OverviewRefresh {
    OverviewRefresh::from_result(overview::read_overview_after_write(git, ctx, write_guard))
}

pub(super) fn invalid_request(
    operation: &'static str,
    target: impl Into<String>,
    reason: impl Into<String>,
    next_step: impl Into<String>,
) -> CoreError {
    CoreError::new(
        ErrorKind::InvalidRequest,
        operation,
        target,
        reason,
        next_step,
    )
}
