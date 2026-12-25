use std::sync::Arc;

use crate::error::CoreError;
use crate::git::history::{self, ParsedCommit, ParsedRefs};
use crate::git::worktree::WorktreeContext;
use crate::git::GitCli;

use super::super::cache::{
    CachedTopoOids, CompactOidList, HistoryCache, TopoCacheKey, MAX_TOPO_OIDS_PER_ENTRY,
};
use super::super::model::HistoryPage;
use super::shared::{
    map_summary, read_all_branches_window_commits_and_refs, read_page_commits_and_refs,
    read_window_commits_and_refs, slice_oids,
};
use super::OPERATION_HISTORY;

pub(super) fn empty_page(start_commit: Option<String>, scan_truncated: bool) -> HistoryPage {
    HistoryPage {
        start_commit,
        commits: Vec::new(),
        next_offset: None,
        scan_truncated,
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn window_page(
    mut parsed: Vec<ParsedCommit>,
    refs: &ParsedRefs,
    limit: usize,
    next_offset: usize,
    start_commit: Option<String>,
) -> HistoryPage {
    let has_more = parsed.len() > limit;
    if has_more {
        parsed.truncate(limit);
    }
    let commits = parsed
        .into_iter()
        .map(|commit| map_summary(commit, refs))
        .collect();
    HistoryPage {
        start_commit,
        commits,
        next_offset: has_more.then_some(next_offset),
        scan_truncated: false,
    }
}

pub(super) fn load_topo_oids(
    cache: &HistoryCache,
    ctx: &WorktreeContext,
    cache_key: Option<&TopoCacheKey>,
    load: impl FnOnce() -> Result<(Vec<String>, bool), CoreError>,
) -> Result<(CachedTopoOids, bool), CoreError> {
    if let Some(key) = cache_key {
        if let Some(cached) = cache.get_topo_oids(&ctx.root, &ctx.git_common_dir, key) {
            return Ok((cached, true));
        }
    }
    let (raw_oids, complete) = load()?;
    let fresh = Arc::new(CompactOidList::from_hex_strings(raw_oids));
    if let Some(key) = cache_key {
        cache.put_topo_oids(
            &ctx.root,
            &ctx.git_common_dir,
            key.clone(),
            Arc::clone(&fresh),
            complete,
        );
    }
    Ok((
        CachedTopoOids {
            oids: fresh,
            complete,
        },
        false,
    ))
}

#[allow(clippy::too_many_arguments)]
pub(super) fn retry_cached_page(
    git: &GitCli,
    cache: &HistoryCache,
    ctx: &WorktreeContext,
    cache_key: &TopoCacheKey,
    start_commit: Option<String>,
    single_start: Option<&str>,
    offset: usize,
    limit: usize,
    next_offset: usize,
) -> Result<HistoryPage, CoreError> {
    cache.remove_topo_oids(&ctx.root, &ctx.git_common_dir, cache_key);
    let (raw_oids, complete) = if let Some(start) = single_start {
        history::ensure_commit(git, &ctx.root, start, OPERATION_HISTORY)?;
        history::read_topo_commit_ids(
            git,
            &ctx.root,
            start,
            MAX_TOPO_OIDS_PER_ENTRY,
            OPERATION_HISTORY,
        )?
    } else {
        history::read_all_branches_topo_commit_ids(
            git,
            &ctx.root,
            start_commit.as_deref(),
            MAX_TOPO_OIDS_PER_ENTRY,
            OPERATION_HISTORY,
        )?
    };
    let fresh = Arc::new(CompactOidList::from_hex_strings(raw_oids));
    cache.put_topo_oids(
        &ctx.root,
        &ctx.git_common_dir,
        cache_key.clone(),
        Arc::clone(&fresh),
        complete,
    );
    if !complete && next_offset > fresh.len() {
        let (parsed, refs) = if let Some(start) = single_start {
            read_window_commits_and_refs(git, cache, ctx, start, offset, limit + 1)?
        } else {
            read_all_branches_window_commits_and_refs(
                git,
                cache,
                ctx,
                start_commit.as_deref(),
                offset,
                limit + 1,
            )?
        };
        return Ok(window_page(parsed, &refs, limit, next_offset, start_commit));
    }
    let (retry_oids, retry_has_more) = slice_oids(&fresh, offset, limit, complete);
    if retry_oids.is_empty() {
        return Ok(empty_page(start_commit, false));
    }
    let (retry_parsed, retry_refs) = read_page_commits_and_refs(git, cache, ctx, &retry_oids)?;
    let commits = retry_parsed
        .into_iter()
        .map(|commit| map_summary(commit, &retry_refs))
        .collect();
    Ok(HistoryPage {
        start_commit,
        commits,
        next_offset: retry_has_more.then_some(next_offset),
        scan_truncated: false,
    })
}

#[allow(clippy::too_many_arguments)]
pub(super) fn finish_topological_page(
    git: &GitCli,
    cache: &HistoryCache,
    ctx: &WorktreeContext,
    start_commit: Option<String>,
    single_start: Option<&str>,
    topo: CachedTopoOids,
    from_cache: bool,
    cache_key: Option<&TopoCacheKey>,
    offset: usize,
    limit: usize,
    next_offset: usize,
) -> Result<HistoryPage, CoreError> {
    let (page_oids, has_more) = slice_oids(&topo.oids, offset, limit, topo.complete);
    if page_oids.is_empty() {
        return Ok(empty_page(start_commit, false));
    }
    let (parsed, refs) = match read_page_commits_and_refs(git, cache, ctx, &page_oids) {
        Ok(result) => result,
        Err(err) if from_cache => {
            let Some(key) = cache_key else {
                return Err(err);
            };
            return retry_cached_page(
                git,
                cache,
                ctx,
                key,
                start_commit,
                single_start,
                offset,
                limit,
                next_offset,
            );
        }
        Err(err) => return Err(err),
    };
    let commits = parsed
        .into_iter()
        .map(|commit| map_summary(commit, &refs))
        .collect();
    Ok(HistoryPage {
        start_commit,
        commits,
        next_offset: has_more.then_some(next_offset),
        scan_truncated: false,
    })
}
