use super::*;
pub(super) fn discover_local_git_dirs(
    cwd: &Path,
    probes: &mut ConfigProbes,
) -> Option<(Option<PathBuf>, PathBuf, PathBuf)> {
    let mut current = Some(cwd);
    let mut depth = 0usize;
    let mut resolved: Option<(Option<PathBuf>, PathBuf)> = None;

    while let Some(dir) = current {
        if depth >= MAX_ANCESTOR_SEARCH_DEPTH {
            break;
        }
        depth += 1;

        let dot_git = dir.join(".git");
        if let Some(meta) = probe_path(&dot_git, probes) {
            if meta.is_dir() {
                resolved = Some((Some(dir.to_path_buf()), dot_git));
                break;
            }
            if meta.is_file() {
                if let Some(target) = parse_gitdir_file(&dot_git, dir, probes) {
                    resolved = Some((Some(dir.to_path_buf()), target));
                    break;
                }
            }
        }
        if depth == 1 {
            let head_is_file =
                probe_path(&dir.join("HEAD"), probes).is_some_and(|meta| meta.is_file());
            let config_is_file =
                probe_path(&dir.join("config"), probes).is_some_and(|meta| meta.is_file());
            if head_is_file && config_is_file {
                resolved = Some((None, dir.to_path_buf()));
                break;
            }
        }
        current = dir.parent();
    }

    let (worktree_root, git_dir) = resolved?;
    let common_dir = resolve_common_dir(&git_dir, probes);
    Some((worktree_root, git_dir, common_dir))
}

fn parse_gitdir_file(
    dot_git_file: &Path,
    base_dir: &Path,
    probes: &mut ConfigProbes,
) -> Option<PathBuf> {
    let ReadBoundedOutcome::Ok(raw) =
        read_probed_file_bounded(dot_git_file, MAX_GITDIR_POINTER_BYTES, probes)
    else {
        return None;
    };
    let text = String::from_utf8_lossy(&raw);
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("gitdir:") {
            let target = rest.trim();
            if target.is_empty() {
                return None;
            }
            let target_path = Path::new(target);
            return Some(if target_path.is_absolute() {
                target_path.to_path_buf()
            } else {
                base_dir.join(target_path)
            });
        }
    }
    None
}

fn resolve_common_dir(git_dir: &Path, probes: &mut ConfigProbes) -> PathBuf {
    let commondir_file = git_dir.join("commondir");
    if probe_path(&commondir_file, probes).is_none() {
        return git_dir.to_path_buf();
    }
    let ReadBoundedOutcome::Ok(raw) =
        read_probed_file_bounded(&commondir_file, MAX_GITDIR_POINTER_BYTES, probes)
    else {
        return git_dir.to_path_buf();
    };
    let text = String::from_utf8_lossy(&raw);
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return git_dir.to_path_buf();
    }
    let path = Path::new(trimmed);
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        git_dir.join(path)
    }
}
