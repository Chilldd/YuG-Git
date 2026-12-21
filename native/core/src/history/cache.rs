use std::collections::VecDeque;
use std::fs;
use std::io::ErrorKind as IoErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::git::history::{ParsedCommitFile, ParsedRefs};
use crate::paths::path_key;

const MAX_TOPO_CACHE_ENTRIES: usize = 16;
pub(crate) const MAX_TOPO_OIDS_PER_ENTRY: usize = 100_000;
const MAX_TOTAL_CACHED_OIDS: usize = 500_000;
const MAX_REFS_CACHE_ENTRIES: usize = 16;
const MAX_COMMIT_FILES_CACHE_ENTRIES: usize = 32;
const MAX_TOTAL_CACHED_COMMIT_FILES: usize = 50_000;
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
    refs_entries: VecDeque<RefsCacheEntry>,
    commit_files_entries: VecDeque<CommitFilesCacheEntry>,
    total_cached_commit_files: usize,
}

#[derive(Debug, Clone)]
pub(crate) struct CachedTopoOids {
    pub(crate) oids: Arc<Vec<String>>,
    /// `true` 表示包含从 `start_commit` 可达的全部提交；`false` 表示仅缓存了前 `MAX_TOPO_OIDS_PER_ENTRY` 条前缀。
    pub(crate) complete: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum TopoCacheKey {
    SingleCommit(String),
    AllBranches {
        refs_fingerprint: RefsFingerprint,
        head_commit: Option<String>,
    },
}

#[derive(Debug)]
struct TopoCacheEntry {
    worktree_key: String,
    key: TopoCacheKey,
    git_common_dir_key: String,
    oids: Arc<Vec<String>>,
    complete: bool,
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
    files: Arc<Vec<ParsedCommitFile>>,
}

/// 共享元数据目录中 `refs/heads` / `refs/tags` / `packed-refs` 的轻量指纹，用于检测内外引用变更。
/// 不包含单工作树专属 `HEAD`，使同一仓库的多个 linked worktree 可共享 refs 缓存。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RefsFingerprint {
    hash_a: u64,
    hash_b: u64,
    loose_count: usize,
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

        if let Some(pos) = inner
            .topo_entries
            .iter()
            .position(|entry| entry.worktree_key == worktree_key && entry.key == key)
        {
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

    pub(crate) fn remove_topo_oids(&self, root: &Path, key: &TopoCacheKey) {
        let worktree_key = path_key(root);
        let mut inner = self.lock();
        if let Some(pos) = inner
            .topo_entries
            .iter()
            .position(|entry| entry.worktree_key == worktree_key && entry.key == *key)
        {
            if let Some(removed) = inner.topo_entries.remove(pos) {
                inner.total_cached_oids =
                    inner.total_cached_oids.saturating_sub(removed.oids.len());
            }
        }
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
    ) -> Option<Arc<Vec<ParsedCommitFile>>> {
        let worktree_key = path_key(root);
        let common_key = path_key(git_common_dir);
        let mut inner = self.lock();
        let pos = inner.commit_files_entries.iter().position(|entry| {
            entry.worktree_key == worktree_key
                && entry.git_common_dir_key == common_key
                && entry.commit_oid == commit_oid
                && entry.base_oid == base_oid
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
            files,
        });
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
    }
}

impl RefsFingerprint {
    /// 采集共享元数据目录中本地分支/标签引用的轻量指纹；
    /// 遇到无法读取的异常 IO 时返回 `None`（调用方直接跳过缓存读取权威数据）。
    pub(crate) fn capture(git_common_dir: &Path) -> Option<Self> {
        let mut hasher = DualHasher::new();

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
        match fs::read(&reftable_list) {
            Ok(bytes) => {
                hasher.write_bytes(b"reftable\0");
                hasher.write_bytes(&bytes);
            }
            Err(err) if err.kind() == IoErrorKind::NotFound => {}
            Err(_) => return None,
        }

        let mut loose_refs = Vec::new();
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
        loose_refs.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));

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
        Some(Self {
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

    #[test]
    fn topo_cache_preserves_complete_flag_for_bounded_prefix() {
        let cache = HistoryCache::default();
        let root = Path::new("repo-a");
        let common = Path::new("repo-a/.git");
        let oids = Arc::new(vec!["a".repeat(40), "b".repeat(40)]);
        let key = TopoCacheKey::SingleCommit("a".repeat(40));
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

        for idx in 0..=MAX_COMMIT_FILES_CACHE_ENTRIES {
            let commit = format!("{idx:040x}");
            let files = Arc::new(vec![ParsedCommitFile {
                path: format!("f{idx}.txt"),
                original_path: None,
                status: ParsedCommitStatus::Modified,
            }]);
            cache.put_commit_files(root, common, commit, base.clone(), files);
            // 访问第 0 项使其保持较新，从而淘汰第 1 项。
            if idx == 1 {
                let first = format!("{:040x}", 0);
                assert!(cache.get_commit_files(root, common, &first, &base).is_some());
            }
        }

        let zero = format!("{:040x}", 0);
        let one = format!("{:040x}", 1);
        assert!(cache.get_commit_files(root, common, &zero, &base).is_some());
        assert!(cache.get_commit_files(root, common, &one, &base).is_none());
    }
}
