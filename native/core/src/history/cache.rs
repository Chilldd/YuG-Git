use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::ErrorKind as IoErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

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
    pub(crate) oids: Arc<Vec<String>>,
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
    oids: Arc<Vec<String>>,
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
    pub(crate) oids: Arc<Vec<String>>,
    pub(crate) scan_truncated: bool,
}

#[derive(Debug)]
struct SearchCacheEntry {
    worktree_key: String,
    key: SearchCacheKey,
    git_common_dir_key: String,
    oids: Arc<Vec<String>>,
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct FileMetaStamp {
    exists: bool,
    len: u64,
    modified_nanos: u64,
}

impl FileMetaStamp {
    fn capture(path: &Path) -> Option<Self> {
        match fs::metadata(path) {
            Ok(meta) => Some(Self {
                exists: true,
                len: meta.len(),
                modified_nanos: modified_nanos(meta.modified().ok()),
            }),
            Err(err) if err.kind() == IoErrorKind::NotFound => Some(Self {
                exists: false,
                len: 0,
                modified_nanos: 0,
            }),
            Err(_) => None,
        }
    }
}

/// 浅克隆边界文件（`git_common_dir/shallow`）的轻量指纹。
///
/// 非浅克隆仓库仅需一次 `stat` 返回 `Absent`；浅克隆仓库读取内容计算双哈希，
/// 确保 `git fetch --unshallow` 或等长改写（`--deepen` 替换边界 OID）均立即使历史缓存失效。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ShallowStamp {
    Absent,
    Present {
        len: u64,
        modified_nanos: u64,
        content_hash: Option<(u64, u64)>,
    },
}

impl ShallowStamp {
    pub(crate) fn capture(git_common_dir: &Path) -> Option<Self> {
        let path = git_common_dir.join("shallow");
        match fs::metadata(&path) {
            Ok(meta) => {
                let len = meta.len();
                let modified_nanos = modified_nanos(meta.modified().ok());
                let content_hash = if len <= PACKED_REFS_HASH_LIMIT_BYTES {
                    let bytes = fs::read(&path).ok()?;
                    let mut hasher = DualHasher::new();
                    hasher.write_bytes(&bytes);
                    Some(hasher.finish())
                } else {
                    None
                };
                Some(Self::Present {
                    len,
                    modified_nanos,
                    content_hash,
                })
            }
            Err(err) if err.kind() == IoErrorKind::NotFound => Some(Self::Absent),
            Err(_) => None,
        }
    }

    fn write_to_hasher(self, hasher: &mut DualHasher) {
        match self {
            Self::Absent => hasher.write_bytes(b"no-shallow\0"),
            Self::Present {
                len,
                modified_nanos,
                content_hash,
            } => {
                hasher.write_bytes(b"shallow\0");
                hasher.write_u64(len);
                hasher.write_u64(modified_nanos);
                if let Some((a, b)) = content_hash {
                    hasher.write_u64(a);
                    hasher.write_u64(b);
                }
            }
        }
    }
}

/// 提交元数据缓存指纹：同时覆盖浅克隆边界（`.git/shallow`）与替换引用（`refs/replace/*`）。
///
/// `git log --no-walk=unsorted` 默认应用 `refs/replace/*`（如 `git replace --graft` 修改父提交），
/// 因此替换引用变更时必须使提交元数据缓存失效。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct CommitMetadataStamp {
    shallow: ShallowStamp,
    replace_hash_a: u64,
    replace_hash_b: u64,
}

impl CommitMetadataStamp {
    pub(crate) fn capture(git_common_dir: &Path) -> Option<Self> {
        let shallow = ShallowStamp::capture(git_common_dir)?;
        let mut hasher = DualHasher::new();

        let reftable_list = git_common_dir.join("reftable").join("tables.list");
        let has_reftable = match fs::read(&reftable_list) {
            Ok(bytes) => {
                hasher.write_bytes(b"reftable\0");
                hasher.write_bytes(&bytes);
                true
            }
            Err(err) if err.kind() == IoErrorKind::NotFound => false,
            Err(_) => return None,
        };

        if !has_reftable {
            let packed_path = git_common_dir.join("packed-refs");
            let now = SystemTime::now();
            match fs::metadata(&packed_path) {
                Ok(meta) => {
                    hasher.write_bytes(b"packed\0");
                    hasher.write_u64(meta.len());
                    let modified = meta.modified().ok();
                    hasher.write_u64(modified_nanos(modified));
                    let is_recent = modified
                        .and_then(|mtime| now.duration_since(mtime).ok())
                        .map(|age| age <= RECENT_MTIME_WINDOW)
                        .unwrap_or(true);
                    if meta.len() <= PACKED_REFS_HASH_LIMIT_BYTES && is_recent {
                        let bytes = fs::read(&packed_path).ok()?;
                        hasher.write_bytes(&bytes);
                    }
                }
                Err(err) if err.kind() == IoErrorKind::NotFound => {
                    hasher.write_bytes(b"no-packed\0");
                }
                Err(_) => return None,
            }

            let mut loose_replace = Vec::new();
            collect_loose_refs(
                &git_common_dir.join("refs").join("replace"),
                "replace",
                &mut loose_replace,
            )?;
            loose_replace.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
            let read_all_contents = loose_replace.len() <= LOOSE_REF_CONTENT_THRESHOLD;
            for item in &loose_replace {
                hasher.write_bytes(item.rel_path.as_bytes());
                hasher.write_u64(item.len);
                hasher.write_u64(modified_nanos(item.modified));
                let is_recent = item
                    .modified
                    .and_then(|mtime| now.duration_since(mtime).ok())
                    .map(|age| age <= RECENT_MTIME_WINDOW)
                    .unwrap_or(true);
                if read_all_contents || is_recent {
                    let bytes = fs::read(&item.full_path).ok()?;
                    hasher.write_bytes(&bytes);
                }
            }
        }

        let (replace_hash_a, replace_hash_b) = hasher.finish();
        Some(Self {
            shallow,
            replace_hash_a,
            replace_hash_b,
        })
    }
}

/// 共享元数据目录中 `refs/heads` / `refs/tags` / `packed-refs` 的轻量指纹，用于检测内外引用变更。
/// - 无健康监听或监听已降级时使用 `Full`（递归检查松散引用与 packed-refs/reftable）；
/// - 健康监听期间使用 `Watched`（监听纪元 + O(1) HEAD / packed-refs / reftable / refs 根目录元数据），
///   避免每次分页与详情命中触发全量松散引用递归 stat 遍历。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RefsFingerprint {
    Full {
        hash_a: u64,
        hash_b: u64,
        loose_count: usize,
    },
    Watched {
        epoch: u64,
        packed_refs: FileMetaStamp,
        reftable_list: FileMetaStamp,
        head: FileMetaStamp,
        shallow: ShallowStamp,
        loose_heads_dir: FileMetaStamp,
        loose_tags_dir: FileMetaStamp,
        loose_replace_dir: FileMetaStamp,
    },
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
        let entry = inner.topo_entries.remove(pos)?;
        let result = CachedTopoOids {
            oids: Arc::clone(&entry.oids),
            complete: entry.complete,
        };
        inner.topo_entries.push_back(entry);
        Some(result)
    }

    pub(crate) fn put_topo_oids(
        &self,
        root: &Path,
        git_common_dir: &Path,
        key: TopoCacheKey,
        oids: Arc<Vec<String>>,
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

    pub(crate) fn remove_topo_oids(
        &self,
        root: &Path,
        git_common_dir: &Path,
        key: &TopoCacheKey,
    ) {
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
        let entry = inner.search_entries.remove(pos)?;
        let result = CachedSearchOids {
            oids: Arc::clone(&entry.oids),
            scan_truncated: entry.scan_truncated,
        };
        inner.search_entries.push_back(entry);
        Some(result)
    }

    pub(crate) fn put_search_oids(
        &self,
        root: &Path,
        git_common_dir: &Path,
        key: SearchCacheKey,
        oids: Arc<Vec<String>>,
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
        let entry = inner.refs_entries.remove(pos)?;
        let refs = Arc::clone(&entry.refs);
        inner.refs_entries.push_back(entry);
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
        let entry = inner.commit_files_entries.remove(pos)?;
        let files = Arc::clone(&entry.files);
        inner.commit_files_entries.push_back(entry);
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
            || inner
                .total_cached_commit_files
                .saturating_add(files.len())
                > MAX_TOTAL_CACHED_COMMIT_FILES
        {
            let Some(evicted) = inner.commit_files_entries.pop_front() else {
                break;
            };
            inner.total_cached_commit_files = inner
                .total_cached_commit_files
                .saturating_sub(evicted.files.len());
        }

        inner.total_cached_commit_files = inner.total_cached_commit_files.saturating_add(files.len());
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
        let entry = inner.worktree_entries.remove(pos)?;
        let paths = entry.paths.clone();
        inner.worktree_entries.push_back(entry);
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
        let entry = inner.commit_metadata_entries.remove(pos)?;
        let commit = Arc::clone(&entry.commit);
        inner.commit_metadata_entries.push_back(entry);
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
    pub(crate) fn capture_refs_fingerprint(&self, git_common_dir: &Path) -> Option<RefsFingerprint> {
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

    /// 写入操作完成后清理所有 ref 快照与全分支拓扑缓存，确保后续读取立即反映最新分支与标签状态。
    pub(crate) fn invalidate_refs(&self) {
        let mut inner = self.lock();
        inner.refs_entries.clear();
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

impl RefsFingerprint {
    /// 健康监听期间的 O(1) 轻量指纹校验：只 stat 关键元数据与引用根目录，跳过全量松散引用遍历。
    pub(crate) fn capture_watched(git_common_dir: &Path, epoch: u64) -> Option<Self> {
        let packed_refs = FileMetaStamp::capture(&git_common_dir.join("packed-refs"))?;
        let reftable_list =
            FileMetaStamp::capture(&git_common_dir.join("reftable").join("tables.list"))?;
        let head = FileMetaStamp::capture(&git_common_dir.join("HEAD"))?;
        let shallow = ShallowStamp::capture(git_common_dir)?;
        let loose_heads_dir =
            FileMetaStamp::capture(&git_common_dir.join("refs").join("heads"))?;
        let loose_tags_dir = FileMetaStamp::capture(&git_common_dir.join("refs").join("tags"))?;
        let loose_replace_dir =
            FileMetaStamp::capture(&git_common_dir.join("refs").join("replace"))?;
        Some(Self::Watched {
            epoch,
            packed_refs,
            reftable_list,
            head,
            shallow,
            loose_heads_dir,
            loose_tags_dir,
            loose_replace_dir,
        })
    }

    /// 采集共享元数据目录中本地分支/标签引用的完整指纹；
    /// 遇到无法读取的异常 IO 时返回 `None`（调用方直接跳过缓存读取权威数据）。
    pub(crate) fn capture(git_common_dir: &Path) -> Option<Self> {
        let mut hasher = DualHasher::new();
        ShallowStamp::capture(git_common_dir)?.write_to_hasher(&mut hasher);

        let packed_path = git_common_dir.join("packed-refs");
        match fs::metadata(&packed_path) {
            Ok(meta) => {
                hasher.write_bytes(b"packed\0");
                hasher.write_u64(meta.len());
                hasher.write_u64(modified_nanos(meta.modified().ok()));
                if meta.len() <= PACKED_REFS_HASH_LIMIT_BYTES {
                    let bytes = fs::read(&packed_path).ok()?;
                    hasher.write_bytes(&bytes);
                }
            }
            Err(err) if err.kind() == IoErrorKind::NotFound => {
                hasher.write_bytes(b"no-packed\0");
            }
            Err(_) => return None,
        }

        let reftable_list = git_common_dir.join("reftable").join("tables.list");
        let has_reftable = match fs::read(&reftable_list) {
            Ok(bytes) => {
                hasher.write_bytes(b"reftable\0");
                hasher.write_bytes(&bytes);
                true
            }
            Err(err) if err.kind() == IoErrorKind::NotFound => false,
            Err(_) => return None,
        };

        let mut loose_refs = Vec::new();
        if !has_reftable {
            collect_loose_refs(
                &git_common_dir.join("refs").join("heads"),
                "heads",
                &mut loose_refs,
            )?;
            collect_loose_refs(
                &git_common_dir.join("refs").join("tags"),
                "tags",
                &mut loose_refs,
            )?;
            collect_loose_refs(
                &git_common_dir.join("refs").join("replace"),
                "replace",
                &mut loose_refs,
            )?;
            loose_refs.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
        }

        let now = SystemTime::now();
        let read_all_contents = loose_refs.len() <= LOOSE_REF_CONTENT_THRESHOLD;
        for item in &loose_refs {
            hasher.write_bytes(item.rel_path.as_bytes());
            hasher.write_u64(item.len);
            hasher.write_u64(modified_nanos(item.modified));
            let is_recent = item
                .modified
                .and_then(|mtime| now.duration_since(mtime).ok())
                .map(|age| age <= RECENT_MTIME_WINDOW)
                .unwrap_or(true);
            if read_all_contents || is_recent {
                let bytes = fs::read(&item.full_path).ok()?;
                hasher.write_bytes(&bytes);
            }
        }

        let (hash_a, hash_b) = hasher.finish();
        Some(Self::Full {
            hash_a,
            hash_b,
            loose_count: loose_refs.len(),
        })
    }
}

struct LooseRefMeta {
    rel_path: String,
    full_path: PathBuf,
    len: u64,
    modified: Option<SystemTime>,
}

fn collect_loose_refs(dir: &Path, prefix: &str, out: &mut Vec<LooseRefMeta>) -> Option<()> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == IoErrorKind::NotFound => return Some(()),
        Err(_) => return None,
    };
    for entry in entries {
        let entry = entry.ok()?;
        let file_name = entry.file_name();
        let name = file_name.to_string_lossy();
        let rel_path = format!("{prefix}/{name}");
        let full_path = entry.path();
        let meta = match entry.metadata() {
            Ok(meta) => meta,
            Err(err) if err.kind() == IoErrorKind::NotFound => continue,
            Err(_) => return None,
        };
        if meta.is_dir() {
            collect_loose_refs(&full_path, &rel_path, out)?;
        } else if meta.is_file() {
            out.push(LooseRefMeta {
                rel_path,
                full_path,
                len: meta.len(),
                modified: meta.modified().ok(),
            });
        }
    }
    Some(())
}

fn modified_nanos(time: Option<SystemTime>) -> u64 {
    time.and_then(|value| value.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_nanos() as u64)
        .unwrap_or(0)
}

struct DualHasher {
    a: u64,
    b: u64,
}

impl DualHasher {
    fn new() -> Self {
        Self {
            a: 0xcbf2_9ce4_8422_2325,
            b: 0x9e37_79b9_7f4a_7c15,
        }
    }

    fn write_bytes(&mut self, bytes: &[u8]) {
        for &byte in bytes {
            self.a ^= u64::from(byte);
            self.a = self.a.wrapping_mul(0x0000_0100_0000_01b3);
            self.b = self
                .b
                .rotate_left(5)
                .wrapping_add(u64::from(byte))
                .wrapping_mul(0x517c_c1b7_2722_0a95);
        }
        self.write_u64(bytes.len() as u64);
    }

    fn write_u64(&mut self, value: u64) {
        self.a ^= value;
        self.a = self.a.wrapping_mul(0x0000_0100_0000_01b3);
        self.b = self
            .b
            .wrapping_add(value ^ 0x9e37_79b9_7f4a_7c15)
            .rotate_left(13);
    }

    fn finish(self) -> (u64, u64) {
        (self.a, self.b)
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
        let oids = Arc::new(vec!["a".repeat(40), "b".repeat(40)]);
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
        fs::write(replace_dir.join("a".repeat(40)), format!("{}\n", "b".repeat(40))).unwrap();
        let after = RefsFingerprint::capture(&common_dir).expect("after replace");
        assert_ne!(before, after);

        let watched_before = RefsFingerprint::capture_watched(&common_dir, 1).expect("watched");
        fs::write(replace_dir.join("c".repeat(40)), format!("{}\n", "d".repeat(40))).unwrap();
        let watched_after = RefsFingerprint::capture_watched(&common_dir, 2).expect("watched after");
        assert_ne!(watched_before, watched_after);
    }

    #[test]
    fn search_cache_evicts_lru_and_invalidates_all_branches_entries() {
        let cache = HistoryCache::default();
        let root = Path::new("repo-search");
        let common = Path::new("repo-search/.git");
        let single_key =
            SearchCacheKey::single_commit("a".repeat(40), "  Needle  ", metadata_stamp());
        let matched = Arc::new(vec!["b".repeat(40), "c".repeat(40)]);
        cache.put_search_oids(root, common, single_key.clone(), Arc::clone(&matched), true);
        let hit = cache
            .get_search_oids(root, common, &single_key)
            .expect("single search result should be cached");
        assert_eq!(hit.oids.as_ref(), matched.as_ref());
        assert!(hit.scan_truncated);

        let fp = RefsFingerprint::Full {
            hash_a: 1,
            hash_b: 2,
            loose_count: 0,
        };
        let all_key = SearchCacheKey::all_branches(fp, None, "needle");
        assert_ne!(single_key, all_key);
        cache.put_search_oids(root, common, all_key.clone(), Arc::new(Vec::new()), false);
        cache.invalidate_refs();
        assert!(cache.get_search_oids(root, common, &all_key).is_none());
        assert!(cache.get_search_oids(root, common, &single_key).is_some());

        for idx in 0..=MAX_SEARCH_CACHE_ENTRIES {
            let key = SearchCacheKey::single_commit(format!("{idx:040x}"), "q", metadata_stamp());
            cache.put_search_oids(root, common, key, Arc::new(Vec::new()), false);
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
        assert!(matches!(fp_before, RefsFingerprint::Full { loose_count: 0, .. }));

        fs::write(
            common_dir.join("reftable").join("tables.list"),
            "0x000000000001-0x000000000002-11223344.ref\n",
        )
        .unwrap();
        let fp_after =
            RefsFingerprint::capture(common_dir).expect("reftable capture after update");
        assert_ne!(fp_before, fp_after);
    }
}
