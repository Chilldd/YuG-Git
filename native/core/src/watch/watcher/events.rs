use super::*;
pub(super) enum PreparedEvent {
    Git(GitSignal),
    Worktree { rel: String, is_dir: bool },
}

pub(super) fn prepare(
    shared: &SharedState,
    paths: &WatchPaths,
    event: &Event,
) -> (Vec<PreparedEvent>, bool, bool) {
    let is_folder_event = matches!(
        event.kind,
        EventKind::Create(CreateKind::Folder) | EventKind::Remove(RemoveKind::Folder)
    );
    let is_rename_event = matches!(event.kind, EventKind::Modify(ModifyKind::Name(_)));
    // 路径分类、忽略缓存查询/失效、refs 通知与必要的目录 stat 探测均在加锁前完成；
    // 忽略目录内或外部路径直接丢弃，不再触发冗余 stat() 或争用 coalescer 互斥锁。
    let mut prepared = Vec::with_capacity(event.paths.len());
    let mut refs_changed = false;
    let mut clear_dir_hits = false;

    for path in &event.paths {
        match classify_path(path, paths) {
            PathZone::Outside => {}
            PathZone::GitDir(rel) | PathZone::GitCommonDir(rel) => {
                let signal = classify_git_rel(&rel);
                if signal == GitSignal::Ignore {
                    continue;
                }
                if signal == GitSignal::Refs {
                    refs_changed = true;
                }
                if matches!(signal, GitSignal::Index | GitSignal::IgnoreRules) {
                    shared.ignore_cache.invalidate();
                    clear_dir_hits = true;
                }
                prepared.push(PreparedEvent::Git(signal));
            }
            PathZone::Worktree(rel) => {
                if is_gitignore_file(&rel) {
                    shared.ignore_cache.invalidate();
                    clear_dir_hits = true;
                } else {
                    match shared.ignore_cache.lookup(&rel) {
                        CacheLookup::InsideIgnoredDir => continue,
                        CacheLookup::ExactIgnoredDir => {
                            // 缓存目录自身被删除或重命名时必须失效缓存并放行。
                            shared.ignore_cache.invalidate();
                            clear_dir_hits = true;
                        }
                        CacheLookup::Miss => {}
                    }
                }
                let is_dir =
                    is_folder_event || (is_rename_event && !rel.is_empty() && path.is_dir());
                prepared.push(PreparedEvent::Worktree { rel, is_dir });
            }
        }
    }

    (prepared, refs_changed, clear_dir_hits)
}
