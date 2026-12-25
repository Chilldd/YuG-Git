use std::sync::Arc;

use crate::error::CoreError;
use crate::git::branches;
use crate::git::history;
use crate::git::worktree::WorktreeContext;
use crate::git::GitCli;

use super::super::cache::{
    CachedSearchOids, CommitMetadataStamp, CompactOidList, HistoryCache, SearchCacheKey,
    TopoCacheKey, MAX_TOPO_OIDS_PER_ENTRY,
};
use super::super::model::HistoryPage;
use super::shared::{
    load_refs, map_summary, read_all_branches_window_commits_and_refs, read_page_commits_and_refs,
    read_window_commits_and_refs,
};
use super::topo::{empty_page, finish_topological_page, load_topo_oids, window_page};
use super::{MAX_HISTORY_SEARCH_SCAN, OPERATION_HISTORY};

#[allow(clippy::too_many_arguments)]
fn search_history_page(
    git: &GitCli,
    cache: &HistoryCache,
    ctx: &WorktreeContext,
    start_commit: Option<String>,
    validate_start: Option<&str>,
    scope_args: &[&str],
    query: &str,
    cache_key: Option<SearchCacheKey>,
    offset: usize,
    limit: usize,
    next_offset: usize,
) -> Result<HistoryPage, CoreError> {
    let result = match cache_key
        .as_ref()
        .and_then(|key| cache.get_search_oids(&ctx.root, &ctx.git_common_dir, key))
    {
        Some(cached) => cached,
        None => {
            if let Some(start) = validate_start {
                history::ensure_commit(git, &ctx.root, start, OPERATION_HISTORY)?;
            }
            let (oids, scan_truncated) = history::search_history_oids(
                git,
                &ctx.root,
                scope_args,
                query,
                MAX_HISTORY_SEARCH_SCAN,
                OPERATION_HISTORY,
            )?;
            let oids = Arc::new(CompactOidList::from_hex_strings(oids));
            if let Some(key) = cache_key {
                cache.put_search_oids(
                    &ctx.root,
                    &ctx.git_common_dir,
                    key,
                    Arc::clone(&oids),
                    scan_truncated,
                );
            }
            CachedSearchOids {
                oids,
                scan_truncated,
            }
        }
    };

    let total = result.oids.len();
    let end = offset.saturating_add(limit).min(total);
    let has_more = end < total;
    let scan_truncated = result.scan_truncated && !has_more;
    let page_oids = if offset >= total {
        Vec::new()
    } else {
        result.oids.slice_to_strings(offset, end)
    };
    if page_oids.is_empty() {
        return Ok(empty_page(start_commit, scan_truncated));
    }
    let (parsed, refs) = read_page_commits_and_refs(git, cache, ctx, &page_oids)?;
    let commits = parsed
        .into_iter()
        .map(|commit| map_summary(commit, &refs))
        .collect();
    Ok(HistoryPage {
        start_commit,
        commits,
        next_offset: has_more.then_some(next_offset),
        scan_truncated,
    })
}

pub(super) fn read_all_branches_history(
    git: &GitCli,
    cache: &HistoryCache,
    ctx: &WorktreeContext,
    query: Option<&str>,
    offset: usize,
    limit: usize,
    next_offset: usize,
) -> Result<HistoryPage, CoreError> {
    let head = history::resolve_head_commit_in_context(git, ctx, OPERATION_HISTORY)?;
    if head.is_none() {
        let local_branches = match branches::try_read_local_branches_fast(git, ctx) {
            Some(list) => list,
            None => branches::read_local_branches(git, &ctx.root)?,
        };
        if local_branches.is_empty() {
            return Ok(empty_page(None, false));
        }
    }

    if let Some(search_query) = query {
        let mut scope_args = vec!["--branches"];
        if let Some(head_oid) = head.as_deref() {
            scope_args.push(head_oid);
        }
        let cache_key =
            cache
                .capture_refs_fingerprint(&ctx.git_common_dir)
                .map(|refs_fingerprint| {
                    SearchCacheKey::all_branches(refs_fingerprint, head.clone(), search_query)
                });
        return search_history_page(
            git,
            cache,
            ctx,
            head.clone(),
            None,
            &scope_args,
            search_query,
            cache_key,
            offset,
            limit,
            next_offset,
        );
    }

    let fingerprint = cache.capture_refs_fingerprint(&ctx.git_common_dir);
    let cache_key = fingerprint.map(|refs_fingerprint| TopoCacheKey::AllBranches {
        refs_fingerprint,
        head_commit: head.clone(),
    });
    // 首屏冷加载（offset == 0 且未命中拓扑缓存）直接按窗口读取 limit + 1 条，避免同步预扫十万条提交阻塞响应。
    if offset == 0
        && cache_key
            .as_ref()
            .and_then(|key| cache.get_topo_oids(&ctx.root, &ctx.git_common_dir, key))
            .is_none()
    {
        if let Some(key) = cache_key.as_ref() {
            if let Some(cached_page) =
                cache.get_first_page(&ctx.root, &ctx.git_common_dir, key, limit)
            {
                let refs = load_refs(git, cache, ctx, OPERATION_HISTORY)?;
                let commits = cached_page
                    .commits
                    .iter()
                    .cloned()
                    .map(|commit| map_summary(commit, &refs))
                    .collect();
                return Ok(HistoryPage {
                    start_commit: head,
                    commits,
                    next_offset: cached_page.has_more.then_some(next_offset),
                    scan_truncated: false,
                });
            }
        }
        let (mut parsed, refs) = read_all_branches_window_commits_and_refs(
            git,
            cache,
            ctx,
            head.as_deref(),
            0,
            limit + 1,
        )?;
        let has_more = parsed.len() > limit;
        if has_more {
            parsed.truncate(limit);
        }
        if let Some(key) = cache_key {
            if !has_more {
                let oids = Arc::new(CompactOidList::from_hex_strings(
                    parsed.iter().map(|commit| commit.id.clone()).collect(),
                ));
                cache.put_topo_oids(&ctx.root, &ctx.git_common_dir, key.clone(), oids, true);
            }
            cache.put_first_page(
                &ctx.root,
                &ctx.git_common_dir,
                key,
                limit,
                Arc::new(parsed.clone()),
                has_more,
            );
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

    let (topo, from_cache) = load_topo_oids(cache, ctx, cache_key.as_ref(), || {
        history::read_all_branches_topo_commit_ids(
            git,
            &ctx.root,
            head.as_deref(),
            MAX_TOPO_OIDS_PER_ENTRY,
            OPERATION_HISTORY,
        )
    })?;

    if !topo.complete && next_offset > topo.oids.len() {
        let (parsed, refs) = read_all_branches_window_commits_and_refs(
            git,
            cache,
            ctx,
            head.as_deref(),
            offset,
            limit + 1,
        )?;
        return Ok(window_page(parsed, &refs, limit, next_offset, head));
    }

    finish_topological_page(
        git,
        cache,
        ctx,
        head,
        None,
        topo,
        from_cache,
        cache_key.as_ref(),
        offset,
        limit,
        next_offset,
    )
}

#[allow(clippy::too_many_arguments)]
pub(super) fn read_single_start_history(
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
        return Ok(empty_page(None, false));
    };

    let metadata_stamp = CommitMetadataStamp::capture(&ctx.git_common_dir);

    if let Some(search_query) = query {
        let cache_key = metadata_stamp
            .map(|stamp| SearchCacheKey::single_commit(start_commit.clone(), search_query, stamp));
        return search_history_page(
            git,
            cache,
            ctx,
            Some(start_commit.clone()),
            caller_supplied_start.then_some(start_commit.as_str()),
            &[start_commit.as_str()],
            search_query,
            cache_key,
            offset,
            limit,
            next_offset,
        );
    }

    let cache_key =
        metadata_stamp.map(|stamp| TopoCacheKey::single_commit(start_commit.clone(), stamp));
    // 首屏冷加载（offset == 0 且未命中拓扑缓存）直接按窗口读取 limit + 1 条，避免同步预扫十万条提交阻塞响应。
    if offset == 0
        && cache_key
            .as_ref()
            .and_then(|key| cache.get_topo_oids(&ctx.root, &ctx.git_common_dir, key))
            .is_none()
    {
        if let Some(key) = cache_key.as_ref() {
            if let Some(cached_page) =
                cache.get_first_page(&ctx.root, &ctx.git_common_dir, key, limit)
            {
                let refs = load_refs(git, cache, ctx, OPERATION_HISTORY)?;
                let commits = cached_page
                    .commits
                    .iter()
                    .cloned()
                    .map(|commit| map_summary(commit, &refs))
                    .collect();
                return Ok(HistoryPage {
                    start_commit: Some(start_commit),
                    commits,
                    next_offset: cached_page.has_more.then_some(next_offset),
                    scan_truncated: false,
                });
            }
        }
        if caller_supplied_start {
            history::ensure_commit(git, &ctx.root, &start_commit, OPERATION_HISTORY)?;
        }
        let (mut parsed, refs) =
            read_window_commits_and_refs(git, cache, ctx, &start_commit, 0, limit + 1)?;
        let has_more = parsed.len() > limit;
        if has_more {
            parsed.truncate(limit);
        }
        if let Some(key) = cache_key {
            if !has_more {
                let oids = Arc::new(CompactOidList::from_hex_strings(
                    parsed.iter().map(|commit| commit.id.clone()).collect(),
                ));
                cache.put_topo_oids(&ctx.root, &ctx.git_common_dir, key.clone(), oids, true);
            }
            cache.put_first_page(
                &ctx.root,
                &ctx.git_common_dir,
                key,
                limit,
                Arc::new(parsed.clone()),
                has_more,
            );
        }
        if let Some(stamp) = metadata_stamp {
            // 顺手预热前若干条提交元数据，减少紧邻点击提交详情时的重复查询。
            for commit in parsed.iter().take(32) {
                cache.put_commit_metadata(
                    &ctx.git_common_dir,
                    commit.id.clone(),
                    stamp,
                    Arc::new(commit.clone()),
                );
            }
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

    let (topo, from_cache) = load_topo_oids(cache, ctx, cache_key.as_ref(), || {
        if caller_supplied_start {
            history::ensure_commit(git, &ctx.root, &start_commit, OPERATION_HISTORY)?;
        }
        history::read_topo_commit_ids(
            git,
            &ctx.root,
            &start_commit,
            MAX_TOPO_OIDS_PER_ENTRY,
            OPERATION_HISTORY,
        )
    })?;

    if !topo.complete && next_offset > topo.oids.len() {
        let (parsed, refs) =
            read_window_commits_and_refs(git, cache, ctx, &start_commit, offset, limit + 1)?;
        return Ok(window_page(
            parsed,
            &refs,
            limit,
            next_offset,
            Some(start_commit),
        ));
    }

    finish_topological_page(
        git,
        cache,
        ctx,
        Some(start_commit.clone()),
        Some(&start_commit),
        topo,
        from_cache,
        cache_key.as_ref(),
        offset,
        limit,
        next_offset,
    )
}
