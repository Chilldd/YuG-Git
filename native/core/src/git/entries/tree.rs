use std::collections::{BTreeMap, HashSet};
use std::path::Path;

use crate::error::CoreError;

use super::super::executor::GitCli;
use super::super::{invalid_output, run_in_worktree, run_in_worktree_with_env};
use super::parse::{
    chunk_paths_by_bytes, decode_path, deduplicate_paths, is_descendant_of_requested,
    split_nul_records, validate_mode_or_oid, MAX_PATHSPEC_CHUNK_BYTES,
};
use super::{GitFileEntry, GitTreeDiffEntry};

pub(crate) fn read_tree_entries(
    git: &GitCli,
    root: &Path,
    commit_id: &str,
    paths: &[String],
    operation: &'static str,
) -> Result<BTreeMap<String, GitFileEntry>, CoreError> {
    if paths.is_empty() {
        return Ok(BTreeMap::new());
    }
    let target = root.display().to_string();
    let unique_paths = deduplicate_paths(paths);
    let mut entries = BTreeMap::new();
    for chunk in chunk_paths_by_bytes(&unique_paths, MAX_PATHSPEC_CHUNK_BYTES) {
        let mut args = vec![
            "--no-optional-locks",
            "--literal-pathspecs",
            "ls-tree",
            "-z",
            commit_id,
            "--",
        ];
        args.extend(chunk.iter().copied());
        let output = run_in_worktree(git, root, &args, operation)?;
        let requested: HashSet<&str> = chunk.iter().copied().collect();
        for record in split_nul_records(&output.stdout, operation, &target)? {
            let tab = record
                .iter()
                .position(|byte| *byte == b'\t')
                .ok_or_else(|| invalid_output(operation, &target, "树条目缺少路径分隔符"))?;
            let header = std::str::from_utf8(&record[..tab])
                .map_err(|_| invalid_output(operation, &target, "树条目头不是有效的 UTF-8"))?;
            let path = decode_path(&record[tab + 1..], operation, &target)?;
            let mut fields = header.split(' ');
            let (Some(mode), Some(kind), Some(object_id), None) =
                (fields.next(), fields.next(), fields.next(), fields.next())
            else {
                return Err(invalid_output(operation, &target, "树条目字段数量无效"));
            };
            validate_mode_or_oid(mode, object_id, operation, &target)?;
            if !requested.contains(path.as_str()) {
                if is_descendant_of_requested(&path, &requested) {
                    continue;
                }
                return Err(invalid_output(
                    operation,
                    &target,
                    format!("Git 返回了未请求的树路径：{path}"),
                ));
            }
            if kind == "tree" {
                continue;
            }
            if entries
                .insert(
                    path.clone(),
                    GitFileEntry {
                        mode: mode.to_owned(),
                        object_id: object_id.to_owned(),
                    },
                )
                .is_some()
            {
                return Err(invalid_output(
                    operation,
                    &target,
                    format!("Git 树输出包含重复路径：{path}"),
                ));
            }
        }
    }
    Ok(entries)
}

pub(crate) fn read_tree_diff(
    git: &GitCli,
    root: &Path,
    base_oid: Option<&str>,
    commit_id: &str,
    operation: &'static str,
) -> Result<BTreeMap<String, GitTreeDiffEntry>, CoreError> {
    let target = root.display().to_string();
    let mut args = vec![
        "--no-optional-locks",
        "--literal-pathspecs",
        "diff-tree",
        "-r",
        "--raw",
        "-z",
        "--no-renames",
        "--no-abbrev",
        "--no-commit-id",
    ];
    match base_oid {
        Some(base) => {
            args.push(base);
            args.push(commit_id);
        }
        None => {
            args.push("--root");
            args.push(commit_id);
        }
    }
    // `git diff-tree` comparing commit trees does not need the worktree index, but Git still
    // attempts to load `.git/index` if present; point `GIT_INDEX_FILE` to a nonexistent path so
    // tree verification stays independent of `.git/index` (e.g. if a post-commit hook corrupts it).
    let missing_index = std::env::temp_dir()
        .join(format!("yug-git-no-index-{}", std::process::id()))
        .join("index");
    let missing_index = missing_index.to_string_lossy();
    let output = run_in_worktree_with_env(
        git,
        root,
        &args,
        &[("GIT_INDEX_FILE", missing_index.as_ref())],
        operation,
    )?;
    parse_tree_diff_output(&output.stdout, operation, &target)
}

fn parse_tree_diff_output(
    stdout: &[u8],
    operation: &'static str,
    target: &str,
) -> Result<BTreeMap<String, GitTreeDiffEntry>, CoreError> {
    let records = split_nul_records(stdout, operation, target)?;
    let (pairs, remainder) = records.as_chunks::<2>();
    if !remainder.is_empty() {
        return Err(invalid_output(
            operation,
            target,
            "Git 树差异输出记录数量不是成对的",
        ));
    }
    let mut entries = BTreeMap::new();
    for pair in pairs {
        let header = std::str::from_utf8(pair[0])
            .map_err(|_| invalid_output(operation, target, "树差异条目头不是有效的 UTF-8"))?;
        let header = header
            .strip_prefix(':')
            .ok_or_else(|| invalid_output(operation, target, "树差异条目头缺少前导冒号"))?;
        let mut fields = header.split(' ');
        let (Some(src_mode), Some(dst_mode), Some(src_oid), Some(dst_oid), Some(status), None) = (
            fields.next(),
            fields.next(),
            fields.next(),
            fields.next(),
            fields.next(),
            fields.next(),
        ) else {
            return Err(invalid_output(operation, target, "树差异条目字段数量无效"));
        };
        if !matches!(status, "A" | "D" | "M" | "T") {
            return Err(invalid_output(
                operation,
                target,
                format!("树差异条目包含意外的状态：{status}"),
            ));
        }
        let before = parse_diff_tree_side(src_mode, src_oid, operation, target)?;
        let after = parse_diff_tree_side(dst_mode, dst_oid, operation, target)?;
        let path = decode_path(pair[1], operation, target)?;
        if entries
            .insert(path.clone(), GitTreeDiffEntry { before, after })
            .is_some()
        {
            return Err(invalid_output(
                operation,
                target,
                format!("Git 树差异输出包含重复路径：{path}"),
            ));
        }
    }
    Ok(entries)
}

fn parse_diff_tree_side(
    mode: &str,
    object_id: &str,
    operation: &'static str,
    target: &str,
) -> Result<Option<GitFileEntry>, CoreError> {
    validate_mode_or_oid(mode, object_id, operation, target)?;
    if mode == "000000" {
        return Ok(None);
    }
    Ok(Some(GitFileEntry {
        mode: mode.to_owned(),
        object_id: object_id.to_owned(),
    }))
}
