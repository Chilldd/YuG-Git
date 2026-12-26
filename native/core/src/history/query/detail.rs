use std::path::Path;
use std::sync::Arc;

use crate::changes;
use crate::error::CoreError;
use crate::git::diff::{self, DiffMode};
use crate::git::history::{self, ParsedCommit, ParsedCommitFile};
use crate::git::worktree::WorktreeContext;
use crate::git::GitCli;

use super::super::cache::{CommitMetadataStamp, HistoryCache};
use super::super::model::{CommitDetail, CommitFileChange, CommitFileDiff};
use super::shared::{
    base_object_id, invalid_request, map_summary, resolve_worktree_context, select_base,
    validated_commit_id,
};
use super::{OPERATION_DETAIL, OPERATION_DIFF};

pub(crate) fn read_commit_detail(
    git: &GitCli,
    cache: &HistoryCache,
    root: &Path,
    commit_id: &str,
    parent_id: Option<&str>,
) -> Result<CommitDetail, CoreError> {
    let ctx = resolve_worktree_context(git, cache, root, OPERATION_DETAIL)?;
    let commit_id = validated_commit_id(commit_id, OPERATION_DETAIL)?;

    let fingerprint = cache.capture_refs_fingerprint(&ctx.git_common_dir);
    let cached_refs = fingerprint
        .as_ref()
        .and_then(|fp| cache.get_refs(&ctx.git_common_dir, fp))
        .or_else(|| {
            if !git.allows_direct_git_fast_path() {
                return None;
            }
            let fast = Arc::new(crate::git::refs_fast::read_refs(
                &ctx.git_dir,
                &ctx.git_common_dir,
            )?);
            if let Some(fp) = fingerprint.as_ref() {
                cache.put_refs(&ctx.git_common_dir, fp.clone(), Arc::clone(&fast));
            }
            Some(fast)
        });
    let metadata_stamp = CommitMetadataStamp::capture(&ctx.git_common_dir);

    let cached_meta = metadata_stamp
        .and_then(|stamp| cache.get_commit_metadata(&ctx.git_common_dir, &commit_id, stamp));

    // 默认首父比较且元数据未命中时，单次 `git log -m --first-parent --root --name-status` 同时获取元数据与改动文件，
    // 直接省去 1 次 `git diff --name-status` 子进程派生。
    if parent_id.is_none() && cached_meta.is_none() {
        let (combined_res, fresh_refs_res) = std::thread::scope(|scope| {
            let refs_handle = if cached_refs.is_none() {
                Some(scope.spawn(|| history::read_refs(git, &ctx.root, OPERATION_DETAIL)))
            } else {
                None
            };
            let combined_res = load_commit_and_first_parent_files(
                git,
                cache,
                &ctx,
                &commit_id,
                metadata_stamp,
                OPERATION_DETAIL,
            );
            let fresh_refs_res = refs_handle.map(|handle| match handle.join() {
                Ok(res) => res,
                Err(payload) => std::panic::resume_unwind(payload),
            });
            (combined_res, fresh_refs_res)
        });

        let (parsed, parsed_files) = combined_res?;
        let refs = match cached_refs {
            Some(refs) => refs,
            None => {
                let fresh =
                    Arc::new(fresh_refs_res.expect("refs handle spawned on cache miss")?);
                if let Some(fp) = fingerprint {
                    cache.put_refs(&ctx.git_common_dir, fp, Arc::clone(&fresh));
                }
                fresh
            }
        };
        let base = select_base(None, &parsed.parent_ids, OPERATION_DETAIL)?;
        let files = parsed_files.iter().map(map_file_change).collect();
        return Ok(CommitDetail {
            commit: map_summary((*parsed).clone(), &refs),
            base,
            files,
        });
    }

    let (parsed_res, fresh_refs_res) = std::thread::scope(|scope| {
        let refs_handle = if cached_refs.is_none() {
            Some(scope.spawn(|| history::read_refs(git, &ctx.root, OPERATION_DETAIL)))
        } else {
            None
        };
        let parsed_res = match cached_meta {
            Some(meta) => Ok(meta),
            None => load_commit_metadata(
                git,
                cache,
                &ctx,
                &commit_id,
                metadata_stamp,
                OPERATION_DETAIL,
            ),
        };
        let fresh_refs_res = refs_handle.map(|handle| match handle.join() {
            Ok(res) => res,
            Err(payload) => std::panic::resume_unwind(payload),
        });
        (parsed_res, fresh_refs_res)
    });

    let parsed = parsed_res?;
    let refs = match cached_refs {
        Some(refs) => refs,
        None => {
            let fresh = Arc::new(fresh_refs_res.expect("refs handle spawned on cache miss")?);
            if let Some(fp) = fingerprint {
                cache.put_refs(&ctx.git_common_dir, fp, Arc::clone(&fresh));
            }
            fresh
        }
    };

    let base = select_base(parent_id, &parsed.parent_ids, OPERATION_DETAIL)?;
    let base_oid = base_object_id(git, &ctx.root, &commit_id, &base, OPERATION_DETAIL)?;
    let parsed_files = load_changed_files(
        git,
        cache,
        &ctx,
        &base_oid,
        &commit_id,
        metadata_stamp,
        OPERATION_DETAIL,
    )?;
    let files = parsed_files.iter().map(map_file_change).collect();
    Ok(CommitDetail {
        commit: map_summary((*parsed).clone(), &refs),
        base,
        files,
    })
}

pub(crate) fn read_commit_file_diff(
    git: &GitCli,
    cache: &HistoryCache,
    root: &Path,
    commit_id: &str,
    parent_id: Option<&str>,
    path: &str,
    full_context: bool,
) -> Result<CommitFileDiff, CoreError> {
    read_commit_file_diff_with_limit(git, cache, root, commit_id, parent_id, path, full_context, false)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn read_commit_file_diff_with_limit(
    git: &GitCli,
    cache: &HistoryCache,
    root: &Path,
    commit_id: &str,
    parent_id: Option<&str>,
    path: &str,
    full_context: bool,
    large: bool,
) -> Result<CommitFileDiff, CoreError> {
    let limit = if large { changes::DIFF_LARGE_LIMIT_BYTES } else { changes::DIFF_PREVIEW_LIMIT_BYTES };
    let ctx = resolve_worktree_context(git, cache, root, OPERATION_DIFF)?;
    if path.is_empty() {
        return Err(invalid_request(
            OPERATION_DIFF,
            path,
            "未指定文件路径",
            "从提交改动列表中选择文件后重试",
        ));
    }
    let commit_id = validated_commit_id(commit_id, OPERATION_DIFF)?;
    let metadata_stamp = CommitMetadataStamp::capture(&ctx.git_common_dir);
    let parsed = load_commit_metadata(
        git,
        cache,
        &ctx,
        &commit_id,
        metadata_stamp,
        OPERATION_DIFF,
    )?;
    let base = select_base(parent_id, &parsed.parent_ids, OPERATION_DIFF)?;
    let base_oid = base_object_id(git, &ctx.root, &commit_id, &base, OPERATION_DIFF)?;
    let files = load_changed_files(
        git,
        cache,
        &ctx,
        &base_oid,
        &commit_id,
        metadata_stamp,
        OPERATION_DIFF,
    )?;
    let file = files
        .iter()
        .find(|file| file.path == path)
        .ok_or_else(|| {
            invalid_request(
                OPERATION_DIFF,
                path,
                "该提交在所选比较基准下没有此文件改动",
                "从提交改动列表中选择文件后重试",
            )
        })?;
    if let Some(stamp) = metadata_stamp.filter(|_| !large) {
        if let Some(cached_content) = cache.get_commit_file_diff(
            &ctx.git_common_dir,
            &commit_id,
            &base_oid,
            &file.path,
            full_context,
            stamp,
        ) {
            return Ok(CommitFileDiff {
                commit_id,
                base,
                path: file.path.clone(),
                original_path: file.original_path.clone(),
                content: cached_content,
            });
        }
    }
    let mut paths = vec![file.path.clone()];
    if let Some(original_path) = &file.original_path {
        if original_path != &file.path {
            paths.push(original_path.clone());
        }
    }
    let excluded_paths = collect_nested_sibling_paths(&paths, &files);
    let mode = DiffMode::CommitToCommit {
        base: base_oid.clone(),
        commit: commit_id.clone(),
    };
    let raw = diff::diff_tracked_exact(
        git,
        &ctx.root,
        &mode,
        &paths,
        &excluded_paths,
        full_context,
        limit,
        OPERATION_DIFF,
    )?;
    let content = changes::raw_to_content_with_limit(raw, file.original_path.is_some(), limit);
    if let Some(stamp) = metadata_stamp.filter(|_| !large) {
        cache.put_commit_file_diff(
            &ctx.git_common_dir,
            commit_id.clone(),
            base_oid,
            file.path.clone(),
            full_context,
            stamp,
            content.clone(),
        );
    }
    Ok(CommitFileDiff {
        commit_id,
        base,
        path: file.path.clone(),
        original_path: file.original_path.clone(),
        content,
    })
}

fn load_commit_and_first_parent_files(
    git: &GitCli,
    cache: &HistoryCache,
    ctx: &WorktreeContext,
    commit_id: &str,
    metadata_stamp: Option<CommitMetadataStamp>,
    operation: &'static str,
) -> Result<(Arc<ParsedCommit>, Arc<Vec<ParsedCommitFile>>), CoreError> {
    match history::read_single_commit_with_first_parent_files(git, &ctx.root, commit_id, operation)
    {
        Ok((parsed, files)) => {
            let parsed = Arc::new(parsed);
            let files = Arc::new(files);
            if let Some(stamp) = metadata_stamp {
                cache.put_commit_metadata(
                    &ctx.git_common_dir,
                    commit_id.to_owned(),
                    stamp,
                    Arc::clone(&parsed),
                );
                if let Ok(base) = select_base(None, &parsed.parent_ids, operation) {
                    if let Ok(base_oid) =
                        base_object_id(git, &ctx.root, commit_id, &base, operation)
                    {
                        cache.put_commit_files(
                            &ctx.root,
                            &ctx.git_common_dir,
                            commit_id.to_owned(),
                            base_oid,
                            stamp,
                            Arc::clone(&files),
                        );
                    }
                }
            }
            Ok((parsed, files))
        }
        Err(read_error) => match history::ensure_commit(git, &ctx.root, commit_id, operation) {
            Ok(()) => Err(read_error),
            Err(ensure_error) => Err(ensure_error),
        },
    }
}

fn load_commit_metadata(
    git: &GitCli,
    cache: &HistoryCache,
    ctx: &WorktreeContext,
    commit_id: &str,
    metadata_stamp: Option<CommitMetadataStamp>,
    operation: &'static str,
) -> Result<Arc<ParsedCommit>, CoreError> {
    if let Some(stamp) = metadata_stamp {
        if let Some(parsed) = cache.get_commit_metadata(&ctx.git_common_dir, commit_id, stamp) {
            return Ok(parsed);
        }
    }
    match history::read_single_commit(git, &ctx.root, commit_id, operation) {
        Ok(parsed) => {
            let parsed = Arc::new(parsed);
            if let Some(stamp) = metadata_stamp {
                cache.put_commit_metadata(
                    &ctx.git_common_dir,
                    commit_id.to_owned(),
                    stamp,
                    Arc::clone(&parsed),
                );
            }
            Ok(parsed)
        }
        Err(read_error) => match history::ensure_commit(git, &ctx.root, commit_id, operation) {
            Ok(()) => Err(read_error),
            Err(ensure_error) => Err(ensure_error),
        },
    }
}

fn load_changed_files(
    git: &GitCli,
    cache: &HistoryCache,
    ctx: &WorktreeContext,
    base_oid: &str,
    commit_id: &str,
    metadata_stamp: Option<CommitMetadataStamp>,
    operation: &'static str,
) -> Result<Arc<Vec<ParsedCommitFile>>, CoreError> {
    if let Some(stamp) = metadata_stamp {
        if let Some(cached) = cache.get_commit_files(
            &ctx.root,
            &ctx.git_common_dir,
            commit_id,
            base_oid,
            stamp,
        ) {
            return Ok(cached);
        }
    }
    let files = Arc::new(history::read_changed_files(
        git, &ctx.root, base_oid, commit_id, operation,
    )?);
    if let Some(stamp) = metadata_stamp {
        cache.put_commit_files(
            &ctx.root,
            &ctx.git_common_dir,
            commit_id.to_owned(),
            base_oid.to_owned(),
            stamp,
            Arc::clone(&files),
        );
    }
    Ok(files)
}

fn collect_nested_sibling_paths(targets: &[String], files: &[ParsedCommitFile]) -> Vec<String> {
    let parents: Vec<&str> = targets
        .iter()
        .map(String::as_str)
        .filter(|parent| {
            targets.iter().any(|other| {
                other.len() > parent.len()
                    && other.starts_with(parent)
                    && other.as_bytes().get(parent.len()) == Some(&b'/')
            })
        })
        .collect();
    if parents.is_empty() {
        return Vec::new();
    }
    let mut siblings = Vec::new();
    for entry in files {
        let candidates = std::iter::once(entry.path.as_str()).chain(entry.original_path.as_deref());
        for candidate in candidates {
            if targets.iter().any(|target| target == candidate) {
                continue;
            }
            if parents.iter().any(|parent| {
                candidate.len() > parent.len()
                    && candidate.starts_with(parent)
                    && candidate.as_bytes().get(parent.len()) == Some(&b'/')
            }) {
                siblings.push(candidate.to_owned());
            }
        }
    }
    siblings
}

fn map_file_change(file: &ParsedCommitFile) -> CommitFileChange {
    CommitFileChange {
        path: file.path.clone(),
        original_path: file.original_path.clone(),
        status: crate::history::map_commit_file_status(file.status),
    }
}
