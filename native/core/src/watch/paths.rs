use std::path::Path;

use crate::paths::relative_git_path;

use super::model::WatchPaths;

/// 归一化后的事件路径归属区域。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum PathZone {
    /// 属于工作树内部（不含 `.git` 目录本身），内容为 Git 风格相对路径（根路径为 `""`）。
    Worktree(String),
    /// 属于当前工作树的 `git_dir`，内容为相对 `git_dir` 的 `/` 路径。
    GitDir(String),
    /// 属于外部 `git_common_dir`（linked worktree 场景），内容为相对 `git_common_dir` 的 `/` 路径。
    GitCommonDir(String),
    /// 明确不在监听的仓库目录内。
    Outside,
}

/// `.git` 元数据路径的高信号分类。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum GitSignal {
    /// 高频无意义或中途态噪音（`*.lock`、`objects/`、`logs/` 等）。
    Ignore,
    /// `index` 变化：影响暂存状态，且可能包含外部 `git add -f`，须失效忽略目录缓存。
    Index,
    /// `HEAD`、`refs/`、`packed-refs`、`FETCH_HEAD` 等引用变化。
    Refs,
    /// `info/exclude` 或 `config` 变化：影响忽略规则或分支配置，须失效忽略目录缓存。
    IgnoreRules,
    /// 进行中操作标记（`MERGE_HEAD`、`rebase-merge/` 等）或其他有效状态变化。
    State,
}

/// 将原始 OS 事件路径归一化并判定其归属区域。
///
/// 必须先检查 `git_dir` 与 `git_common_dir`，再检查 `worktree_root`，
/// 避免普通仓库的 `<root>/.git/...` 被误判为工作区文件。
pub(crate) fn classify_path(raw: &Path, paths: &WatchPaths) -> PathZone {
    if let Some(rel) = relative_git_path(&paths.git_dir, raw) {
        return PathZone::GitDir(rel);
    }
    if let Some(rel) = relative_git_path(&paths.git_common_dir, raw) {
        return PathZone::GitCommonDir(rel);
    }
    if let Some(rel) = relative_git_path(&paths.root, raw) {
        return PathZone::Worktree(rel);
    }
    PathZone::Outside
}

/// 对 `git_dir` 或 `git_common_dir` 内的相对路径进行白名单分级。
pub(crate) fn classify_git_rel(rel: &str) -> GitSignal {
    if rel.is_empty() {
        return GitSignal::State;
    }
    let lowered = rel.to_ascii_lowercase();
    if lowered.ends_with(".lock") {
        return GitSignal::Ignore;
    }

    let first = lowered.split('/').next().unwrap_or("");
    match first {
        "objects" | "logs" | "hooks" | "rr-cache" | "fsmonitor--daemon" | "modules" => {
            return GitSignal::Ignore;
        }
        "refs" | "reftable" => return GitSignal::Refs,
        "rebase-merge" | "rebase-apply" | "sequencer" => return GitSignal::State,
        _ => {}
    }

    match lowered.as_str() {
        "index" => GitSignal::Index,
        "head" | "packed-refs" | "orig_head" | "fetch_head" | "shallow" => GitSignal::Refs,
        "config" | "info/exclude" => GitSignal::IgnoreRules,
        "merge_head" | "rebase_head" | "cherry_pick_head" | "revert_head" => GitSignal::State,
        _ => GitSignal::Ignore,
    }
}

/// 判断工作区相对路径是否是 `.gitignore` 文件本身（根目录或任意嵌套目录）。
pub(crate) fn is_gitignore_file(rel: &str) -> bool {
    rel.rsplit('/').next().is_some_and(|name| {
        #[cfg(windows)]
        {
            name.eq_ignore_ascii_case(".gitignore")
        }
        #[cfg(not(windows))]
        {
            name == ".gitignore"
        }
    })
}

/// 从工作区文件路径提取最多前 3 层祖先目录，按浅到深排列，用于高频构建目录探测。
///
/// 例如 `packages/web/node_modules/a/b.js` 返回
/// `["packages", "packages/web", "packages/web/node_modules"]`。
pub(crate) fn ancestor_dir_candidates(rel: &str) -> Vec<String> {
    let parts: Vec<&str> = rel.split('/').filter(|part| !part.is_empty()).collect();
    if parts.len() < 2 {
        return Vec::new();
    }
    // 去掉最后一段文件名，仅取目录祖先（最多 3 层，兼顾单仓顶层与 Monorepo 子包构建目录）。
    let dir_depth = (parts.len() - 1).min(3);
    let mut out = Vec::with_capacity(dir_depth);
    let mut current = String::new();
    for segment in parts.iter().take(dir_depth) {
        if !current.is_empty() {
            current.push('/');
        }
        current.push_str(segment);
        out.push(current.clone());
    }
    out
}

/// 跨平台比较工作区相对路径前缀：`rel` 是 `dir` 的严格后代、恰好等于 `dir`、或不匹配。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DirMatch {
    None,
    Exact,
    Descendant,
}

pub(crate) fn match_dir_prefix(dir: &str, rel: &str) -> DirMatch {
    if dir.is_empty() || rel.is_empty() {
        return DirMatch::None;
    }
    if rel_eq(dir, rel) {
        return DirMatch::Exact;
    }
    if rel.len() > dir.len() && rel_prefix_eq(rel, dir) && rel.as_bytes()[dir.len()] == b'/' {
        return DirMatch::Descendant;
    }
    DirMatch::None
}

fn rel_eq(left: &str, right: &str) -> bool {
    #[cfg(windows)]
    {
        left.eq_ignore_ascii_case(right) || left.to_lowercase() == right.to_lowercase()
    }
    #[cfg(not(windows))]
    {
        left == right
    }
}

fn rel_prefix_eq(full: &str, prefix: &str) -> bool {
    #[cfg(windows)]
    {
        full.get(..prefix.len())
            .is_some_and(|head| rel_eq(head, prefix))
    }
    #[cfg(not(windows))]
    {
        full.starts_with(prefix)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn classifies_git_dir_before_worktree_for_standard_repo() {
        let paths = WatchPaths {
            root: PathBuf::from("/repo"),
            git_dir: PathBuf::from("/repo/.git"),
            git_common_dir: PathBuf::from("/repo/.git"),
        };
        assert_eq!(
            classify_path(Path::new("/repo/.git/HEAD"), &paths),
            PathZone::GitDir("HEAD".to_owned())
        );
        assert_eq!(
            classify_path(Path::new("/repo/src/main.rs"), &paths),
            PathZone::Worktree("src/main.rs".to_owned())
        );
        assert_eq!(
            classify_path(Path::new("/repo-other/src/main.rs"), &paths),
            PathZone::Outside
        );
    }

    #[test]
    fn classifies_linked_worktree_common_dir() {
        let paths = WatchPaths {
            root: PathBuf::from("/wt-feature"),
            git_dir: PathBuf::from("/main/.git/worktrees/feature"),
            git_common_dir: PathBuf::from("/main/.git"),
        };
        assert_eq!(
            classify_path(Path::new("/main/.git/worktrees/feature/index"), &paths),
            PathZone::GitDir("index".to_owned())
        );
        assert_eq!(
            classify_path(Path::new("/main/.git/refs/heads/main"), &paths),
            PathZone::GitCommonDir("refs/heads/main".to_owned())
        );
    }

    #[test]
    fn filters_git_noise_and_keeps_high_signal_paths() {
        assert_eq!(classify_git_rel("index.lock"), GitSignal::Ignore);
        assert_eq!(classify_git_rel("refs/heads/main.lock"), GitSignal::Ignore);
        assert_eq!(
            classify_git_rel("objects/pack/pack-123.idx"),
            GitSignal::Ignore
        );
        assert_eq!(classify_git_rel("logs/HEAD"), GitSignal::Ignore);
        assert_eq!(classify_git_rel("index"), GitSignal::Index);
        assert_eq!(classify_git_rel("HEAD"), GitSignal::Refs);
        assert_eq!(classify_git_rel("packed-refs"), GitSignal::Refs);
        assert_eq!(
            classify_git_rel("refs/remotes/origin/main"),
            GitSignal::Refs
        );
        assert_eq!(classify_git_rel("reftable/tables.list"), GitSignal::Refs);
        assert_eq!(
            classify_git_rel("reftable/0x000000000001-0x000000000002-12345678.ref"),
            GitSignal::Refs
        );
        assert_eq!(
            classify_git_rel("reftable/tables.list.lock"),
            GitSignal::Ignore
        );
        assert_eq!(classify_git_rel("info/exclude"), GitSignal::IgnoreRules);
        assert_eq!(classify_git_rel("config"), GitSignal::IgnoreRules);
        assert_eq!(classify_git_rel("MERGE_HEAD"), GitSignal::State);
        assert_eq!(classify_git_rel("rebase-merge/msgnum"), GitSignal::State);
    }

    #[test]
    fn extracts_up_to_three_ancestor_dirs() {
        assert_eq!(ancestor_dir_candidates("README.md"), Vec::<String>::new());
        assert_eq!(
            ancestor_dir_candidates("target/debug/a.o"),
            vec!["target", "target/debug"]
        );
        assert_eq!(
            ancestor_dir_candidates("packages/web/node_modules/pkg/index.js"),
            vec!["packages", "packages/web", "packages/web/node_modules"]
        );
    }

    #[test]
    fn matches_dir_prefix_without_sibling_false_positive() {
        assert_eq!(match_dir_prefix("target", "target"), DirMatch::Exact);
        assert_eq!(
            match_dir_prefix("target", "target/debug/a"),
            DirMatch::Descendant
        );
        assert_eq!(match_dir_prefix("target", "target-extra/a"), DirMatch::None);
    }
}
