use std::collections::HashSet;
use std::path::Path;
use std::sync::RwLock;

use crate::git::ignore::{
    check_ignore_verbose, has_no_tracked_entries, is_whole_dir_ignored_by_status,
};
use crate::git::GitCli;
use crate::paths::{relative_git_path, same_path};

use super::model::WatchPaths;
use super::paths::{match_dir_prefix, DirMatch};

const MAX_IGNORED_DIRS: usize = 64;
const MAX_NEGATIVE_CACHE: usize = 128;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CacheLookup {
    /// 不在已缓存的忽略目录中。
    Miss,
    /// 严格位于某个已缓存忽略目录内部，可直接静默丢弃。
    InsideIgnoredDir,
    /// 恰好命中缓存目录自身（如被删除/重命名），应清空缓存并放行。
    ExactIgnoredDir,
}

#[derive(Debug, Default)]
struct Inner {
    generation: u64,
    ignored_dirs: Vec<String>,
    not_ignored: HashSet<String>,
}

/// 按需填充的纯忽略目录前缀缓存。
///
/// 仅缓存由仓库内 `.gitignore` / `.git/info/exclude` 明确忽略且不含任何已跟踪文件的目录，
/// 避免构建风暴持续触发 `git status`，同时在规则、索引或目录自身变化时立即失效。
#[derive(Debug, Default)]
pub(crate) struct IgnoredDirCache {
    inner: RwLock<Inner>,
}

impl IgnoredDirCache {
    pub(crate) fn lookup(&self, rel: &str) -> CacheLookup {
        let guard = self
            .inner
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        for dir in &guard.ignored_dirs {
            match match_dir_prefix(dir, rel) {
                DirMatch::Descendant => return CacheLookup::InsideIgnoredDir,
                DirMatch::Exact => return CacheLookup::ExactIgnoredDir,
                DirMatch::None => {}
            }
        }
        CacheLookup::Miss
    }

    pub(crate) fn generation(&self) -> u64 {
        self.inner
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .generation
    }

    /// 过滤掉已知未忽略或已被覆盖的候选目录；若全部已探测过返回空。
    pub(crate) fn filter_unprobed(&self, candidates: Vec<String>) -> Vec<String> {
        let guard = self
            .inner
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        candidates
            .into_iter()
            .filter(|cand| {
                let key = normalize_cache_key(cand);
                if guard.not_ignored.contains(&key) {
                    return false;
                }
                !guard
                    .ignored_dirs
                    .iter()
                    .any(|dir| match_dir_prefix(dir, cand) != DirMatch::None)
            })
            .collect()
    }

    /// 仅当探测启动时的 `expected_gen` 仍未过时，才写入探测结果。
    pub(crate) fn apply_probe_result(
        &self,
        expected_gen: u64,
        ignored_dir: Option<String>,
        not_ignored_dirs: &[String],
    ) {
        let mut guard = self
            .inner
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard.generation != expected_gen {
            return;
        }
        if let Some(dir) = ignored_dir {
            if !guard
                .ignored_dirs
                .iter()
                .any(|existing| match_dir_prefix(existing, &dir) != DirMatch::None)
            {
                if guard.ignored_dirs.len() >= MAX_IGNORED_DIRS {
                    guard.ignored_dirs.remove(0);
                }
                guard.ignored_dirs.push(dir);
            }
        }
        for dir in not_ignored_dirs {
            if guard.not_ignored.len() >= MAX_NEGATIVE_CACHE {
                guard.not_ignored.clear();
            }
            guard.not_ignored.insert(normalize_cache_key(dir));
        }
    }

    pub(crate) fn invalidate(&self) {
        let mut guard = self
            .inner
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.generation = guard.generation.wrapping_add(1);
        guard.ignored_dirs.clear();
        guard.not_ignored.clear();
    }
}

fn normalize_cache_key(dir: &str) -> String {
    #[cfg(windows)]
    {
        dir.to_lowercase()
    }
    #[cfg(not(windows))]
    {
        dir.to_owned()
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct ProbeOutcome {
    pub ignored_dir: Option<String>,
    pub not_ignored_dirs: Vec<String>,
}

/// 使用系统 Git 对一组由浅到深的候选目录做严格校验：
/// 1. `git check-ignore -v -z --stdin` 证明目录本身被仓库内 `.gitignore` 或 `info/exclude` 忽略；
/// 2. `git ls-files -z -- <dir>` 证明该目录下没有任何已跟踪文件或子模块。
pub(crate) fn probe_ignored_ancestor(
    git: &GitCli,
    paths: &WatchPaths,
    candidates: &[String],
) -> Option<ProbeOutcome> {
    if candidates.is_empty() {
        return None;
    }
    let matches = check_ignore_verbose(git, &paths.root, candidates)?;
    let mut not_ignored = Vec::new();
    for candidate in candidates {
        let query = format!("{candidate}/");
        let matched = matches
            .iter()
            .find(|item| item.pathname == query || item.pathname == *candidate);
        let Some(entry) = matched else {
            not_ignored.push(candidate.clone());
            continue;
        };
        if entry.pattern.starts_with('!') || !is_repo_local_ignore_source(&entry.source, paths) {
            // 否定规则或来自仓库外全局 excludes 文件的规则不缓存。
            not_ignored.push(candidate.clone());
            continue;
        }
        if is_whole_dir_ignored_by_status(git, &paths.root, candidate)
            && has_no_tracked_entries(git, &paths.root, candidate)
        {
            return Some(ProbeOutcome {
                ignored_dir: Some(candidate.clone()),
                not_ignored_dirs: not_ignored,
            });
        }
        not_ignored.push(candidate.clone());
    }

    Some(ProbeOutcome {
        ignored_dir: None,
        not_ignored_dirs: not_ignored,
    })
}

fn is_repo_local_ignore_source(source: &str, paths: &WatchPaths) -> bool {
    if source.is_empty() {
        return false;
    }
    let raw = Path::new(source);
    let resolved = if raw.is_relative() {
        paths.root.join(raw)
    } else {
        raw.to_path_buf()
    };
    if relative_git_path(&paths.root, &resolved).is_some() {
        return true;
    }
    let info_exclude = paths.git_dir.join("info").join("exclude");
    if same_path(&resolved, &info_exclude) {
        return true;
    }
    let common_exclude = paths.git_common_dir.join("info").join("exclude");
    same_path(&resolved, &common_exclude)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_rejects_stale_generation_and_handles_exact_dir() {
        let cache = IgnoredDirCache::default();
        let gen0 = cache.generation();
        cache.invalidate();
        cache.apply_probe_result(gen0, Some("target".to_owned()), &[]);
        assert_eq!(cache.lookup("target/a.o"), CacheLookup::Miss);

        let gen1 = cache.generation();
        cache.apply_probe_result(gen1, Some("target".to_owned()), &["src".to_owned()]);
        assert_eq!(
            cache.lookup("target/debug/a.o"),
            CacheLookup::InsideIgnoredDir
        );
        assert_eq!(cache.lookup("target"), CacheLookup::ExactIgnoredDir);
        assert_eq!(cache.lookup("target-2/a.o"), CacheLookup::Miss);
        assert!(cache.filter_unprobed(vec!["src".to_owned()]).is_empty());
    }
}
