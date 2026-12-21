use crate::changes::{self, DiffContent, DIFF_PREVIEW_LIMIT_BYTES};
use crate::error::{CoreError, ErrorKind};
use crate::git::branches::parse_affected_paths_from_stderr;
use crate::git::commit as git_commit;
use crate::git::diff::{self, DiffMode};
use crate::git::history::{self, ParsedCommitFile, ParsedCommitStatus};
use crate::git::operations::{self, ParsedOperation};
use crate::git::stash::{self as git_stash, ParsedStashEntry};
use crate::git::status::{self, validate_oid, ParsedFileState, ParsedHead};
use crate::git::worktree::WorktreeContext;
use crate::git::{CommandOutput, GitCli};
use crate::history::CommitFileStatus;

use super::model::WorkspaceOverview;
use super::overview;

const OP_LIST: &str = "读取暂存列表";
const OP_DETAIL: &str = "读取暂存详情";
const OP_DIFF: &str = "读取暂存文件差异";
const OP_CREATE: &str = "创建暂存";
const OP_APPLY: &str = "应用暂存";
const OP_POP: &str = "弹出暂存";
const OP_DROP: &str = "删除暂存";

/// 暂存箱中的单条 Stash 记录。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StashEntry {
    pub index: usize,
    pub reference: String,
    pub commit_id: String,
    pub branch: Option<String>,
    pub message: String,
    pub created_at: i64,
}

/// Stash 中改动文件的来源：跟踪改动（`^1..S`）或未跟踪文件（`empty_tree..^3`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StashFileSource {
    Tracked,
    Untracked,
}

/// 单条 Stash 中的单个改动文件。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StashFileChange {
    pub path: String,
    pub original_path: Option<String>,
    pub status: CommitFileStatus,
    pub source: StashFileSource,
}

/// 单条 Stash 的完整详情：元信息与拆分后的改动文件列表。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StashDetail {
    pub entry: StashEntry,
    pub files: Vec<StashFileChange>,
}

/// 创建 Stash 的请求参数。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CreateStashRequest {
    pub message: Option<String>,
    pub include_untracked: bool,
}

/// Stash 写操作（Create / Apply / Pop / Drop）的结构化返回结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StashActionResult {
    pub reference: String,
    pub conflicted: bool,
    pub conflicted_paths: Vec<String>,
    pub partial_warning: Option<String>,
    pub overview: Option<WorkspaceOverview>,
    pub refresh_error: Option<CoreError>,
}

pub(crate) fn list_stashes(
    git: &GitCli,
    ctx: &WorktreeContext,
) -> Result<Vec<StashEntry>, CoreError> {
    let parsed = git_stash::list_stashes(git, &ctx.root, OP_LIST)?;
    Ok(parsed.into_iter().map(map_entry).collect())
}

pub(crate) fn stash_detail(
    git: &GitCli,
    ctx: &WorktreeContext,
    commit_id: &str,
) -> Result<StashDetail, CoreError> {
    let commit_id = validated_commit_id(commit_id, OP_DETAIL)?;
    history::ensure_commit(git, &ctx.root, &commit_id, OP_DETAIL)?;

    let entries = git_stash::list_stashes(git, &ctx.root, OP_DETAIL)?;
    let entry = entries
        .into_iter()
        .find(|item| item.commit_id == commit_id)
        .map(map_entry)
        .ok_or_else(|| {
            CoreError::new(
                ErrorKind::VersionChanged,
                OP_DETAIL,
                commit_id.clone(),
                "暂存列表中已找不到该暂存记录，可能已被其他操作移除或变更",
                "请刷新暂存箱列表后重新选择",
            )
        })?;

    let parent1 = format!("{commit_id}^1");
    let tracked = history::read_changed_files(git, &ctx.root, &parent1, &commit_id, OP_DETAIL)?;
    let mut files: Vec<StashFileChange> = tracked
        .into_iter()
        .map(|file| map_stash_file(file, StashFileSource::Tracked))
        .collect();

    if git_stash::has_untracked_parent(git, &ctx.root, &commit_id, OP_DETAIL)? {
        let empty_tree = diff::empty_tree_oid(git, &ctx.root, OP_DETAIL)?;
        let parent3 = format!("{commit_id}^3");
        let untracked =
            history::read_changed_files(git, &ctx.root, &empty_tree, &parent3, OP_DETAIL)?;
        files.extend(
            untracked
                .into_iter()
                .map(|file| map_stash_file(file, StashFileSource::Untracked)),
        );
    }

    Ok(StashDetail { entry, files })
}

pub(crate) fn stash_file_diff(
    git: &GitCli,
    ctx: &WorktreeContext,
    commit_id: &str,
    path: &str,
    original_path: Option<&str>,
    source: StashFileSource,
    full_context: bool,
) -> Result<DiffContent, CoreError> {
    if path.is_empty() {
        return Err(invalid_request(
            OP_DIFF,
            path,
            "未指定文件路径",
            "请从暂存文件列表中选择文件后重试",
        ));
    }
    let commit_id = validated_commit_id(commit_id, OP_DIFF)?;
    history::ensure_commit(git, &ctx.root, &commit_id, OP_DIFF)?;

    let (mode, paths, renamed) = match source {
        StashFileSource::Tracked => {
            let mut paths = vec![path.to_owned()];
            let mut renamed = false;
            if let Some(orig) = original_path {
                if !orig.is_empty() && orig != path {
                    paths.insert(0, orig.to_owned());
                    renamed = true;
                }
            }
            (
                DiffMode::CommitToCommit {
                    base: format!("{commit_id}^1"),
                    commit: commit_id,
                },
                paths,
                renamed,
            )
        }
        StashFileSource::Untracked => {
            if !git_stash::has_untracked_parent(git, &ctx.root, &commit_id, OP_DIFF)? {
                return Err(invalid_request(
                    OP_DIFF,
                    path,
                    "该暂存记录不包含未跟踪文件",
                    "请刷新暂存详情后重新选择文件",
                ));
            }
            let empty_tree = diff::empty_tree_oid(git, &ctx.root, OP_DIFF)?;
            (
                DiffMode::CommitToCommit {
                    base: empty_tree,
                    commit: format!("{commit_id}^3"),
                },
                vec![path.to_owned()],
                false,
            )
        }
    };

    let raw = diff::diff_tracked(
        git,
        &ctx.root,
        &mode,
        &paths,
        full_context,
        DIFF_PREVIEW_LIMIT_BYTES,
        OP_DIFF,
    )?;
    Ok(changes::raw_to_content(raw, renamed))
}

pub(crate) fn create_stash(
    git: &GitCli,
    ctx: &WorktreeContext,
    request: CreateStashRequest,
) -> Result<StashActionResult, CoreError> {
    preflight_stash_write(git, ctx, OP_CREATE, true)?;
    let status = status::read_status_with_operation(git, &ctx.root, OP_CREATE)?;
    if let ParsedHead::Unborn { branch } = &status.head {
        return Err(invalid_request(
            OP_CREATE,
            branch.as_str(),
            "当前分支尚无首次提交，暂不支持创建暂存",
            "请先创建首次提交后再使用暂存箱",
        ));
    }
    ensure_no_conflicts(&status.files, ctx, OP_CREATE)?;

    let before_oid = git_stash::resolve_stash_ref(git, &ctx.root, "refs/stash", OP_CREATE)?;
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

    let after_oid = git_stash::resolve_stash_ref(git, &ctx.root, "refs/stash", OP_CREATE)?;
    let stdout_lower = String::from_utf8_lossy(&output.stdout).to_ascii_lowercase();
    if after_oid == before_oid || stdout_lower.contains("no local changes to save") {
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

    let (ov, refresh_error) = read_refresh(git, ctx);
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
) -> Result<StashActionResult, CoreError> {
    apply_or_pop_stash(git, ctx, reference, commit_id, false)
}

pub(crate) fn pop_stash(
    git: &GitCli,
    ctx: &WorktreeContext,
    reference: &str,
    commit_id: &str,
) -> Result<StashActionResult, CoreError> {
    apply_or_pop_stash(git, ctx, reference, commit_id, true)
}

pub(crate) fn drop_stash(
    git: &GitCli,
    ctx: &WorktreeContext,
    reference: &str,
    commit_id: &str,
) -> Result<StashActionResult, CoreError> {
    validate_stash_reference(reference, OP_DROP)?;
    let expected_commit = validated_commit_id(commit_id, OP_DROP)?;
    preflight_stash_write(git, ctx, OP_DROP, false)?;
    verify_stash_target(git, ctx, reference, &expected_commit, OP_DROP)?;

    let output = git_stash::run_stash_drop(git, &ctx.root, reference, OP_DROP)?;
    if !output.success {
        return Err(classify_stash_failure(ctx, reference, OP_DROP, &output));
    }

    let (ov, refresh_error) = read_refresh(git, ctx);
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
) -> Result<StashActionResult, CoreError> {
    let operation = if pop { OP_POP } else { OP_APPLY };
    validate_stash_reference(reference, operation)?;
    let expected_commit = validated_commit_id(commit_id, operation)?;
    preflight_stash_write(git, ctx, operation, true)?;
    let status = status::read_status_with_operation(git, &ctx.root, operation)?;
    ensure_no_conflicts(&status.files, ctx, operation)?;
    verify_stash_target(git, ctx, reference, &expected_commit, operation)?;

    let output = if pop {
        git_stash::run_stash_pop(git, &ctx.root, reference, operation)?
    } else {
        git_stash::run_stash_apply(git, &ctx.root, reference, operation)?
    };

    if output.success {
        let (ov, refresh_error) = read_refresh(git, ctx);
        return Ok(StashActionResult {
            reference: reference.to_owned(),
            conflicted: false,
            conflicted_paths: Vec::new(),
            partial_warning: None,
            overview: ov,
            refresh_error,
        });
    }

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
        let partial_warning = if pop {
            Some("应用暂存时产生冲突，该暂存记录已保留在暂存箱中，未自动删除".to_owned())
        } else {
            None
        };
        let (ov, refresh_error) = split_refresh(refreshed);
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
        let (ov, refresh_error) = split_refresh(refreshed);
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

fn preflight_stash_write(
    git: &GitCli,
    ctx: &WorktreeContext,
    operation: &'static str,
    check_ongoing_op: bool,
) -> Result<(), CoreError> {
    let _ = git;
    if check_ongoing_op {
        if let Some(op) = operations::detect_operation(&ctx.git_dir) {
            return Err(invalid_request(
                operation,
                ctx.root.display().to_string(),
                format!(
                    "仓库正在进行{}操作，暂不允许{}",
                    operation_name(op),
                    operation
                ),
                "请先完成或中止当前 Git 操作后再试",
            ));
        }
    }
    if let Some(lock_path) = git_commit::find_stash_lock_file(ctx) {
        return Err(git_commit::locked_error(operation, &ctx.root, &lock_path));
    }
    Ok(())
}

fn ensure_no_conflicts(
    files: &[status::ParsedFile],
    ctx: &WorktreeContext,
    operation: &'static str,
) -> Result<(), CoreError> {
    if files
        .iter()
        .any(|file| matches!(file.state, ParsedFileState::Unmerged { .. }))
    {
        return Err(invalid_request(
            operation,
            ctx.root.display().to_string(),
            format!("工作树存在未解决冲突，暂不允许{operation}"),
            "请先解决所有文件冲突后再试",
        ));
    }
    Ok(())
}

fn verify_stash_target(
    git: &GitCli,
    ctx: &WorktreeContext,
    reference: &str,
    expected_commit: &str,
    operation: &'static str,
) -> Result<(), CoreError> {
    let current = git_stash::resolve_stash_ref(git, &ctx.root, reference, operation)?;
    if current.as_deref() != Some(expected_commit) {
        return Err(CoreError::new(
            ErrorKind::VersionChanged,
            operation,
            reference,
            "暂存列表已发生变化，目标引用指向的提交与预期不一致，已阻止错位操作",
            "请刷新暂存箱列表后重新确认并操作",
        ));
    }
    Ok(())
}

fn classify_stash_failure(
    ctx: &WorktreeContext,
    target: &str,
    operation: &'static str,
    output: &CommandOutput,
) -> CoreError {
    if let Some(lock_path) = git_commit::find_stash_lock_file(ctx) {
        return git_commit::locked_error(operation, &ctx.root, &lock_path)
            .with_stderr(&output.stderr);
    }
    let paths = parse_affected_paths_from_stderr(&output.stderr);
    let lower = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();

    if !paths.is_empty()
        || lower.contains("would be overwritten by merge")
        || lower.contains("would be overwritten by checkout")
        || lower.contains("local changes to the following files")
        || lower.contains("untracked working tree files would be overwritten")
    {
        return CoreError::new(
            ErrorKind::LocalChangesBlocked,
            operation,
            target,
            "本地未提交改动或未跟踪文件会被暂存恢复覆盖，已中止操作",
            "请先提交、暂存或清理受影响文件后再试",
        )
        .with_paths(paths)
        .with_stderr(&output.stderr);
    }

    if lower.contains("unable to create") && lower.contains(".lock") {
        return CoreError::new(
            ErrorKind::GitLocked,
            operation,
            target,
            format!("Git 锁文件被占用，未能完成{operation}"),
            "等待其他 Git 操作结束后重试",
        )
        .with_stderr(&output.stderr);
    }

    CoreError::new(
        ErrorKind::GitCommandFailed,
        operation,
        target,
        format!("{operation}失败（{}）", output.exit_description()),
        "展开诊断输出查看 Git 原始错误并处理后重试",
    )
    .with_paths(paths)
    .with_stderr(&output.stderr)
}

fn validate_stash_reference(reference: &str, operation: &'static str) -> Result<(), CoreError> {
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

fn validated_commit_id(raw: &str, operation: &'static str) -> Result<String, CoreError> {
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

fn map_entry(parsed: ParsedStashEntry) -> StashEntry {
    StashEntry {
        index: parsed.index,
        reference: parsed.reference,
        commit_id: parsed.commit_id,
        branch: parsed.branch,
        message: parsed.message,
        created_at: parsed.created_at,
    }
}

fn map_stash_file(file: ParsedCommitFile, source: StashFileSource) -> StashFileChange {
    StashFileChange {
        path: file.path,
        original_path: file.original_path,
        status: match file.status {
            ParsedCommitStatus::Added => CommitFileStatus::Added,
            ParsedCommitStatus::Modified => CommitFileStatus::Modified,
            ParsedCommitStatus::Deleted => CommitFileStatus::Deleted,
            ParsedCommitStatus::Renamed => CommitFileStatus::Renamed,
            ParsedCommitStatus::Copied => CommitFileStatus::Copied,
            ParsedCommitStatus::TypeChanged => CommitFileStatus::TypeChanged,
        },
        source,
    }
}

fn read_refresh(
    git: &GitCli,
    ctx: &WorktreeContext,
) -> (Option<WorkspaceOverview>, Option<CoreError>) {
    split_refresh(overview::read_overview_with_context(git, ctx))
}

fn split_refresh(
    result: Result<WorkspaceOverview, CoreError>,
) -> (Option<WorkspaceOverview>, Option<CoreError>) {
    match result {
        Ok(ov) => (Some(ov), None),
        Err(err) => (None, Some(err)),
    }
}

fn operation_name(op: ParsedOperation) -> &'static str {
    match op {
        ParsedOperation::Merge => "合并 (Merge)",
        ParsedOperation::Rebase => "变基 (Rebase)",
        ParsedOperation::CherryPick => "挑选提交 (Cherry-pick)",
        ParsedOperation::Revert => "回退提交 (Revert)",
    }
}

fn invalid_request(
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
