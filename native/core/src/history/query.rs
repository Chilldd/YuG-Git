use std::path::Path;
use std::sync::Arc;

use crate::changes;
use crate::error::{CoreError, ErrorKind};
use crate::git::branches;
use crate::git::diff::{self, DiffMode};
use crate::git::history::{self, ParsedCommit, ParsedCommitStatus, ParsedRefs};
use crate::git::status::validate_oid;
use crate::git::worktree::{self, WorktreeContext};
use crate::git::GitCli;

use super::cache::{
    CachedTopoOids, HistoryCache, RefsFingerprint, TopoCacheKey, MAX_TOPO_OIDS_PER_ENTRY,
};
use super::model::{
    CommitBase, CommitDetail, CommitFileChange, CommitFileDiff, CommitFileStatus, CommitSummary,
    HistoryPage, HistoryRequest, HistoryScope,
};

const OPERATION_HISTORY: &str = "读取本地历史";
const OPERATION_DETAIL: &str = "读取提交详情";
const OPERATION_DIFF: &str = "读取文件历史差异";
pub(crate) const MAX_HISTORY_SEARCH_SCAN: usize = 50_000;

pub(crate) fn read_history(
    git: &GitCli,
    cache: &HistoryCache,
    root: &Path,
    request: HistoryRequest,
) -> Result<HistoryPage, CoreError> {
    let ctx = worktree::validate_and_resolve_paths(git, root, OPERATION_HISTORY)?;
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
                Some(raw) => {
                    let oid = validated_commit_id(raw, OPERATION_HISTORY)?;
                    Some(oid)
                }
                None => {
                    let oid = branches::resolve_local_branch_commit(
                        git,
                        &ctx.root,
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
                None => history::resolve_head_commit(git, &ctx.root, OPERATION_HISTORY)?,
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

#[allow(clippy::too_many_arguments)]
fn read_all_branches_history(
    git: &GitCli,
    cache: &HistoryCache,
    ctx: &WorktreeContext,
    query: Option<&str>,
    offset: usize,
    limit: usize,
    next_offset: usize,
) -> Result<HistoryPage, CoreError> {
    let head = history::resolve_head_commit(git, &ctx.root, OPERATION_HISTORY)?;
    if head.is_none() {
        let local_branches = branches::read_local_branches(git, &ctx.root)?;
        if local_branches.is_empty() {
            return Ok(HistoryPage {
                start_commit: None,
                commits: Vec::new(),
                next_offset: None,
                scan_truncated: false,
            });
        }
    }

    if let Some(search_query) = query {
        let mut scope_args = vec!["--branches"];
        if let Some(head_oid) = head.as_deref() {
            scope_args.push(head_oid);
        }
        let (page_oids, has_more, scan_truncated) = history::search_history_oids(
            git,
            &ctx.root,
            &scope_args,
            search_query,
            offset,
            limit,
            MAX_HISTORY_SEARCH_SCAN,
            OPERATION_HISTORY,
        )?;
        if page_oids.is_empty() {
            return Ok(HistoryPage {
                start_commit: head,
                commits: Vec::new(),
                next_offset: None,
                scan_truncated,
            });
        }
        let (parsed, refs) = read_page_commits_and_refs(git, cache, ctx, &page_oids)?;
        let commits = parsed
            .into_iter()
            .map(|commit| map_summary(commit, &refs))
            .collect();
        return Ok(HistoryPage {
            start_commit: head,
            commits,
            next_offset: has_more.then_some(next_offset),
            scan_truncated,
        });
    }

    let fingerprint = RefsFingerprint::capture(&ctx.git_common_dir);
    let cache_key = fingerprint.map(|refs_fingerprint| TopoCacheKey::AllBranches {
        refs_fingerprint,
        head_commit: head.clone(),
    });
    let cached_oids = cache_key
        .as_ref()
        .and_then(|key| cache.get_topo_oids(&ctx.root, &ctx.git_common_dir, key));

    let (topo, from_cache) = match cached_oids {
        Some(cached) => (cached, true),
        None => {
            let (raw_oids, complete) = history::read_all_branches_topo_commit_ids(
                git,
                &ctx.root,
                head.as_deref(),
                MAX_TOPO_OIDS_PER_ENTRY,
                OPERATION_HISTORY,
            )?;
            let fresh = Arc::new(raw_oids);
            if let Some(key) = cache_key.clone() {
                cache.put_topo_oids(
                    &ctx.root,
                    &ctx.git_common_dir,
                    key,
                    Arc::clone(&fresh),
                    complete,
                );
            }
            (
                CachedTopoOids {
                    oids: fresh,
                    complete,
                },
                false,
            )
        }
    };

    if !topo.complete && next_offset > topo.oids.len() {
        let (mut parsed, refs) = read_all_branches_window_commits_and_refs(
            git,
            cache,
            ctx,
            head.as_deref(),
            offset,
            limit + 1,
        )?;
        let has_more = parsed.len() > limit;
        if has_more {
            parsed.truncate(limit);
        }
        let commits = parsed
            .into_iter()
            .map(|commit| map_summary(commit, &refs))
            .collect();
        return Ok(HistoryPage {
            start_commit: head,
            commits,
            next_offset: has_more.then_some(next_offset),
            scan_truncated: false,
        });
    }

    let (page_oids, has_more) = slice_oids(&topo.oids, offset, limit, topo.complete);
    if page_oids.is_empty() {
        return Ok(HistoryPage {
            start_commit: head,
            commits: Vec::new(),
            next_offset: None,
            scan_truncated: false,
        });
    }

    let (parsed, refs) = match read_page_commits_and_refs(git, cache, ctx, page_oids) {
        Ok(result) => result,
        Err(_) if from_cache => {
            if let Some(key) = &cache_key {
                cache.remove_topo_oids(&ctx.root, key);
            }
            let (raw_oids, complete) = history::read_all_branches_topo_commit_ids(
                git,
                &ctx.root,
                head.as_deref(),
                MAX_TOPO_OIDS_PER_ENTRY,
                OPERATION_HISTORY,
            )?;
            let fresh = Arc::new(raw_oids);
            if let Some(key) = cache_key {
                cache.put_topo_oids(
                    &ctx.root,
                    &ctx.git_common_dir,
                    key,
                    Arc::clone(&fresh),
                    complete,
                );
            }
            let (retry_oids, retry_has_more) = slice_oids(&fresh, offset, limit, complete);
            if retry_oids.is_empty() {
                return Ok(HistoryPage {
                    start_commit: head,
                    commits: Vec::new(),
                    next_offset: None,
                    scan_truncated: false,
                });
            }
            let (retry_parsed, retry_refs) =
                read_page_commits_and_refs(git, cache, ctx, retry_oids)?;
            let commits = retry_parsed
                .into_iter()
                .map(|commit| map_summary(commit, &retry_refs))
                .collect();
            return Ok(HistoryPage {
                start_commit: head,
                commits,
                next_offset: retry_has_more.then_some(next_offset),
                scan_truncated: false,
            });
        }
        Err(err) => return Err(err),
    };

    let commits = parsed
        .into_iter()
        .map(|commit| map_summary(commit, &refs))
        .collect();
    Ok(HistoryPage {
        start_commit: head,
        commits,
        next_offset: has_more.then_some(next_offset),
        scan_truncated: false,
    })
}

#[allow(clippy::too_many_arguments)]
fn read_single_start_history(
    git: &GitCli,
    cache: &HistoryCache,
    ctx: &WorktreeContext,
    start_commit: Option<String>,
    caller_supplied_start: bool,
    query: Option<&str>,
    offset: usize,
    limit: usize,
    next_offset: usize,
) -> Result<HistoryPage, CoreError> {
    let Some(start_commit) = start_commit else {
        return Ok(HistoryPage {
            start_commit: None,
            commits: Vec::new(),
            next_offset: None,
            scan_truncated: false,
        });
    };

    if let Some(search_query) = query {
        if caller_supplied_start {
            history::ensure_commit(git, &ctx.root, &start_commit, OPERATION_HISTORY)?;
        }
        let (page_oids, has_more, scan_truncated) = history::search_history_oids(
            git,
            &ctx.root,
            &[start_commit.as_str()],
            search_query,
            offset,
            limit,
            MAX_HISTORY_SEARCH_SCAN,
            OPERATION_HISTORY,
        )?;
        if page_oids.is_empty() {
            return Ok(HistoryPage {
                start_commit: Some(start_commit),
                commits: Vec::new(),
                next_offset: None,
                scan_truncated,
            });
        }
        let (parsed, refs) = read_page_commits_and_refs(git, cache, ctx, &page_oids)?;
        let commits = parsed
            .into_iter()
            .map(|commit| map_summary(commit, &refs))
            .collect();
        return Ok(HistoryPage {
            start_commit: Some(start_commit),
            commits,
            next_offset: has_more.then_some(next_offset),
            scan_truncated,
        });
    }

    let cache_key = TopoCacheKey::SingleCommit(start_commit.clone());
    let cached_oids = if caller_supplied_start {
        if let Some(oids) = cache.get_topo_oids(&ctx.root, &ctx.git_common_dir, &cache_key) {
            Some(oids)
        } else {
            history::ensure_commit(git, &ctx.root, &start_commit, OPERATION_HISTORY)?;
            None
        }
    } else {
        cache.get_topo_oids(&ctx.root, &ctx.git_common_dir, &cache_key)
    };

    let (topo, from_cache) = match cached_oids {
        Some(cached) => (cached, true),
        None => {
            let (raw_oids, complete) = history::read_topo_commit_ids(
                git,
                &ctx.root,
                &start_commit,
                MAX_TOPO_OIDS_PER_ENTRY,
                OPERATION_HISTORY,
            )?;
            let fresh = Arc::new(raw_oids);
            cache.put_topo_oids(
                &ctx.root,
                &ctx.git_common_dir,
                cache_key.clone(),
                Arc::clone(&fresh),
                complete,
            );
            (
                CachedTopoOids {
                    oids: fresh,
                    complete,
                },
                false,
            )
        }
    };

    // 超大仓库超过有界前缀上限的深分页，回退到 --skip / --max-count 直接读取该页。
    if !topo.complete && next_offset > topo.oids.len() {
        let (mut parsed, refs) =
            read_window_commits_and_refs(git, cache, ctx, &start_commit, offset, limit + 1)?;
        let has_more = parsed.len() > limit;
        if has_more {
            parsed.truncate(limit);
        }
        let commits = parsed
            .into_iter()
            .map(|commit| map_summary(commit, &refs))
            .collect();
        return Ok(HistoryPage {
            start_commit: Some(start_commit),
            commits,
            next_offset: has_more.then_some(next_offset),
            scan_truncated: false,
        });
    }

    let (page_oids, has_more) = slice_oids(&topo.oids, offset, limit, topo.complete);
    if page_oids.is_empty() {
        return Ok(HistoryPage {
            start_commit: Some(start_commit),
            commits: Vec::new(),
            next_offset: None,
            scan_truncated: false,
        });
    }

    let (parsed, refs) = match read_page_commits_and_refs(git, cache, ctx, page_oids) {
        Ok(result) => result,
        Err(_) if from_cache => {
            // 若缓存中的提交因外部 GC/重写失效，清除该条缓存并重新读取权威历史。
            cache.remove_topo_oids(&ctx.root, &cache_key);
            history::ensure_commit(git, &ctx.root, &start_commit, OPERATION_HISTORY)?;
            let (raw_oids, complete) = history::read_topo_commit_ids(
                git,
                &ctx.root,
                &start_commit,
                MAX_TOPO_OIDS_PER_ENTRY,
                OPERATION_HISTORY,
            )?;
            let fresh = Arc::new(raw_oids);
            cache.put_topo_oids(
                &ctx.root,
                &ctx.git_common_dir,
                cache_key,
                Arc::clone(&fresh),
                complete,
            );
            if !complete && next_offset > fresh.len() {
                let (mut retry_parsed, retry_refs) = read_window_commits_and_refs(
                    git,
                    cache,
                    ctx,
                    &start_commit,
                    offset,
                    limit + 1,
                )?;
                let retry_has_more = retry_parsed.len() > limit;
                if retry_has_more {
                    retry_parsed.truncate(limit);
                }
                let commits = retry_parsed
                    .into_iter()
                    .map(|commit| map_summary(commit, &retry_refs))
                    .collect();
                return Ok(HistoryPage {
                    start_commit: Some(start_commit),
                    commits,
                    next_offset: retry_has_more.then_some(next_offset),
                    scan_truncated: false,
                });
            }
            let (retry_oids, retry_has_more) = slice_oids(&fresh, offset, limit, complete);
            if retry_oids.is_empty() {
                return Ok(HistoryPage {
                    start_commit: Some(start_commit),
                    commits: Vec::new(),
                    next_offset: None,
                    scan_truncated: false,
                });
            }
            let (retry_parsed, retry_refs) =
                read_page_commits_and_refs(git, cache, ctx, retry_oids)?;
            let commits = retry_parsed
                .into_iter()
                .map(|commit| map_summary(commit, &retry_refs))
                .collect();
            return Ok(HistoryPage {
                start_commit: Some(start_commit),
                commits,
                next_offset: retry_has_more.then_some(next_offset),
                scan_truncated: false,
            });
        }
        Err(err) => return Err(err),
    };

    let commits = parsed
        .into_iter()
        .map(|commit| map_summary(commit, &refs))
        .collect();
    Ok(HistoryPage {
        start_commit: Some(start_commit),
        commits,
        next_offset: has_more.then_some(next_offset),
        scan_truncated: false,
    })
}

fn slice_oids(oids: &[String], offset: usize, limit: usize, complete: bool) -> (&[String], bool) {
    if offset >= oids.len() {
        return (&[], false);
    }
    let end = offset.saturating_add(limit).min(oids.len());
    (&oids[offset..end], end < oids.len() || !complete)
}

fn read_window_commits_and_refs(
    git: &GitCli,
    cache: &HistoryCache,
    ctx: &WorktreeContext,
    start_commit: &str,
    offset: usize,
    max_count: usize,
) -> Result<(Vec<ParsedCommit>, Arc<ParsedRefs>), CoreError> {
    let fingerprint = RefsFingerprint::capture(&ctx.git_common_dir);
    if let Some(cached_refs) = fingerprint
        .as_ref()
        .and_then(|fp| cache.get_refs(&ctx.git_common_dir, fp))
    {
        let parsed = history::read_commits_window(
            git,
            &ctx.root,
            start_commit,
            offset,
            max_count,
            OPERATION_HISTORY,
        )?;
        return Ok((parsed, cached_refs));
    }

    let (commits_res, refs_res) = std::thread::scope(|scope| {
        let refs_handle = scope.spawn(|| history::read_refs(git, &ctx.root, OPERATION_HISTORY));
        let commits_res = history::read_commits_window(
            git,
            &ctx.root,
            start_commit,
            offset,
            max_count,
            OPERATION_HISTORY,
        );
        let refs_res = match refs_handle.join() {
            Ok(res) => res,
            Err(payload) => std::panic::resume_unwind(payload),
        };
        (commits_res, refs_res)
    });
    let parsed = commits_res?;
    let refs = Arc::new(refs_res?);
    if let Some(fp) = fingerprint {
        cache.put_refs(&ctx.git_common_dir, fp, Arc::clone(&refs));
    }
    Ok((parsed, refs))
}

fn read_all_branches_window_commits_and_refs(
    git: &GitCli,
    cache: &HistoryCache,
    ctx: &WorktreeContext,
    head_commit: Option<&str>,
    offset: usize,
    max_count: usize,
) -> Result<(Vec<ParsedCommit>, Arc<ParsedRefs>), CoreError> {
    let fingerprint = RefsFingerprint::capture(&ctx.git_common_dir);
    if let Some(cached_refs) = fingerprint
        .as_ref()
        .and_then(|fp| cache.get_refs(&ctx.git_common_dir, fp))
    {
        let parsed = history::read_all_branches_commits_window(
            git,
            &ctx.root,
            head_commit,
            offset,
            max_count,
            OPERATION_HISTORY,
        )?;
        return Ok((parsed, cached_refs));
    }

    let (commits_res, refs_res) = std::thread::scope(|scope| {
        let refs_handle = scope.spawn(|| history::read_refs(git, &ctx.root, OPERATION_HISTORY));
        let commits_res = history::read_all_branches_commits_window(
            git,
            &ctx.root,
            head_commit,
            offset,
            max_count,
            OPERATION_HISTORY,
        );
        let refs_res = match refs_handle.join() {
            Ok(res) => res,
            Err(payload) => std::panic::resume_unwind(payload),
        };
        (commits_res, refs_res)
    });
    let parsed = commits_res?;
    let refs = Arc::new(refs_res?);
    if let Some(fp) = fingerprint {
        cache.put_refs(&ctx.git_common_dir, fp, Arc::clone(&refs));
    }
    Ok((parsed, refs))
}

fn read_page_commits_and_refs(
    git: &GitCli,
    cache: &HistoryCache,
    ctx: &WorktreeContext,
    page_oids: &[String],
) -> Result<(Vec<ParsedCommit>, Arc<ParsedRefs>), CoreError> {
    let fingerprint = RefsFingerprint::capture(&ctx.git_common_dir);
    if let Some(cached_refs) = fingerprint
        .as_ref()
        .and_then(|fp| cache.get_refs(&ctx.git_common_dir, fp))
    {
        let parsed = history::read_commits_by_oids(git, &ctx.root, page_oids, OPERATION_HISTORY)?;
        return Ok((parsed, cached_refs));
    }

    let (commits_res, refs_res) = std::thread::scope(|scope| {
        let refs_handle = scope.spawn(|| history::read_refs(git, &ctx.root, OPERATION_HISTORY));
        let commits_res =
            history::read_commits_by_oids(git, &ctx.root, page_oids, OPERATION_HISTORY);
        let refs_res = match refs_handle.join() {
            Ok(res) => res,
            Err(payload) => std::panic::resume_unwind(payload),
        };
        (commits_res, refs_res)
    });
    let parsed = commits_res?;
    let refs = Arc::new(refs_res?);
    if let Some(fp) = fingerprint {
        cache.put_refs(&ctx.git_common_dir, fp, Arc::clone(&refs));
    }
    Ok((parsed, refs))
}

pub(crate) fn read_commit_detail(
    git: &GitCli,
    cache: &HistoryCache,
    root: &Path,
    commit_id: &str,
    parent_id: Option<&str>,
) -> Result<CommitDetail, CoreError> {
    let ctx = worktree::validate_and_resolve_paths(git, root, OPERATION_DETAIL)?;
    let commit_id = validated_commit_id(commit_id, OPERATION_DETAIL)?;

    let fingerprint = RefsFingerprint::capture(&ctx.git_common_dir);
    let cached_refs = fingerprint
        .as_ref()
        .and_then(|fp| cache.get_refs(&ctx.git_common_dir, fp));

    let (ensure_res, parsed_res, fresh_refs_res) = std::thread::scope(|scope| {
        let single_handle = scope
            .spawn(|| history::read_single_commit(git, &ctx.root, &commit_id, OPERATION_DETAIL));
        let refs_handle = if cached_refs.is_none() {
            Some(scope.spawn(|| history::read_refs(git, &ctx.root, OPERATION_DETAIL)))
        } else {
            None
        };
        let ensure_res = history::ensure_commit(git, &ctx.root, &commit_id, OPERATION_DETAIL);
        let parsed_res = match single_handle.join() {
            Ok(res) => res,
            Err(payload) => std::panic::resume_unwind(payload),
        };
        let fresh_refs_res = refs_handle.map(|handle| match handle.join() {
            Ok(res) => res,
            Err(payload) => std::panic::resume_unwind(payload),
        });
        (ensure_res, parsed_res, fresh_refs_res)
    });

    ensure_res?;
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
    let base_oid = base_object_id(git, &ctx.root, &base, OPERATION_DETAIL)?;
    let files =
        history::read_changed_files(git, &ctx.root, &base_oid, &commit_id, OPERATION_DETAIL)?
            .into_iter()
            .map(map_file_change)
            .collect();
    Ok(CommitDetail {
        commit: map_summary(parsed, &refs),
        base,
        files,
    })
}

pub(crate) fn read_commit_file_diff(
    git: &GitCli,
    root: &Path,
    commit_id: &str,
    parent_id: Option<&str>,
    path: &str,
    full_context: bool,
) -> Result<CommitFileDiff, CoreError> {
    let ctx = worktree::validate_and_resolve_paths(git, root, OPERATION_DIFF)?;
    if path.is_empty() {
        return Err(invalid_request(
            OPERATION_DIFF,
            path,
            "未指定文件路径",
            "从提交改动列表中选择文件后重试",
        ));
    }
    let commit_id = validated_commit_id(commit_id, OPERATION_DIFF)?;
    let (ensure_res, parsed_res) = std::thread::scope(|scope| {
        let single_handle =
            scope.spawn(|| history::read_single_commit(git, &ctx.root, &commit_id, OPERATION_DIFF));
        let ensure_res = history::ensure_commit(git, &ctx.root, &commit_id, OPERATION_DIFF);
        let parsed_res = match single_handle.join() {
            Ok(res) => res,
            Err(payload) => std::panic::resume_unwind(payload),
        };
        (ensure_res, parsed_res)
    });
    ensure_res?;
    let parsed = parsed_res?;
    let base = select_base(parent_id, &parsed.parent_ids, OPERATION_DIFF)?;
    let base_oid = base_object_id(git, &ctx.root, &base, OPERATION_DIFF)?;
    let files = history::read_changed_files(git, &ctx.root, &base_oid, &commit_id, OPERATION_DIFF)?;
    let file = files
        .into_iter()
        .find(|file| file.path == path)
        .ok_or_else(|| {
            invalid_request(
                OPERATION_DIFF,
                path,
                "该提交在所选比较基准下没有此文件改动",
                "从提交改动列表中选择文件后重试",
            )
        })?;
    let mut paths = vec![file.path.clone()];
    if let Some(original_path) = &file.original_path {
        if original_path != &file.path {
            paths.push(original_path.clone());
        }
    }
    let mode = DiffMode::CommitToCommit {
        base: base_oid,
        commit: commit_id.clone(),
    };
    let raw = diff::diff_tracked(
        git,
        &ctx.root,
        &mode,
        &paths,
        full_context,
        changes::DIFF_PREVIEW_LIMIT_BYTES,
        OPERATION_DIFF,
    )?;
    let content = changes::raw_to_content(raw, file.original_path.is_some());
    Ok(CommitFileDiff {
        commit_id,
        base,
        path: file.path,
        original_path: file.original_path,
        content,
    })
}

fn validated_commit_id(raw: &str, operation: &'static str) -> Result<String, CoreError> {
    if raw.is_empty() {
        return Err(invalid_request(
            operation,
            raw,
            "未指定提交 ID",
            "使用历史列表返回的完整提交 ID",
        ));
    }
    validate_oid(raw, "提交 ID").map_err(|_| {
        invalid_request(
            operation,
            raw,
            "提交 ID 必须是完整的 40 位或 64 位十六进制值",
            "使用历史列表返回的完整提交 ID，不接受分支名、标签名或缩写提交 ID",
        )
    })?;
    Ok(raw.to_ascii_lowercase())
}

fn select_base(
    parent_id: Option<&str>,
    parent_ids: &[String],
    operation: &'static str,
) -> Result<CommitBase, CoreError> {
    match parent_id {
        Some(raw) => {
            let parent_id = validated_commit_id(raw, operation)?;
            if !parent_ids.contains(&parent_id) {
                return Err(invalid_request(
                    operation,
                    raw,
                    "指定的父提交不属于该提交",
                    "使用该提交返回的 parent_ids 重新选择比较父提交",
                ));
            }
            Ok(CommitBase::Parent {
                commit_id: parent_id,
            })
        }
        None => match parent_ids.first() {
            Some(first) => Ok(CommitBase::Parent {
                commit_id: first.clone(),
            }),
            None => Ok(CommitBase::EmptyTree),
        },
    }
}

fn base_object_id(
    git: &GitCli,
    root: &Path,
    base: &CommitBase,
    operation: &'static str,
) -> Result<String, CoreError> {
    match base {
        CommitBase::EmptyTree => diff::empty_tree_oid(git, root, operation),
        CommitBase::Parent { commit_id } => Ok(commit_id.clone()),
    }
}

fn map_summary(commit: ParsedCommit, refs: &ParsedRefs) -> CommitSummary {
    let branches = refs.branches.get(&commit.id).cloned().unwrap_or_default();
    let tags = refs.tags.get(&commit.id).cloned().unwrap_or_default();
    CommitSummary {
        id: commit.id,
        parent_ids: commit.parent_ids,
        branches,
        tags,
        author_name: commit.author_name,
        author_email: commit.author_email,
        author_time: commit.author_time,
        message: commit.message,
    }
}

fn map_file_change(file: history::ParsedCommitFile) -> CommitFileChange {
    CommitFileChange {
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
