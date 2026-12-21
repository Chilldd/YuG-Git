use std::collections::HashSet;
use std::path::Path;
use std::sync::RwLock;

use crate::git::{execute, execute_with_input, GitCli};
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
    const OP: &str = "探测忽略目录";
    let target = paths.root.display().to_string();

    let mut stdin = Vec::new();
    for dir in candidates {
        stdin.extend_from_slice(dir.as_bytes());
        stdin.push(b'/');
        stdin.push(0);
    }

    let check = execute_with_input(
        git,
        &paths.root,
        &["--no-optional-locks", "check-ignore", "-v", "-z", "--stdin"],
        &stdin,
        OP,
        &target,
    )
    .ok()?;

    // git check-ignore 约定：exit 0 有匹配，exit 1 全部未忽略，exit 128 出错。
    if !check.success {
        if check.exit_code == Some(1) {
            return Some(ProbeOutcome {
                ignored_dir: None,
                not_ignored_dirs: candidates.to_vec(),
            });
        }
        return None;
    }

    let matches = parse_check_ignore_verbose(&check.stdout)?;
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

/// 使用 `git status --porcelain=v2 -z --ignored=matching -- <dir>` 严格确认
/// Git 本身将整个目录折叠为单一 `! <dir>/` 忽略条目（排除 `dir/*`、`dir/**` 等允许否定例外的情况）。
fn is_whole_dir_ignored_by_status(git: &GitCli, root: &Path, dir: &str) -> bool {
    let target = root.display().to_string();
    let Ok(output) = execute(
        git,
        root,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v2",
            "-z",
            "--ignored=matching",
            "--",
            dir,
        ],
        "确认整目录忽略状态",
        &target,
    ) else {
        return false;
    };
    if !output.success {
        return false;
    }
    let expected = format!("! {dir}/\0");
    output.stdout == expected.as_bytes()
}

fn has_no_tracked_entries(git: &GitCli, root: &Path, dir: &str) -> bool {
    let target = root.display().to_string();
    let Ok(output) = execute(
        git,
        root,
        &["--no-optional-locks", "ls-files", "-z", "--", dir],
        "检查忽略目录已跟踪文件",
        &target,
    ) else {
        return false;
    };
    output.success && output.stdout.is_empty()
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

#[derive(Debug, PartialEq, Eq)]
struct CheckIgnoreRecord {
    source: String,
    pattern: String,
    pathname: String,
}

fn parse_check_ignore_verbose(bytes: &[u8]) -> Option<Vec<CheckIgnoreRecord>> {
    if bytes.is_empty() {
        return Some(Vec::new());
    }
    let fields: Vec<&[u8]> = bytes.split(|&b| b == 0).collect();
    // 末尾应以 NUL 结尾，产生最后一个空切片。
    if fields.last() != Some(&&[][..]) {
        return None;
    }
    let items = &fields[..fields.len() - 1];
    if items.len() % 4 != 0 {
        return None;
    }
    let mut records = Vec::with_capacity(items.len() / 4);
    for chunk in items.chunks_exact(4) {
        let source = std::str::from_utf8(chunk[0]).ok()?.to_owned();
        let pattern = std::str::from_utf8(chunk[2]).ok()?.to_owned();
        let pathname = std::str::from_utf8(chunk[3]).ok()?.to_owned();
        records.push(CheckIgnoreRecord {
            source,
            pattern,
            pathname,
        });
    }
    Some(records)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_verbose_nul_records() {
        let raw = b".gitignore\01\0target/\0target/\0";
        let parsed = parse_check_ignore_verbose(raw).unwrap();
        assert_eq!(
            parsed,
            vec![CheckIgnoreRecord {
                source: ".gitignore".to_owned(),
                pattern: "target/".to_owned(),
                pathname: "target/".to_owned(),
            }]
        );
    }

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
