use std::path::Path;

use crate::commit::{self, FileCommitEligibility};
use crate::error::CoreError;
use crate::git::branches::{self, ParsedBranch};
use crate::git::operations::{self, ParsedOperation};
use crate::git::status::{
    self, ParsedCode, ParsedFile, ParsedFileState, ParsedHead, ParsedStatus, ParsedUpstream,
};
use crate::git::worktree::{self, WorktreeContext};
use crate::git::GitCli;

use super::model::{
    AheadBehind, FileKind, FileState, FileStatus, Head, LocalBranch, OngoingOperation, StatusCode,
    UpstreamTracking, WorkspaceOverview,
};
use super::write_locks::ActiveWriteGuard;

pub(crate) fn read_file_eligibility(
    git: &GitCli,
    root: &Path,
    path: &str,
) -> Result<FileCommitEligibility, CoreError> {
    const OPERATION: &str = "读取文件提交资格";
    if path.is_empty() {
        return Err(super::write_ops::invalid_path(path, OPERATION, "未指定文件路径"));
    }
    read_overview(git, root)?
        .files
        .into_iter()
        .find(|file| file.path == path)
        .map(|file| file.eligibility)
        .ok_or_else(|| {
            super::write_ops::invalid_path(path, OPERATION, "当前工作树状态中没有该文件")
        })
}

pub(crate) fn read_overview(git: &GitCli, root: &Path) -> Result<WorkspaceOverview, CoreError> {
    const OPERATION: &str = "刷新工作树概览";
    let ctx = worktree::validate_and_resolve_paths(git, root, OPERATION)?;
    read_overview_with_context(git, &ctx)
}

/// 复用已解析的 `WorktreeContext` 执行只读工作树概览读取，不推进监听事件消费水位。
pub(crate) fn read_overview_with_context(
    git: &GitCli,
    ctx: &WorktreeContext,
) -> Result<WorkspaceOverview, CoreError> {
    let stamp_before = git.capture_overview_status_stamp(&ctx.git_dir, &ctx.git_common_dir);
    let (status, branch_list) = if let Some(fast_branches) =
        branches::try_read_local_branches_fast(git, ctx)
    {
        let status = status::read_status(git, &ctx.root)?;
        (status, fast_branches)
    } else {
        let (status_res, branches_res) = std::thread::scope(|scope| {
            let branches_handle = scope.spawn(|| branches::read_local_branches(git, &ctx.root));
            let status_res = status::read_status(git, &ctx.root);
            let branches_res = match branches_handle.join() {
                Ok(res) => res,
                Err(payload) => std::panic::resume_unwind(payload),
            };
            (status_res, branches_res)
        });
        (status_res?, branches_res?)
    };
    if let Some(before) = stamp_before {
        if let Some(after) = git.capture_overview_status_stamp(&ctx.git_dir, &ctx.git_common_dir) {
            if before == after {
                git.cache_overview_status(&ctx.root, after, status.head.clone(), &status.files);
            }
        }
    }
    let operation = operations::detect_operation(git, &ctx.root, &ctx.git_dir);
    Ok(assemble_overview(status, branch_list, operation))
}

/// 仅限持有工作树写锁的写入流末尾调用：先记录读取前事件序号，读取成功后推进消费水位，
/// 确保并发只读概览查询不会误吞外部文件变更的监听事件。
pub(crate) fn read_overview_after_write(
    git: &GitCli,
    ctx: &WorktreeContext,
    write_guard: &ActiveWriteGuard,
) -> Result<WorkspaceOverview, CoreError> {
    let write_snapshot = write_guard.current_seq();
    let assembled = read_overview_with_context(git, ctx)?;
    write_guard.mark_consumed(write_snapshot);
    Ok(assembled)
}

fn assemble_overview(
    status: ParsedStatus,
    branch_list: Vec<ParsedBranch>,
    parsed_operation: Option<ParsedOperation>,
) -> WorkspaceOverview {
    let eligibilities = commit::evaluate_status_files(&status, parsed_operation);
    let current_branch = status.current_branch_name().map(str::to_owned);
    let head_upstream = match &status.head {
        ParsedHead::Branch { upstream, .. } => upstream.clone(),
        ParsedHead::Unborn { .. } | ParsedHead::Detached { .. } => None,
    };
    let head = map_head(status.head);
    let branches = branch_list
        .into_iter()
        .map(|branch| {
            let is_current = current_branch.as_deref() == Some(branch.name.as_str());
            let upstream = if is_current {
                head_upstream.clone().or(branch.upstream)
            } else {
                branch.upstream
            };
            LocalBranch {
                is_current,
                name: branch.name,
                commit: branch.commit,
                upstream: upstream.and_then(map_upstream),
            }
        })
        .collect();
    let files = status
        .files
        .into_iter()
        .zip(eligibilities)
        .map(|(file, eligibility)| map_file(file, eligibility))
        .collect();
    WorkspaceOverview {
        head,
        branches,
        operation: parsed_operation.map(map_operation),
        files,
    }
}

fn map_head(head: ParsedHead) -> Head {
    match head {
        ParsedHead::Unborn { branch } => Head::Unborn { branch },
        ParsedHead::Branch {
            name,
            commit,
            upstream,
        } => Head::Branch {
            name,
            commit,
            upstream: upstream.and_then(map_upstream),
        },
        ParsedHead::Detached { commit } => Head::Detached { commit },
    }
}

fn map_upstream(upstream: ParsedUpstream) -> Option<UpstreamTracking> {
    let name = upstream.name;
    if name.is_empty() {
        return None;
    }
    Some(UpstreamTracking {
        name,
        ahead_behind: upstream
            .ahead_behind
            .map(|(ahead, behind)| AheadBehind { ahead, behind }),
    })
}

fn map_operation(operation: ParsedOperation) -> OngoingOperation {
    match operation {
        ParsedOperation::Merge => OngoingOperation::Merge,
        ParsedOperation::Rebase => OngoingOperation::Rebase,
        ParsedOperation::CherryPick => OngoingOperation::CherryPick,
        ParsedOperation::Revert => OngoingOperation::Revert,
    }
}

fn map_file(file: ParsedFile, eligibility: commit::FileCommitEligibility) -> FileStatus {
    let kind = if file.submodule {
        FileKind::Submodule
    } else if file.path.ends_with('/') {
        FileKind::Directory
    } else {
        FileKind::Regular
    };
    FileStatus {
        path: file.path,
        original_path: file.original_path,
        kind,
        eligibility,
        state: match file.state {
            ParsedFileState::Changed { index, worktree } => FileState::Changed {
                index: map_code(index),
                worktree: map_code(worktree),
            },
            ParsedFileState::Untracked => FileState::Untracked,
            ParsedFileState::Unmerged { index, worktree } => FileState::Unmerged {
                index: map_code(index),
                worktree: map_code(worktree),
            },
        },
    }
}

fn map_code(code: ParsedCode) -> StatusCode {
    match code {
        ParsedCode::Unchanged => StatusCode::Unchanged,
        ParsedCode::Modified => StatusCode::Modified,
        ParsedCode::Added => StatusCode::Added,
        ParsedCode::Deleted => StatusCode::Deleted,
        ParsedCode::Renamed => StatusCode::Renamed,
        ParsedCode::Copied => StatusCode::Copied,
        ParsedCode::TypeChanged => StatusCode::TypeChanged,
        ParsedCode::Unmerged => StatusCode::Unmerged,
        ParsedCode::Untracked => StatusCode::Untracked,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::process::Command;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    use crate::settings::RepositoryId;
    use crate::watch::{EventCoalescer, PollAction, WatchConfig, WatchMode};
    use crate::workspace::write_locks::acquire_worktree_write;
    use crate::write_state::write_state_for;

    fn temp_repo() -> std::path::PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "yug-git-overview-wm-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        let out = Command::new("git")
            .current_dir(&dir)
            .args(["init", "-q"])
            .output()
            .unwrap();
        assert!(out.status.success());
        crate::paths::canonicalize_existing(&dir).unwrap()
    }

    #[test]
    fn concurrent_read_only_overview_does_not_advance_consumed_seq_or_drop_pending_events() {
        let repo = temp_repo();
        let git = GitCli::new();
        let ctx = worktree::validate_and_resolve_paths(&git, &repo, "测试概览").unwrap();
        let write_state = write_state_for(&ctx.root);
        let id: RepositoryId =
            serde_json::from_value(serde_json::Value::String("repo-1".to_owned())).unwrap();
        let mut coalescer = EventCoalescer::new(id, WatchMode::Active, WatchConfig::default());
        let start = Instant::now();

        // 模拟进行中的写操作持有写锁，同时外部编辑触发 watcher 事件
        let guard = acquire_worktree_write(&ctx.root, "模拟推送").unwrap();
        let external_seq = write_state.next_event_seq();
        coalescer.record_worktree_path(start, external_seq, "external_edit.txt".to_owned(), false);

        // 并发只读概览查询不得推进 consumed_seq
        read_overview(&git, &ctx.root).expect("concurrent read-only overview");
        assert_eq!(write_state.consumed_seq(), 0);

        // 写操作失败释放写锁（未调用 read_overview_after_write）
        drop(guard);

        // 防抖窗口结束后，挂起的外部编辑事件必须照常发射
        let after_debounce = start + Duration::from_secs(1);
        match coalescer.poll(after_debounce, &write_state, Some(false)) {
            PollAction::Emit(event) => {
                assert!(event.worktree_changed);
                assert!(event.touched_paths.iter().any(|p| p == "external_edit.txt"));
            }
            other => panic!("expected Emit for pending external edit, got {other:?}"),
        }

        // 写锁持有者自身调用 read_overview_after_write 时应正常推进水位
        let guard2 = acquire_worktree_write(&ctx.root, "模拟提交").unwrap();
        let self_seq = write_state.next_event_seq();
        coalescer.record_worktree_path(
            after_debounce + Duration::from_secs(2),
            self_seq,
            "self_write.txt".to_owned(),
            false,
        );
        read_overview_after_write(&git, &ctx, &guard2).expect("write-owned overview refresh");
        assert_eq!(write_state.consumed_seq(), self_seq);
        drop(guard2);

        assert!(matches!(
            coalescer.poll(
                after_debounce + Duration::from_secs(5),
                &write_state,
                Some(false)
            ),
            PollAction::Idle
        ));

        let _ = fs::remove_dir_all(&repo);
    }
}
