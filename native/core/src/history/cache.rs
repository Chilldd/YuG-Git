use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::ErrorKind as IoErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::changes::DiffContent;
use crate::git::history::{ParsedCommit, ParsedCommitFile, ParsedRefs};
use crate::git::worktree::GitWorktreePaths;
use crate::paths::path_key;

const MAX_TOPO_CACHE_ENTRIES: usize = 16;
pub(crate) const MAX_TOPO_OIDS_PER_ENTRY: usize = 100_000;
const MAX_TOTAL_CACHED_OIDS: usize = 500_000;
const MAX_SEARCH_CACHE_ENTRIES: usize = 16;
const MAX_TOTAL_CACHED_SEARCH_OIDS: usize = 500_000;
const MAX_REFS_CACHE_ENTRIES: usize = 16;
const MAX_COMMIT_FILES_CACHE_ENTRIES: usize = 32;
const MAX_TOTAL_CACHED_COMMIT_FILES: usize = 50_000;
const MAX_WORKTREE_CONTEXT_CACHE_ENTRIES: usize = 16;
const MAX_COMMIT_METADATA_CACHE_ENTRIES: usize = 64;
const MAX_FIRST_PAGE_CACHE_ENTRIES: usize = 4;
const MAX_FIRST_PAGE_COMMITS_PER_ENTRY: usize = 100;
const MAX_COMMIT_FILE_DIFF_ENTRIES: usize = 8;
const MAX_COMMIT_FILE_DIFF_TOTAL_BYTES: usize = 256 * 1024;
const LOOSE_REF_CONTENT_THRESHOLD: usize = 64;
const PACKED_REFS_HASH_LIMIT_BYTES: u64 = 256 * 1024;
const RECENT_MTIME_WINDOW: Duration = Duration::from_secs(2);

/// 进程内有界历史缓存：按 `(worktree, start_commit)` 缓存不可变的 `--topo-order` 提交 OID 列表，
/// 按 `git_common_dir` 缓存本地分支/标签引用快照，并在 HEAD 或 refs 变化时自动失效。
#[derive(Debug, Default)]
pub(crate) struct HistoryCache {
    inner: Mutex<HistoryCacheInner>,
}

#[derive(Debug, Default)]
struct HistoryCacheInner {
    topo_entries: VecDeque<TopoCacheEntry>,
    total_cached_oids: usize,
    search_entries: VecDeque<SearchCacheEntry>,
    total_cached_search_oids: usize,
    refs_entries: VecDeque<RefsCacheEntry>,
    commit_files_entries: VecDeque<CommitFilesCacheEntry>,
    total_cached_commit_files: usize,
    worktree_entries: VecDeque<WorktreeContextCacheEntry>,
    commit_metadata_entries: VecDeque<CommitMetadataCacheEntry>,
    first_page_entries: VecDeque<FirstPageCacheEntry>,
    commit_file_diff_entries: VecDeque<CommitFileDiffCacheEntry>,
    total_cached_diff_bytes: usize,
    watch_states: HashMap<String, RepoWatchState>,
    next_refs_epoch: u64,
}

#[derive(Debug, Default)]
struct RepoWatchState {
    healthy_watchers: usize,
    refs_epoch: u64,
}

/// 活跃工作树监听器在 `HistoryCache` 中的引用健康监听注册句柄；
/// Drop 或降级时自动递减健康计数并推进纪元，触发回退完整指纹校验。
#[derive(Debug)]
pub(crate) struct RefsWatchRegistration {
    cache: Arc<HistoryCache>,
    git_common_dir_key: String,
    active: AtomicBool,
}

impl RefsWatchRegistration {
    pub(crate) fn notify_refs_changed(&self) {
        self.cache.bump_refs_epoch_by_key(&self.git_common_dir_key);
    }

    pub(crate) fn mark_degraded(&self) {
        if self.active.swap(false, Ordering::AcqRel) {
            self.cache
                .unregister_healthy_watcher(&self.git_common_dir_key);
        }
    }
}

impl Drop for RefsWatchRegistration {
    fn drop(&mut self) {
        self.mark_degraded();
    }
}

#[derive(Debug, Clone)]
pub(crate) struct CachedTopoOids {
    pub(crate) oids: Arc<CompactOidList>,
    /// `true` 表示包含从 `start_commit` 可达的全部提交；`false` 表示仅缓存了前 `MAX_TOPO_OIDS_PER_ENTRY` 条前缀。
    pub(crate) complete: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum TopoCacheKey {
    SingleCommit {
        start_commit: String,
        stamp: CommitMetadataStamp,
    },
    AllBranches {
        refs_fingerprint: RefsFingerprint,
        head_commit: Option<String>,
    },
}

impl TopoCacheKey {
    pub(crate) fn single_commit(start_commit: String, stamp: CommitMetadataStamp) -> Self {
        Self::SingleCommit {
            start_commit,
            stamp,
        }
    }
}

#[derive(Debug)]
struct TopoCacheEntry {
    worktree_key: String,
    key: TopoCacheKey,
    git_common_dir_key: String,
    oids: Arc<CompactOidList>,
    complete: bool,
}

/// 搜索缓存键：单一起点的历史随浅克隆边界（`.git/shallow`）与替换引用（`refs/replace/*`）变化而失效，
/// 全分支历史随 refs 指纹与 HEAD 变化而失效。
/// `query` 已规范化为 `trim().to_lowercase()`。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SearchCacheKey {
    SingleCommit {
        start_commit: String,
        query: String,
        stamp: CommitMetadataStamp,
    },
    AllBranches {
        refs_fingerprint: RefsFingerprint,
        head_commit: Option<String>,
        query: String,
    },
}

impl SearchCacheKey {
    pub(crate) fn single_commit(
        start_commit: String,
        query: &str,
        stamp: CommitMetadataStamp,
    ) -> Self {
        Self::SingleCommit {
            start_commit,
            query: normalize_search_query(query),
            stamp,
        }
    }

    pub(crate) fn all_branches(
        refs_fingerprint: RefsFingerprint,
        head_commit: Option<String>,
        query: &str,
    ) -> Self {
        Self::AllBranches {
            refs_fingerprint,
            head_commit,
            query: normalize_search_query(query),
        }
    }
}

fn normalize_search_query(query: &str) -> String {
    query.trim().to_lowercase()
}

#[derive(Debug, Clone)]
pub(crate) struct CachedSearchOids {
    pub(crate) oids: Arc<CompactOidList>,
    pub(crate) scan_truncated: bool,
}

#[derive(Debug)]
struct SearchCacheEntry {
    worktree_key: String,
    key: SearchCacheKey,
    git_common_dir_key: String,
    oids: Arc<CompactOidList>,
    scan_truncated: bool,
}

#[derive(Debug)]
struct RefsCacheEntry {
    git_common_dir_key: String,
    fingerprint: RefsFingerprint,
    refs: Arc<ParsedRefs>,
}

#[derive(Debug)]
struct CommitFilesCacheEntry {
    worktree_key: String,
    git_common_dir_key: String,
    commit_oid: String,
    base_oid: String,
    stamp: CommitMetadataStamp,
    files: Arc<Vec<ParsedCommitFile>>,
}

#[derive(Debug)]
struct WorktreeContextCacheEntry {
    root_key: String,
    paths: GitWorktreePaths,
}

#[derive(Debug)]
struct CommitMetadataCacheEntry {
    git_common_dir_key: String,
    commit_oid: String,
    stamp: CommitMetadataStamp,
    commit: Arc<ParsedCommit>,
}

#[derive(Debug, Clone)]
pub(crate) struct CachedFirstPage {
    pub(crate) commits: Arc<Vec<ParsedCommit>>,
    pub(crate) has_more: bool,
}

#[derive(Debug)]
struct FirstPageCacheEntry {
    worktree_key: String,
    git_common_dir_key: String,
    key: TopoCacheKey,
    limit: usize,
    commits: Arc<Vec<ParsedCommit>>,
    has_more: bool,
}

#[derive(Debug)]
struct CommitFileDiffCacheEntry {
    git_common_dir_key: String,
    commit_oid: String,
    base_oid: String,
    path: String,
    full_context: bool,
    stamp: CommitMetadataStamp,
    content: DiffContent,
    approx_bytes: usize,
}

mod compact_oids;
mod fingerprint;
pub(crate) use compact_oids::CompactOidList;
#[cfg(test)]
use fingerprint::ShallowStamp;
pub(crate) use fingerprint::{CommitMetadataStamp, RefsFingerprint};

// 六类缓存共用命中提升逻辑，容量和按对象数量计费的淘汰策略由各缓存维护。
fn promote<T>(entries: &mut VecDeque<T>, pos: usize) -> Option<&T> {
    let entry = entries.remove(pos)?;
    entries.push_back(entry);
    entries.back()
}

impl HistoryCache {
    fn lock(&self) -> MutexGuard<'_, HistoryCacheInner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(crate) fn get_topo_oids(
        &self,
        root: &Path,
        git_common_dir: &Path,
        key: &TopoCacheKey,
    ) -> Option<CachedTopoOids> {
        let worktree_key = path_key(root);
        let common_key = path_key(git_common_dir);
        let mut inner = self.lock();
        let pos = inner.topo_entries.iter().position(|entry| {
            entry.worktree_key == worktree_key
                && entry.key == *key
                && entry.git_common_dir_key == common_key
        })?;
        let entry = promote(&mut inner.topo_entries, pos)?;
        let result = CachedTopoOids {
            oids: Arc::clone(&entry.oids),
            complete: entry.complete,
        };
        Some(result)
    }

    pub(crate) fn put_topo_oids(
        &self,
        root: &Path,
        git_common_dir: &Path,
        key: TopoCacheKey,
        oids: Arc<CompactOidList>,
        complete: bool,
    ) {
        if oids.len() > MAX_TOTAL_CACHED_OIDS {
            return;
        }
        let worktree_key = path_key(root);
        let common_key = path_key(git_common_dir);
        let mut inner = self.lock();

        if let Some(pos) = inner.topo_entries.iter().position(|entry| {
            entry.worktree_key == worktree_key
                && entry.key == key
                && entry.git_common_dir_key == common_key
        }) {
            if let Some(removed) = inner.topo_entries.remove(pos) {
                inner.total_cached_oids =
                    inner.total_cached_oids.saturating_sub(removed.oids.len());
            }
        }

        while inner.topo_entries.len() >= MAX_TOPO_CACHE_ENTRIES
            || inner.total_cached_oids.saturating_add(oids.len()) > MAX_TOTAL_CACHED_OIDS
        {
            let Some(evicted) = inner.topo_entries.pop_front() else {
                break;
            };
            inner.total_cached_oids = inner.total_cached_oids.saturating_sub(evicted.oids.len());
        }

        inner.total_cached_oids = inner.total_cached_oids.saturating_add(oids.len());
        inner.topo_entries.push_back(TopoCacheEntry {
            worktree_key,
            key,
            git_common_dir_key: common_key,
            oids,
            complete,
        });
    }

    pub(crate) fn remove_topo_oids(&self, root: &Path, git_common_dir: &Path, key: &TopoCacheKey) {
        let worktree_key = path_key(root);
        let common_key = path_key(git_common_dir);
        let mut inner = self.lock();
        if let Some(pos) = inner.topo_entries.iter().position(|entry| {
            entry.worktree_key == worktree_key
                && entry.key == *key
                && entry.git_common_dir_key == common_key
        }) {
            if let Some(removed) = inner.topo_entries.remove(pos) {
                inner.total_cached_oids =
                    inner.total_cached_oids.saturating_sub(removed.oids.len());
            }
        }
    }

    pub(crate) fn get_search_oids(
        &self,
        root: &Path,
        git_common_dir: &Path,
        key: &SearchCacheKey,
    ) -> Option<CachedSearchOids> {
        let worktree_key = path_key(root);
        let common_key = path_key(git_common_dir);
        let mut inner = self.lock();
        let pos = inner.search_entries.iter().position(|entry| {
            entry.worktree_key == worktree_key
                && entry.key == *key
                && entry.git_common_dir_key == common_key
        })?;
        let entry = promote(&mut inner.search_entries, pos)?;
        let result = CachedSearchOids {
            oids: Arc::clone(&entry.oids),
            scan_truncated: entry.scan_truncated,
        };
        Some(result)
    }

    pub(crate) fn put_search_oids(
        &self,
        root: &Path,
        git_common_dir: &Path,
        key: SearchCacheKey,
        oids: Arc<CompactOidList>,
        scan_truncated: bool,
    ) {
        if oids.len() > MAX_TOTAL_CACHED_SEARCH_OIDS {
            return;
        }
        let worktree_key = path_key(root);
        let common_key = path_key(git_common_dir);
        let mut inner = self.lock();

        if let Some(pos) = inner.search_entries.iter().position(|entry| {
            entry.worktree_key == worktree_key
                && entry.key == key
                && entry.git_common_dir_key == common_key
        }) {
            if let Some(removed) = inner.search_entries.remove(pos) {
                inner.total_cached_search_oids = inner
                    .total_cached_search_oids
                    .saturating_sub(removed.oids.len());
            }
        }

        while inner.search_entries.len() >= MAX_SEARCH_CACHE_ENTRIES
            || inner.total_cached_search_oids.saturating_add(oids.len())
                > MAX_TOTAL_CACHED_SEARCH_OIDS
        {
            let Some(evicted) = inner.search_entries.pop_front() else {
                break;
            };
            inner.total_cached_search_oids = inner
                .total_cached_search_oids
                .saturating_sub(evicted.oids.len());
        }

        inner.total_cached_search_oids = inner.total_cached_search_oids.saturating_add(oids.len());
        inner.search_entries.push_back(SearchCacheEntry {
            worktree_key,
            key,
            git_common_dir_key: common_key,
            oids,
            scan_truncated,
        });
    }

    pub(crate) fn get_refs(
        &self,
        git_common_dir: &Path,
        fingerprint: &RefsFingerprint,
    ) -> Option<Arc<ParsedRefs>> {
        let common_key = path_key(git_common_dir);
        let mut inner = self.lock();
        let pos = inner
            .refs_entries
            .iter()
            .position(|entry| entry.git_common_dir_key == common_key)?;
        if inner.refs_entries[pos].fingerprint != *fingerprint {
            inner.refs_entries.remove(pos);
            return None;
        }
        let entry = promote(&mut inner.refs_entries, pos)?;
        let refs = Arc::clone(&entry.refs);
        Some(refs)
    }

    pub(crate) fn put_refs(
        &self,
        git_common_dir: &Path,
        fingerprint: RefsFingerprint,
        refs: Arc<ParsedRefs>,
    ) {
        let common_key = path_key(git_common_dir);
        let mut inner = self.lock();
        if let Some(pos) = inner
            .refs_entries
            .iter()
            .position(|entry| entry.git_common_dir_key == common_key)
        {
            inner.refs_entries.remove(pos);
        }
        while inner.refs_entries.len() >= MAX_REFS_CACHE_ENTRIES {
            inner.refs_entries.pop_front();
        }
        inner.refs_entries.push_back(RefsCacheEntry {
            git_common_dir_key: common_key,
            fingerprint,
            refs,
        });
    }

    pub(crate) fn get_commit_files(
        &self,
        root: &Path,
        git_common_dir: &Path,
        commit_oid: &str,
        base_oid: &str,
        stamp: CommitMetadataStamp,
    ) -> Option<Arc<Vec<ParsedCommitFile>>> {
        let worktree_key = path_key(root);
        let common_key = path_key(git_common_dir);
        let mut inner = self.lock();
        let pos = inner.commit_files_entries.iter().position(|entry| {
            entry.worktree_key == worktree_key
                && entry.git_common_dir_key == common_key
                && entry.commit_oid == commit_oid
                && entry.base_oid == base_oid
                && entry.stamp == stamp
        })?;
        let entry = promote(&mut inner.commit_files_entries, pos)?;
        let files = Arc::clone(&entry.files);
        Some(files)
    }

    pub(crate) fn put_commit_files(
        &self,
        root: &Path,
        git_common_dir: &Path,
        commit_oid: String,
        base_oid: String,
        stamp: CommitMetadataStamp,
        files: Arc<Vec<ParsedCommitFile>>,
    ) {
        if files.len() > MAX_TOTAL_CACHED_COMMIT_FILES {
            return;
        }
        let worktree_key = path_key(root);
        let common_key = path_key(git_common_dir);
        let mut inner = self.lock();

        if let Some(pos) = inner.commit_files_entries.iter().position(|entry| {
            entry.worktree_key == worktree_key
                && entry.git_common_dir_key == common_key
                && entry.commit_oid == commit_oid
                && entry.base_oid == base_oid
                && entry.stamp == stamp
        }) {
            if let Some(removed) = inner.commit_files_entries.remove(pos) {
                inner.total_cached_commit_files = inner
                    .total_cached_commit_files
                    .saturating_sub(removed.files.len());
            }
        }

        while inner.commit_files_entries.len() >= MAX_COMMIT_FILES_CACHE_ENTRIES
            || inner.total_cached_commit_files.saturating_add(files.len())
                > MAX_TOTAL_CACHED_COMMIT_FILES
        {
            let Some(evicted) = inner.commit_files_entries.pop_front() else {
                break;
            };
            inner.total_cached_commit_files = inner
                .total_cached_commit_files
                .saturating_sub(evicted.files.len());
        }

        inner.total_cached_commit_files =
            inner.total_cached_commit_files.saturating_add(files.len());
        inner.commit_files_entries.push_back(CommitFilesCacheEntry {
            worktree_key,
            git_common_dir_key: common_key,
            commit_oid,
            base_oid,
            stamp,
            files,
        });
    }

    pub(crate) fn get_worktree_context(&self, root: &Path) -> Option<GitWorktreePaths> {
        let root_key = path_key(root);
        let mut inner = self.lock();
        let pos = inner
            .worktree_entries
            .iter()
            .position(|entry| entry.root_key == root_key)?;
        let entry = promote(&mut inner.worktree_entries, pos)?;
        let paths = entry.paths.clone();
        Some(paths)
    }

    pub(crate) fn put_worktree_context(&self, paths: &GitWorktreePaths) {
        let root_key = path_key(&paths.root);
        let mut inner = self.lock();
        if let Some(pos) = inner
            .worktree_entries
            .iter()
            .position(|entry| entry.root_key == root_key)
        {
            inner.worktree_entries.remove(pos);
        }
        while inner.worktree_entries.len() >= MAX_WORKTREE_CONTEXT_CACHE_ENTRIES {
            inner.worktree_entries.pop_front();
        }
        inner.worktree_entries.push_back(WorktreeContextCacheEntry {
            root_key,
            paths: paths.clone(),
        });
    }

    pub(crate) fn get_commit_metadata(
        &self,
        git_common_dir: &Path,
        commit_oid: &str,
        stamp: CommitMetadataStamp,
    ) -> Option<Arc<ParsedCommit>> {
        let common_key = path_key(git_common_dir);
        let mut inner = self.lock();
        let pos = inner.commit_metadata_entries.iter().position(|entry| {
            entry.git_common_dir_key == common_key
                && entry.commit_oid == commit_oid
                && entry.stamp == stamp
        })?;
        let entry = promote(&mut inner.commit_metadata_entries, pos)?;
        let commit = Arc::clone(&entry.commit);
        Some(commit)
    }

    pub(crate) fn put_commit_metadata(
        &self,
        git_common_dir: &Path,
        commit_oid: String,
        stamp: CommitMetadataStamp,
        commit: Arc<ParsedCommit>,
    ) {
        let common_key = path_key(git_common_dir);
        let mut inner = self.lock();
        if let Some(pos) = inner.commit_metadata_entries.iter().position(|entry| {
            entry.git_common_dir_key == common_key
                && entry.commit_oid == commit_oid
                && entry.stamp == stamp
        }) {
            inner.commit_metadata_entries.remove(pos);
        }
        while inner.commit_metadata_entries.len() >= MAX_COMMIT_METADATA_CACHE_ENTRIES {
            inner.commit_metadata_entries.pop_front();
        }
        inner
            .commit_metadata_entries
            .push_back(CommitMetadataCacheEntry {
                git_common_dir_key: common_key,
                commit_oid,
                stamp,
                commit,
            });
    }

    /// 注册一个已成功建立引用监听的健康监听器，并推进该仓库引用纪元。
    pub(crate) fn register_healthy_watcher(
        self: &Arc<Self>,
        git_common_dir: &Path,
    ) -> RefsWatchRegistration {
        let common_key = path_key(git_common_dir);
        let mut inner = self.lock();
        inner.next_refs_epoch = inner.next_refs_epoch.wrapping_add(1);
        let epoch = inner.next_refs_epoch;
        let state = inner.watch_states.entry(common_key.clone()).or_default();
        state.healthy_watchers = state.healthy_watchers.saturating_add(1);
        state.refs_epoch = epoch;
        RefsWatchRegistration {
            cache: Arc::clone(self),
            git_common_dir_key: common_key,
            active: AtomicBool::new(true),
        }
    }

    fn bump_refs_epoch_by_key(&self, common_key: &str) {
        let mut inner = self.lock();
        inner.next_refs_epoch = inner.next_refs_epoch.wrapping_add(1);
        let epoch = inner.next_refs_epoch;
        if let Some(state) = inner.watch_states.get_mut(common_key) {
            state.refs_epoch = epoch;
        }
    }

    fn unregister_healthy_watcher(&self, common_key: &str) {
        let mut inner = self.lock();
        inner.next_refs_epoch = inner.next_refs_epoch.wrapping_add(1);
        let epoch = inner.next_refs_epoch;
        let remove = if let Some(state) = inner.watch_states.get_mut(common_key) {
            state.healthy_watchers = state.healthy_watchers.saturating_sub(1);
            state.refs_epoch = epoch;
            state.healthy_watchers == 0
        } else {
            false
        };
        if remove {
            inner.watch_states.remove(common_key);
        }
    }

    /// 采集当前仓库的引用指纹：健康监听期间走 O(1) 纪元+元数据校验，否则回退完整松散引用指纹。
    pub(crate) fn capture_refs_fingerprint(
        &self,
        git_common_dir: &Path,
    ) -> Option<RefsFingerprint> {
        let watched_epoch = {
            let common_key = path_key(git_common_dir);
            let inner = self.lock();
            inner
                .watch_states
                .get(&common_key)
                .filter(|state| state.healthy_watchers > 0)
                .map(|state| state.refs_epoch)
        };
        if let Some(epoch) = watched_epoch {
            RefsFingerprint::capture_watched(git_common_dir, epoch)
        } else {
            RefsFingerprint::capture(git_common_dir)
        }
    }

    pub(crate) fn get_first_page(
        &self,
        root: &Path,
        git_common_dir: &Path,
        key: &TopoCacheKey,
        limit: usize,
    ) -> Option<CachedFirstPage> {
        let worktree_key = path_key(root);
        let common_key = path_key(git_common_dir);
        let mut inner = self.lock();
        let pos = inner.first_page_entries.iter().position(|entry| {
            entry.worktree_key == worktree_key
                && entry.git_common_dir_key == common_key
                && entry.key == *key
                && entry.limit == limit
        })?;
        let entry = promote(&mut inner.first_page_entries, pos)?;
        Some(CachedFirstPage {
            commits: Arc::clone(&entry.commits),
            has_more: entry.has_more,
        })
    }

    pub(crate) fn put_first_page(
        &self,
        root: &Path,
        git_common_dir: &Path,
        key: TopoCacheKey,
        limit: usize,
        commits: Arc<Vec<ParsedCommit>>,
        has_more: bool,
    ) {
        if commits.len() > MAX_FIRST_PAGE_COMMITS_PER_ENTRY {
            return;
        }
        let worktree_key = path_key(root);
        let common_key = path_key(git_common_dir);
        let mut inner = self.lock();
        if let Some(pos) = inner.first_page_entries.iter().position(|entry| {
            entry.worktree_key == worktree_key
                && entry.git_common_dir_key == common_key
                && entry.key == key
                && entry.limit == limit
        }) {
            inner.first_page_entries.remove(pos);
        }
        while inner.first_page_entries.len() >= MAX_FIRST_PAGE_CACHE_ENTRIES {
            inner.first_page_entries.pop_front();
        }
        inner.first_page_entries.push_back(FirstPageCacheEntry {
            worktree_key,
            git_common_dir_key: common_key,
            key,
            limit,
            commits,
            has_more,
        });
    }

    pub(crate) fn get_commit_file_diff(
        &self,
        git_common_dir: &Path,
        commit_oid: &str,
        base_oid: &str,
        path: &str,
        full_context: bool,
        stamp: CommitMetadataStamp,
    ) -> Option<DiffContent> {
        let common_key = path_key(git_common_dir);
        let mut inner = self.lock();
        let pos = inner.commit_file_diff_entries.iter().position(|entry| {
            entry.git_common_dir_key == common_key
                && entry.commit_oid == commit_oid
                && entry.base_oid == base_oid
                && entry.path == path
                && entry.full_context == full_context
                && entry.stamp == stamp
        })?;
        let entry = promote(&mut inner.commit_file_diff_entries, pos)?;
        Some(entry.content.clone())
    }

    pub(crate) fn put_commit_file_diff(
        &self,
        git_common_dir: &Path,
        commit_oid: String,
        base_oid: String,
        path: String,
        full_context: bool,
        stamp: CommitMetadataStamp,
        content: DiffContent,
    ) {
        let approx_bytes = diff_content_approx_bytes(&content);
        if approx_bytes > MAX_COMMIT_FILE_DIFF_TOTAL_BYTES / 2 {
            return;
        }
        let common_key = path_key(git_common_dir);
        let mut inner = self.lock();
        if let Some(pos) = inner.commit_file_diff_entries.iter().position(|entry| {
            entry.git_common_dir_key == common_key
                && entry.commit_oid == commit_oid
                && entry.base_oid == base_oid
                && entry.path == path
                && entry.full_context == full_context
                && entry.stamp == stamp
        }) {
            if let Some(removed) = inner.commit_file_diff_entries.remove(pos) {
                inner.total_cached_diff_bytes = inner
                    .total_cached_diff_bytes
                    .saturating_sub(removed.approx_bytes);
            }
        }
        while inner.commit_file_diff_entries.len() >= MAX_COMMIT_FILE_DIFF_ENTRIES
            || inner.total_cached_diff_bytes.saturating_add(approx_bytes)
                > MAX_COMMIT_FILE_DIFF_TOTAL_BYTES
        {
            let Some(evicted) = inner.commit_file_diff_entries.pop_front() else {
                break;
            };
            inner.total_cached_diff_bytes = inner
                .total_cached_diff_bytes
                .saturating_sub(evicted.approx_bytes);
        }
        inner.total_cached_diff_bytes = inner.total_cached_diff_bytes.saturating_add(approx_bytes);
        inner
            .commit_file_diff_entries
            .push_back(CommitFileDiffCacheEntry {
                git_common_dir_key: common_key,
                commit_oid,
                base_oid,
                path,
                full_context,
                stamp,
                content,
                approx_bytes,
            });
    }

    /// 写入操作完成后清理所有 ref 快照与全分支拓扑缓存，确保后续读取立即反映最新分支与标签状态。
    pub(crate) fn invalidate_refs(&self) {
        let mut inner = self.lock();
        inner.refs_entries.clear();
        inner
            .first_page_entries
            .retain(|entry| !matches!(entry.key, TopoCacheKey::AllBranches { .. }));
        let mut removed_oids = 0usize;
        inner.topo_entries.retain(|entry| {
            if matches!(entry.key, TopoCacheKey::AllBranches { .. }) {
                removed_oids = removed_oids.saturating_add(entry.oids.len());
                false
            } else {
                true
            }
        });
        inner.total_cached_oids = inner.total_cached_oids.saturating_sub(removed_oids);
        let mut removed_search_oids = 0usize;
        inner.search_entries.retain(|entry| {
            if matches!(entry.key, SearchCacheKey::AllBranches { .. }) {
                removed_search_oids = removed_search_oids.saturating_add(entry.oids.len());
                false
            } else {
                true
            }
        });
        inner.total_cached_search_oids = inner
            .total_cached_search_oids
            .saturating_sub(removed_search_oids);
        inner.next_refs_epoch = inner.next_refs_epoch.wrapping_add(1);
        let epoch = inner.next_refs_epoch;
        for state in inner.watch_states.values_mut() {
            state.refs_epoch = epoch;
        }
    }
}

fn diff_content_approx_bytes(content: &DiffContent) -> usize {
    match content {
        DiffContent::Text { patch, .. } => patch.len().saturating_add(64),
        DiffContent::Binary { summary } => summary.len().saturating_add(64),
        DiffContent::Limited { reason } => reason.len().saturating_add(64),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn metadata_stamp() -> CommitMetadataStamp {
        CommitMetadataStamp {
            shallow: ShallowStamp::Absent,
            replace_hash_a: 0,
            replace_hash_b: 0,
        }
    }

    #[test]
    fn topo_cache_preserves_complete_flag_for_bounded_prefix() {
        let cache = HistoryCache::default();
        let root = Path::new("repo-a");
        let common = Path::new("repo-a/.git");
        let oids = Arc::new(CompactOidList::from_hex_strings(vec![
            "a".repeat(40),
            "b".repeat(40),
        ]));
        let key = TopoCacheKey::single_commit("a".repeat(40), metadata_stamp());
        cache.put_topo_oids(root, common, key.clone(), Arc::clone(&oids), false);

        let hit = cache
            .get_topo_oids(root, common, &key)
            .expect("prefix entry should be cached");
        assert!(!hit.complete);
        assert_eq!(hit.oids.len(), 2);
    }

    #[test]
    fn refs_fingerprint_ignores_head_and_shares_cache_across_worktrees() {
        let unique = format!(
            "yug-git-refs-fp-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let common_dir = std::env::temp_dir().join(unique);
        let heads_dir = common_dir.join("refs").join("heads");
        fs::create_dir_all(&heads_dir).unwrap();
        fs::write(common_dir.join("HEAD"), "ref: refs/heads/main\n").unwrap();
        fs::write(heads_dir.join("main"), format!("{}\n", "1".repeat(40))).unwrap();

        let fp_before = RefsFingerprint::capture(&common_dir).expect("capture initial");
        let cache = HistoryCache::default();
        let refs = Arc::new(ParsedRefs {
            branches: HashMap::new(),
            tags: HashMap::new(),
        });
        cache.put_refs(&common_dir, fp_before.clone(), Arc::clone(&refs));

        // 修改 HEAD 不影响共享 refs 指纹，多工作树可共享同一份 refs 缓存。
        fs::write(common_dir.join("HEAD"), "ref: refs/heads/feature\n").unwrap();
        let fp_after_head = RefsFingerprint::capture(&common_dir).expect("capture after HEAD edit");
        assert_eq!(fp_before, fp_after_head);
        assert!(cache.get_refs(&common_dir, &fp_after_head).is_some());

        // 修改实际分支引用后指纹立即变化并触发失效。
        fs::write(heads_dir.join("main"), format!("{}\n", "2".repeat(40))).unwrap();
        let fp_after_ref = RefsFingerprint::capture(&common_dir).expect("capture after ref edit");
        assert_ne!(fp_before, fp_after_ref);
        assert!(cache.get_refs(&common_dir, &fp_after_ref).is_none());

        let _ = fs::remove_dir_all(&common_dir);
    }

    #[test]
    fn commit_files_cache_hits_and_evicts_lru_entries() {
        use crate::git::history::ParsedCommitStatus;

        let cache = HistoryCache::default();
        let root = Path::new("repo-files");
        let common = Path::new("repo-files/.git");
        let base = "1".repeat(40);

        let stamp = metadata_stamp();
        for idx in 0..=MAX_COMMIT_FILES_CACHE_ENTRIES {
            let commit = format!("{idx:040x}");
            let files = Arc::new(vec![ParsedCommitFile {
                path: format!("f{idx}.txt"),
                original_path: None,
                status: ParsedCommitStatus::Modified,
            }]);
            cache.put_commit_files(root, common, commit, base.clone(), stamp, files);
            // 访问第 0 项使其保持较新，从而淘汰第 1 项。
            if idx == 1 {
                let first = format!("{:040x}", 0);
                assert!(cache
                    .get_commit_files(root, common, &first, &base, stamp)
                    .is_some());
            }
        }

        let zero = format!("{:040x}", 0);
        let one = format!("{:040x}", 1);
        assert!(cache
            .get_commit_files(root, common, &zero, &base, stamp)
            .is_some());
        assert!(cache
            .get_commit_files(root, common, &one, &base, stamp)
            .is_none());

        // 替换引用/浅克隆元数据指纹变化后，旧的提交文件列表缓存不得命中。
        let updated_stamp = CommitMetadataStamp {
            shallow: ShallowStamp::Absent,
            replace_hash_a: 42,
            replace_hash_b: 99,
        };
        assert!(cache
            .get_commit_files(root, common, &zero, &base, updated_stamp)
            .is_none());
    }

    #[test]
    fn refs_fingerprint_changes_when_replace_refs_change() {
        let dir = tempfile::tempdir().expect("tempdir");
        let common_dir = dir.path().join(".git");
        fs::create_dir_all(common_dir.join("refs").join("heads")).unwrap();

        let before = RefsFingerprint::capture(&common_dir).expect("before replace");
        let replace_dir = common_dir.join("refs").join("replace");
        fs::create_dir_all(&replace_dir).unwrap();
        fs::write(
            replace_dir.join("a".repeat(40)),
            format!("{}\n", "b".repeat(40)),
        )
        .unwrap();
        let after = RefsFingerprint::capture(&common_dir).expect("after replace");
        assert_ne!(before, after);

        let watched_before = RefsFingerprint::capture_watched(&common_dir, 1).expect("watched");
        fs::write(
            replace_dir.join("c".repeat(40)),
            format!("{}\n", "d".repeat(40)),
        )
        .unwrap();
        let watched_after =
            RefsFingerprint::capture_watched(&common_dir, 2).expect("watched after");
        assert_ne!(watched_before, watched_after);
    }

    #[test]
    fn search_cache_evicts_lru_and_invalidates_all_branches_entries() {
        let cache = HistoryCache::default();
        let root = Path::new("repo-search");
        let common = Path::new("repo-search/.git");
        let single_key =
            SearchCacheKey::single_commit("a".repeat(40), "  Needle  ", metadata_stamp());
        let matched = Arc::new(CompactOidList::from_hex_strings(vec![
            "b".repeat(40),
            "c".repeat(40),
        ]));
        cache.put_search_oids(root, common, single_key.clone(), Arc::clone(&matched), true);
        let hit = cache
            .get_search_oids(root, common, &single_key)
            .expect("single search result should be cached");
        assert_eq!(hit.oids.to_strings(), matched.to_strings());
        assert!(hit.scan_truncated);

        let fp = RefsFingerprint::Full {
            hash_a: 1,
            hash_b: 2,
            loose_count: 0,
        };
        let all_key = SearchCacheKey::all_branches(fp, None, "needle");
        assert_ne!(single_key, all_key);
        cache.put_search_oids(
            root,
            common,
            all_key.clone(),
            Arc::new(CompactOidList::Empty),
            false,
        );
        cache.invalidate_refs();
        assert!(cache.get_search_oids(root, common, &all_key).is_none());
        assert!(cache.get_search_oids(root, common, &single_key).is_some());

        for idx in 0..=MAX_SEARCH_CACHE_ENTRIES {
            let key = SearchCacheKey::single_commit(format!("{idx:040x}"), "q", metadata_stamp());
            cache.put_search_oids(root, common, key, Arc::new(CompactOidList::Empty), false);
        }
        let first = SearchCacheKey::single_commit(format!("{:040x}", 0), "q", metadata_stamp());
        let second = SearchCacheKey::single_commit(format!("{:040x}", 1), "q", metadata_stamp());
        assert!(cache.get_search_oids(root, common, &first).is_none());
        assert!(cache.get_search_oids(root, common, &second).is_some());
    }

    #[test]
    fn shallow_stamp_detects_boundary_updates_and_unshallow() {
        let dir = tempfile::tempdir().expect("tempdir");
        let common_dir = dir.path().join(".git");
        fs::create_dir_all(&common_dir).unwrap();

        let absent = ShallowStamp::capture(&common_dir).expect("absent");
        assert_eq!(absent, ShallowStamp::Absent);

        let shallow_file = common_dir.join("shallow");
        fs::write(&shallow_file, format!("{}\n", "1".repeat(40))).unwrap();
        let shallow_v1 = ShallowStamp::capture(&common_dir).expect("shallow v1");
        assert_ne!(absent, shallow_v1);

        // 等长替换边界提交并恢复原 mtime 时仍能识别变化。
        let orig_mtime = fs::metadata(&shallow_file).unwrap().modified().unwrap();
        fs::write(&shallow_file, format!("{}\n", "2".repeat(40))).unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(&shallow_file)
            .unwrap()
            .set_modified(orig_mtime)
            .expect("restore shallow mtime");
        let shallow_v2 = ShallowStamp::capture(&common_dir).expect("shallow v2");
        assert_ne!(shallow_v1, shallow_v2);

        fs::remove_file(&shallow_file).unwrap();
        let after_unshallow = ShallowStamp::capture(&common_dir).expect("after unshallow");
        assert_eq!(after_unshallow, ShallowStamp::Absent);
    }

    #[test]
    fn watched_refs_fingerprint_uses_epoch_and_falls_back_on_degrade_without_aba() {
        let dir = tempfile::tempdir().expect("tempdir");
        let common_dir = dir.path().join(".git");
        let heads_dir = common_dir.join("refs").join("heads");
        fs::create_dir_all(&heads_dir).unwrap();
        fs::write(common_dir.join("HEAD"), "ref: refs/heads/main\n").unwrap();
        fs::write(heads_dir.join("main"), format!("{}\n", "1".repeat(40))).unwrap();

        let cache = Arc::new(HistoryCache::default());
        let refs = Arc::new(ParsedRefs {
            branches: HashMap::new(),
            tags: HashMap::new(),
        });

        // 无监听时回退完整指纹。
        let fp_unwatched = cache
            .capture_refs_fingerprint(&common_dir)
            .expect("unwatched fp");
        assert!(matches!(fp_unwatched, RefsFingerprint::Full { .. }));

        // 健康监听期间使用 Watched 轻量指纹。
        let reg1 = cache.register_healthy_watcher(&common_dir);
        let fp_watched_1 = cache
            .capture_refs_fingerprint(&common_dir)
            .expect("watched fp 1");
        assert!(matches!(fp_watched_1, RefsFingerprint::Watched { .. }));
        cache.put_refs(&common_dir, fp_watched_1.clone(), Arc::clone(&refs));
        assert!(cache.get_refs(&common_dir, &fp_watched_1).is_some());

        // 监听器收到 refs 变更信号后立即推进纪元并使旧指纹失效。
        reg1.notify_refs_changed();
        let fp_watched_2 = cache
            .capture_refs_fingerprint(&common_dir)
            .expect("watched fp 2");
        assert_ne!(fp_watched_1, fp_watched_2);
        assert!(cache.get_refs(&common_dir, &fp_watched_2).is_none());
        cache.put_refs(&common_dir, fp_watched_2.clone(), Arc::clone(&refs));

        // 即使尚未收到异步事件，packed-refs 变化也通过 O(1) 元数据校验立即失效。
        fs::write(common_dir.join("packed-refs"), "# pack-refs\n").unwrap();
        let fp_after_packed = cache
            .capture_refs_fingerprint(&common_dir)
            .expect("watched fp after packed-refs");
        assert_ne!(fp_watched_2, fp_after_packed);
        assert!(cache.get_refs(&common_dir, &fp_after_packed).is_none());

        // 监听降级或停止后立即回退完整指纹校验。
        reg1.mark_degraded();
        let fp_degraded = cache
            .capture_refs_fingerprint(&common_dir)
            .expect("degraded fp");
        assert!(matches!(fp_degraded, RefsFingerprint::Full { .. }));

        // 重新启动新监听器后纪元单调递增，不会与旧 Watched 条目发生 ABA 碰撞。
        let reg2 = cache.register_healthy_watcher(&common_dir);
        let fp_watched_3 = cache
            .capture_refs_fingerprint(&common_dir)
            .expect("watched fp 3");
        assert_ne!(fp_watched_1, fp_watched_3);
        assert_ne!(fp_watched_2, fp_watched_3);
        drop(reg2);
        assert!(matches!(
            cache.capture_refs_fingerprint(&common_dir),
            Some(RefsFingerprint::Full { .. })
        ));
    }

    #[test]
    fn refs_fingerprint_captures_reftable_when_refs_heads_is_stub_file() {
        let dir = tempfile::tempdir().expect("tempdir");
        let common_dir = dir.path();
        fs::create_dir_all(common_dir.join("reftable")).unwrap();
        fs::create_dir_all(common_dir.join("refs")).unwrap();
        fs::write(
            common_dir.join("refs").join("heads"),
            "this repository uses the reftable format\n",
        )
        .unwrap();
        fs::write(
            common_dir.join("reftable").join("tables.list"),
            "0x000000000001-0x000000000001-aabbccdd.ref\n",
        )
        .unwrap();

        let fp_before =
            RefsFingerprint::capture(common_dir).expect("reftable capture should succeed");
        assert!(matches!(
            fp_before,
            RefsFingerprint::Full { loose_count: 0, .. }
        ));

        fs::write(
            common_dir.join("reftable").join("tables.list"),
            "0x000000000001-0x000000000002-11223344.ref\n",
        )
        .unwrap();
        let fp_after = RefsFingerprint::capture(common_dir).expect("reftable capture after update");
        assert_ne!(fp_before, fp_after);
    }
}
