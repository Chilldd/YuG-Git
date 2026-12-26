use std::fs;
use std::io::ErrorKind as IoErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::error::{CoreError, ErrorKind};
use crate::git::diff::{self, DiffMode, RawDiff};
use crate::git::history::ParsedCommitStatus;
use crate::git::status::{self, ParsedCode, ParsedFile, ParsedFileState, ParsedHead, ParsedStatus};
use crate::git::worktree::{self, WorktreeContext};
use crate::git::GitCli;

use super::model::{DiffComparison, DiffContent, FileDiff, DIFF_PREVIEW_LIMIT_BYTES};

const OPERATION: &str = "读取文件差异";

pub(crate) fn read_file_diff(
    git: &GitCli,
    root: &Path,
    path: &str,
    comparison: DiffComparison,
    full_context: bool,
) -> Result<FileDiff, CoreError> {
    let ctx = worktree::validate_and_resolve_paths(git, root, OPERATION)?;
    if path.is_empty() {
        return Err(invalid_request(path, "未指定文件路径"));
    }
    let target_full_path = join_relative_path(&ctx.root, path);
    let diff_stamp_before = git.capture_worktree_diff_stamp(
        &ctx.root,
        &ctx.git_dir,
        &ctx.git_common_dir,
        &target_full_path,
    );
    if let Some(stamp) = diff_stamp_before.as_ref() {
        if let Some(cached) =
            git.cached_worktree_diff(&ctx.root, path, comparison, full_context, stamp)
        {
            return Ok(cached);
        }
    }
    let result = if let Some(fast) = try_read_file_diff_from_overview_snapshot(
        git,
        &ctx,
        path,
        comparison,
        full_context,
    )? {
        fast
    } else {
        read_file_diff_via_status(git, &ctx, path, comparison, full_context, DIFF_PREVIEW_LIMIT_BYTES)?
    };
    if let Some(before) = diff_stamp_before {
        if let Some(after) = git.capture_worktree_diff_stamp(
            &ctx.root,
            &ctx.git_dir,
            &ctx.git_common_dir,
            &target_full_path,
        ) {
            if before == after {
                git.cache_worktree_diff(
                    &ctx.root,
                    comparison,
                    full_context,
                    after,
                    result.clone(),
                );
            }
        }
    }
    Ok(result)
}

/// 审阅复核及显式扩大预览均绕过状态与差异缓存。
pub(crate) fn read_file_diff_uncached(
    git: &GitCli,
    root: &Path,
    path: &str,
    comparison: DiffComparison,
    full_context: bool,
    large: bool,
) -> Result<FileDiff, CoreError> {
    let ctx = worktree::validate_and_resolve_paths(git, root, OPERATION)?;
    if path.is_empty() {
        return Err(invalid_request(path, "未指定文件路径"));
    }
    let limit = if large { super::model::DIFF_LARGE_LIMIT_BYTES } else { DIFF_PREVIEW_LIMIT_BYTES };
    read_file_diff_via_status(git, &ctx, path, comparison, full_context, limit)
}

fn read_file_diff_via_status(
    git: &GitCli,
    ctx: &WorktreeContext,
    path: &str,
    comparison: DiffComparison,
    full_context: bool,
    limit: usize,
) -> Result<FileDiff, CoreError> {
    let status = status::read_status_for_path(git, &ctx.root, path, OPERATION)?;
    let mut file = status
        .files
        .iter()
        .find(|file| file.path == path)
        .cloned()
        .ok_or_else(|| invalid_request(path, "当前工作树状态中没有该文件"))?;
    reconcile_staged_rename(git, ctx, &status.head, &mut file, true, OPERATION)?;
    let content = build_content(git, &ctx.root, &status, &file, comparison, full_context, limit)?;
    Ok(FileDiff {
        path: file.path,
        original_path: file.original_path,
        comparison,
        content,
    })
}

/// 当工作树刚刚执行过 `overview()` 且 `(HEAD, index, config)` 元数据指纹完全未变时，
/// 直接复用概览已解析出的文件状态，免去每次点击文件重复派生 `git status -- <path>`
/// 与 `status.renames` 配置查询子进程。
///
/// 若复用快照读取出的差异为空文本，或未跟踪文件在磁盘上已变动为非普通文件/不存在，
/// 立即回退标准 `read_status_for_path` 复核，保证文件恢复干净或被删除后的错误语义 100% 一致。
fn try_read_file_diff_from_overview_snapshot(
    git: &GitCli,
    ctx: &WorktreeContext,
    path: &str,
    comparison: DiffComparison,
    full_context: bool,
) -> Result<Option<FileDiff>, CoreError> {
    let Some(stamp) = git.capture_overview_status_stamp(&ctx.git_dir, &ctx.git_common_dir) else {
        return Ok(None);
    };
    let Some((head, file)) = git.cached_overview_file(&ctx.root, &stamp, path) else {
        return Ok(None);
    };
    if file.submodule || file.path.ends_with('/') {
        return Ok(None);
    }
    match &file.state {
        ParsedFileState::Unmerged { .. } => return Ok(None),
        ParsedFileState::Changed {
            worktree: ParsedCode::Untracked,
            ..
        } => return Ok(None),
        ParsedFileState::Untracked => {
            if comparison == DiffComparison::HeadToIndex {
                // 即使未跟踪文件被删，若文件已不存在应走 status 报错；先确认磁盘文件仍存在。
                let full_path = join_relative_path(&ctx.root, &file.path);
                let Ok(meta) = fs::symlink_metadata(&full_path) else {
                    return Ok(None);
                };
                if !meta.file_type().is_file() {
                    return Ok(None);
                }
                return Ok(Some(FileDiff {
                    path: file.path,
                    original_path: file.original_path,
                    comparison,
                    content: empty_text(),
                }));
            }
            let full_path = join_relative_path(&ctx.root, &file.path);
            let Ok(meta) = fs::symlink_metadata(&full_path) else {
                return Ok(None);
            };
            if !meta.file_type().is_file() {
                return Ok(None);
            }
            let raw = diff::diff_added_file_fast(&full_path, &file.path, DIFF_PREVIEW_LIMIT_BYTES)
                .map_err(|error| {
                    CoreError::new(
                        ErrorKind::GitCommandFailed,
                        OPERATION,
                        &file.path,
                        format!("无法读取未跟踪文件内容：{error}"),
                        "确认文件权限或路径可访问后重试",
                    )
                })?;
            return Ok(Some(FileDiff {
                path: file.path,
                original_path: file.original_path,
                comparison,
                content: raw_to_content(raw, false),
            }));
        }
        ParsedFileState::Changed { .. } => {
            let synthetic_status = ParsedStatus {
                head,
                files: vec![file.clone()],
            };
            let content =
                build_content(git, &ctx.root, &synthetic_status, &file, comparison, full_context, DIFF_PREVIEW_LIMIT_BYTES)?;
            if matches!(&content, DiffContent::Text { patch, .. } if patch.is_empty()) {
                // 若返回空补丁，可能文件在工作区已被还原为干净状态；回退 status 复核确保不误返回空文本。
                return Ok(None);
            }
            Ok(Some(FileDiff {
                path: file.path,
                original_path: file.original_path,
                comparison,
                content,
            }))
        }
    }
}

fn join_relative_path(root: &Path, relative: &str) -> PathBuf {
    let mut full_path = PathBuf::from(root);
    for segment in relative.split('/') {
        full_path.push(segment);
    }
    full_path
}

/// 单路径 `git status -- <path>` 无法跨路径匹配暂存区重命名/复制；
/// 仅当存在 HEAD 提交且暂存区状态为 Added/Deleted 时，用不扫描工作树的 `diff --cached --name-status` 校正。
/// 连续只读预览时按 `(HEAD, .git/index, config)` 强元数据指纹复用扫描结果，避免每次点击重复全量扫描暂存区。
pub(super) fn reconcile_staged_rename(
    git: &GitCli,
    ctx: &WorktreeContext,
    head: &ParsedHead,
    file: &mut ParsedFile,
    allow_cache: bool,
    operation: &'static str,
) -> Result<(), CoreError> {
    let head_oid = match head {
        ParsedHead::Unborn { .. } => return Ok(()),
        ParsedHead::Branch { commit, .. } | ParsedHead::Detached { commit } => commit.as_str(),
    };
    let ParsedFileState::Changed { index, worktree } = file.state else {
        return Ok(());
    };
    if !matches!(index, ParsedCode::Added | ParsedCode::Deleted) {
        return Ok(());
    }
    // 全局配置和条件包含文件可以独立于索引变化。禁用检测时保留单路径状态，
    // 不读取之前开启检测时缓存的重命名结果，也不需要扫描整个暂存区。
    if !diff::status_rename_detection_enabled(git, &ctx.root, operation)? {
        return Ok(());
    }
    let stamp = if allow_cache {
        git.capture_staged_scan_stamp(head_oid, &ctx.git_dir, &ctx.git_common_dir)
    } else {
        None
    };
    let cached = stamp
        .as_ref()
        .and_then(|key| git.cached_staged_scan(&ctx.root, key));
    let staged = if let Some(entries) = cached {
        entries
    } else {
        let entries = Arc::new(diff::read_staged_renames(git, &ctx.root, operation)?);
        if let Some(key) = stamp {
            git.cache_staged_scan(&ctx.root, key, Arc::clone(&entries));
        }
        entries
    };
    match index {
        ParsedCode::Added => {
            if let Some(entry) = staged.iter().find(|entry| entry.path == file.path) {
                match entry.status {
                    ParsedCommitStatus::Renamed => {
                        file.original_path = entry.original_path.clone();
                        file.state = ParsedFileState::Changed {
                            index: ParsedCode::Renamed,
                            worktree,
                        };
                    }
                    ParsedCommitStatus::Copied => {
                        file.original_path = entry.original_path.clone();
                        file.state = ParsedFileState::Changed {
                            index: ParsedCode::Copied,
                            worktree,
                        };
                    }
                    _ => {}
                }
            }
        }
        ParsedCode::Deleted => {
            let is_rename_source = staged.iter().any(|entry| {
                entry.status == ParsedCommitStatus::Renamed
                    && entry.original_path.as_deref() == Some(file.path.as_str())
            });
            if is_rename_source {
                if worktree == ParsedCode::Untracked {
                    file.state = ParsedFileState::Untracked;
                } else {
                    return Err(CoreError::new(
                        ErrorKind::InvalidRequest,
                        operation,
                        &file.path,
                        "当前工作树状态中没有该文件",
                        "刷新文件列表后重新选择文件",
                    ));
                }
            }
        }
        _ => {}
    }
    Ok(())
}

fn build_content(
    git: &GitCli,
    root: &Path,
    status: &ParsedStatus,
    file: &ParsedFile,
    comparison: DiffComparison,
    full_context: bool,
    limit: usize,
) -> Result<DiffContent, CoreError> {
    if file.submodule {
        return Ok(DiffContent::Limited {
            reason: "子模块本期只读，不提供文本差异预览".to_owned(),
        });
    }
    if file.path.ends_with('/') {
        return Ok(DiffContent::Limited {
            reason: "未跟踪目录（如嵌套 Git 仓库）不提供文件差异预览".to_owned(),
        });
    }
    match &file.state {
        ParsedFileState::Unmerged { .. } => Ok(DiffContent::Limited {
            reason: "该文件存在未解决冲突，本期不提供差异预览".to_owned(),
        }),
        ParsedFileState::Untracked => match comparison {
            DiffComparison::HeadToIndex => Ok(empty_text()),
            DiffComparison::HeadToWorktree | DiffComparison::IndexToWorktree => {
                added_file_content(git, root, file, full_context, limit)
            }
        },
        ParsedFileState::Changed {
            worktree: ParsedCode::Untracked,
            ..
        } => {
            match comparison {
                DiffComparison::HeadToIndex => tracked_diff_content(
                    git,
                    root,
                    status,
                    file,
                    &DiffMode::HeadToIndex,
                    full_context,
                    limit,
                ),
                DiffComparison::IndexToWorktree => added_file_content(git, root, file, full_context, limit),
                DiffComparison::HeadToWorktree => Ok(DiffContent::Limited {
                    reason: "该路径在暂存区已删除、工作区又出现同名未跟踪文件，请分别查看 HEAD 到暂存区和暂存区到工作区的差异".to_owned(),
                }),
            }
        }
        ParsedFileState::Changed { .. } => match comparison {
            DiffComparison::HeadToIndex => {
                tracked_diff_content(git, root, status, file, &DiffMode::HeadToIndex, full_context, limit)
            }
            DiffComparison::IndexToWorktree => tracked_diff_content(
                git,
                root,
                status,
                file,
                &DiffMode::IndexToWorktree,
                full_context,
                limit,
            ),
            DiffComparison::HeadToWorktree => {
                let mode = match &status.head {
                    ParsedHead::Unborn { .. } => DiffMode::HeadToWorktree {
                        base: diff::empty_tree_oid(git, root, OPERATION)?,
                    },
                    ParsedHead::Branch { commit, .. } | ParsedHead::Detached { commit } => {
                        DiffMode::HeadToWorktree {
                            base: commit.clone(),
                        }
                    }
                };
                tracked_diff_content(git, root, status, file, &mode, full_context, limit)
            }
        },
    }
}

fn tracked_diff_content(
    git: &GitCli,
    root: &Path,
    status: &ParsedStatus,
    file: &ParsedFile,
    mode: &DiffMode,
    full_context: bool,
    limit: usize,
) -> Result<DiffContent, CoreError> {
    let paths = diff_paths(file);
    let excluded_paths = if diff::needs_nested_exclusions(&paths) {
        collect_worktree_nested_exclusions(git, root, status, &paths, OPERATION)?
    } else {
        Vec::new()
    };
    let raw = diff::diff_tracked_exact(
        git,
        root,
        mode,
        &paths,
        &excluded_paths,
        full_context,
        limit,
        OPERATION,
    )?;
    Ok(raw_to_content_with_limit(raw, file.original_path.is_some(), limit))
}

fn collect_worktree_nested_exclusions(
    git: &GitCli,
    root: &Path,
    status: &ParsedStatus,
    targets: &[String],
    operation: &'static str,
) -> Result<Vec<String>, CoreError> {
    let mut candidates: Vec<String> = status.files.iter().map(|item| item.path.clone()).collect();
    for parent in targets {
        if diff::glob_exact_path(parent).is_some() {
            continue;
        }
        if !targets.iter().any(|other| diff::is_nested_under(other, parent)) {
            continue;
        }
        let parent_status = status::read_status_for_path(git, root, parent, operation)?;
        for item in parent_status.files {
            if !candidates.contains(&item.path) {
                candidates.push(item.path);
            }
        }
    }
    Ok(candidates)
}

fn added_file_content(
    git: &GitCli,
    root: &Path,
    file: &ParsedFile,
    full_context: bool,
    limit: usize,
) -> Result<DiffContent, CoreError> {
    let mut full_path = PathBuf::from(root);
    for segment in file.path.split('/') {
        full_path.push(segment);
    }
    let metadata = match fs::symlink_metadata(&full_path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == IoErrorKind::NotFound => {
            return Ok(DiffContent::Limited {
                reason: "文件在工作区中已不存在，无法显示文本差异预览".to_owned(),
            });
        }
        Err(error) => {
            return Err(CoreError::new(
                ErrorKind::GitCommandFailed,
                OPERATION,
                &file.path,
                format!("无法读取未跟踪文件元数据：{error}"),
                "确认文件权限或路径可访问后重试",
            ));
        }
    };
    let file_type = metadata.file_type();
    if file_type.is_symlink() {
        return Ok(DiffContent::Limited {
            reason: "未跟踪符号链接不提供文本差异预览".to_owned(),
        });
    }
    if !file_type.is_file() {
        return Ok(DiffContent::Limited {
            reason: "未跟踪非普通文件不提供文本差异预览".to_owned(),
        });
    }
    if git.allows_direct_git_fast_path() {
        if let Ok(raw) =
            diff::diff_added_file_fast(&full_path, &file.path, limit)
        {
            return Ok(raw_to_content_with_limit(raw, false, limit));
        }
    }
    let raw = diff::diff_added_file(
        git,
        root,
        &file.path,
        full_context,
        limit,
        OPERATION,
    )?;
    Ok(raw_to_content_with_limit(raw, false, limit))
}

fn diff_paths(file: &ParsedFile) -> Vec<String> {
    let mut paths = vec![file.path.clone()];
    if let Some(original_path) = &file.original_path {
        if original_path != &file.path {
            paths.push(original_path.clone());
        }
    }
    paths
}

pub(crate) fn raw_to_content(raw: RawDiff, renamed: bool) -> DiffContent {
    raw_to_content_with_limit(raw, renamed, DIFF_PREVIEW_LIMIT_BYTES)
}

pub(crate) fn raw_to_content_with_limit(raw: RawDiff, renamed: bool, limit: usize) -> DiffContent {
    if raw.is_binary {
        let summary = if renamed {
            "二进制文件已重命名或修改，无法显示文本差异".to_owned()
        } else {
            "二进制文件内容发生变化，无法显示文本差异".to_owned()
        };
        return DiffContent::Binary { summary };
    }
    text_content(&raw.bytes, raw.truncated, limit)
}

fn text_content(bytes: &[u8], already_truncated: bool, limit: usize) -> DiffContent {
    let truncated = already_truncated || bytes.len() > limit;
    let slice = &bytes[..bytes.len().min(limit)];
    match std::str::from_utf8(slice) {
        Ok(text) => DiffContent::Text {
            patch: text.to_owned(),
            truncated,
        },
        Err(error) if truncated && error.error_len().is_none() => {
            let valid = &slice[..error.valid_up_to()];
            let patch = std::str::from_utf8(valid)
                .expect("valid_up_to prefix of UTF-8 slice must be valid")
                .to_owned();
            DiffContent::Text {
                patch,
                truncated: true,
            }
        }
        Err(_) => DiffContent::Limited {
            reason: "差异内容包含无法按 UTF-8 展示的字节，无法显示文本预览".to_owned(),
        },
    }
}

fn empty_text() -> DiffContent {
    DiffContent::Text {
        patch: String::new(),
        truncated: false,
    }
}

fn invalid_request(path: &str, reason: &str) -> CoreError {
    CoreError::new(
        ErrorKind::InvalidRequest,
        OPERATION,
        path,
        reason,
        "刷新文件列表后重新选择文件",
    )
}
