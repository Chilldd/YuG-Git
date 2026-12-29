use std::path::Path;

use crate::error::CoreError;
use crate::git::branches;
use crate::git::history;
use crate::git::GitCli;

use super::cache::HistoryCache;
use super::model::{HistoryPage, HistoryRequest, HistoryScope};

mod detail;
mod list;
mod shared;
mod topo;

pub(crate) use detail::{read_commit_detail, read_commit_file_diff, read_commit_file_diff_with_limit};
use list::{read_all_branches_history, read_single_start_history};
use shared::{invalid_request, resolve_worktree_context, validated_commit_id};

pub(crate) const OPERATION_HISTORY: &str = "读取本地历史";
pub(super) const OPERATION_DETAIL: &str = "读取提交详情";
pub(super) const OPERATION_DIFF: &str = "读取文件历史差异";
pub(crate) const MAX_HISTORY_SEARCH_SCAN: usize = 50_000;

pub(crate) fn read_history(
    git: &GitCli,
    cache: &HistoryCache,
    root: &Path,
    request: HistoryRequest,
) -> Result<HistoryPage, CoreError> {
    let ctx = resolve_worktree_context(git, cache, root, OPERATION_HISTORY)?;
    let HistoryRequest {
        start_commit,
        scope,
        query,
        offset,
        limit,
    } = request;
    if limit == 0 {
        return Err(invalid_request(
            OPERATION_HISTORY,
            ctx.root.display().to_string(),
            "每页提交数量必须大于 0",
            "将每页数量设置为大于 0 的整数",
        ));
    }
    let next_offset = offset.checked_add(limit).ok_or_else(|| {
        invalid_request(
            OPERATION_HISTORY,
            ctx.root.display().to_string(),
            "分页参数超出范围",
            "减小偏移量或每页数量后重试",
        )
    })?;
    if limit.checked_add(1).is_none() {
        return Err(invalid_request(
            OPERATION_HISTORY,
            ctx.root.display().to_string(),
            "每页提交数量过大",
            "减小每页数量后重试",
        ));
    }

    let trimmed_query = query
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty());

    match scope {
        HistoryScope::AllBranches => {
            read_all_branches_history(git, cache, &ctx, trimmed_query, offset, limit, next_offset)
        }
        HistoryScope::Branch(branch_name) => {
            let trimmed_branch = branch_name.trim();
            if trimmed_branch.is_empty() {
                return Err(invalid_request(
                    OPERATION_HISTORY,
                    branch_name,
                    "未指定要查询历史的本地分支名称",
                    "请选择一个有效的本地分支",
                ));
            }
            let fixed_start = match start_commit.as_deref() {
                Some(raw) => Some(validated_commit_id(raw, OPERATION_HISTORY)?),
                None => {
                    let oid = branches::resolve_local_branch_commit_in_context(
                        git,
                        &ctx,
                        trimmed_branch,
                        OPERATION_HISTORY,
                    )?;
                    match oid {
                        Some(commit_id) => Some(commit_id),
                        None => {
                            return Err(invalid_request(
                                OPERATION_HISTORY,
                                trimmed_branch,
                                format!("本地分支 {trimmed_branch} 不存在"),
                                "请刷新分支列表后重新选择",
                            ));
                        }
                    }
                }
            };
            read_single_start_history(
                git,
                cache,
                &ctx,
                fixed_start,
                start_commit.is_some(),
                trimmed_query,
                offset,
                limit,
                next_offset,
            )
        }
        HistoryScope::CurrentHead => {
            let fixed_start = match start_commit.as_deref() {
                Some(raw) => Some(validated_commit_id(raw, OPERATION_HISTORY)?),
                None => history::resolve_head_commit_in_context(git, &ctx, OPERATION_HISTORY)?,
            };
            read_single_start_history(
                git,
                cache,
                &ctx,
                fixed_start,
                start_commit.is_some(),
                trimmed_query,
                offset,
                limit,
                next_offset,
            )
        }
    }
}
