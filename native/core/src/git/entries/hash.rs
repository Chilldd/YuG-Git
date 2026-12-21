use std::collections::{BTreeMap, HashSet};
use std::path::Path;

use crate::error::CoreError;

use super::super::executor::GitCli;
use super::super::status::validate_oid;
use super::super::worktree;
use super::super::{
    invalid_output, run_in_worktree, run_in_worktree_with_env, run_in_worktree_with_env_and_input,
    run_in_worktree_with_input,
};
use super::hash_env::{format_alternate_object_dir, TempGitIndexEnv};
use super::index::parse_stage_record;
use super::parse::{decode_line, deduplicate_paths, split_nul_records};
use super::GitFileEntry;

pub(crate) fn hash_worktree_contents(
    git: &GitCli,
    root: &Path,
    relative_paths: &[String],
    operation: &'static str,
) -> Result<BTreeMap<String, String>, CoreError> {
    hash_worktree_contents_with_base(git, root, None, relative_paths, &BTreeMap::new(), operation)
}

/// 计算工作区文件的预期 Git blob OID。
///
/// 对已存在于 `base_entries`（HEAD 树）中的跟踪文件，基于 HEAD 树条目构造临时
/// `GIT_INDEX_FILE` 和 `GIT_OBJECT_DIRECTORY` 来执行 `git update-index`，使 Git
/// 遵循与 `git commit --only` 一致的 CRLF 保留规则，且绝不修改真实 `.git/index`
/// 或 `.git/objects`。
pub(crate) fn hash_worktree_contents_with_base(
    git: &GitCli,
    root: &Path,
    git_common_dir: Option<&Path>,
    relative_paths: &[String],
    base_entries: &BTreeMap<String, GitFileEntry>,
    operation: &'static str,
) -> Result<BTreeMap<String, String>, CoreError> {
    if relative_paths.is_empty() {
        return Ok(BTreeMap::new());
    }
    let target = root.display().to_string();
    let mut tracked_paths: Vec<(&str, &GitFileEntry)> = Vec::new();
    let mut batch_paths = Vec::new();
    let mut fallback_paths = Vec::new();
    for path in deduplicate_paths(relative_paths) {
        if let Some(base_entry) = base_entries.get(path) {
            tracked_paths.push((path, base_entry));
        } else if requires_single_path_hash(path) {
            fallback_paths.push(path);
        } else {
            batch_paths.push(path);
        }
    }

    let mut hashes = BTreeMap::new();
    if !tracked_paths.is_empty() {
        let tracked_hashes = hash_tracked_worktree_contents(
            git,
            root,
            git_common_dir,
            &tracked_paths,
            operation,
            &target,
        )?;
        hashes.extend(tracked_hashes);
    }

    if !batch_paths.is_empty() {
        let mut input = Vec::with_capacity(batch_paths.iter().map(|path| path.len() + 1).sum());
        for path in &batch_paths {
            input.extend_from_slice(path.as_bytes());
            input.push(b'\n');
        }
        let output = run_in_worktree_with_input(
            git,
            root,
            &["--no-optional-locks", "hash-object", "--stdin-paths"],
            &input,
            operation,
        )?;
        let oids =
            parse_hash_object_batch_output(&output.stdout, batch_paths.len(), operation, &target)?;
        for (path, oid) in batch_paths.into_iter().zip(oids) {
            hashes.insert(path.to_owned(), oid);
        }
    }

    for path in fallback_paths {
        let oid = hash_worktree_content(git, root, path, operation)?;
        hashes.insert(path.to_owned(), oid);
    }

    Ok(hashes)
}

fn hash_tracked_worktree_contents(
    git: &GitCli,
    root: &Path,
    git_common_dir: Option<&Path>,
    tracked_paths: &[(&str, &GitFileEntry)],
    operation: &'static str,
    target: &str,
) -> Result<BTreeMap<String, String>, CoreError> {
    let resolved_common_dir;
    let common_dir = match git_common_dir {
        Some(dir) => dir,
        None => {
            resolved_common_dir =
                worktree::validate_and_resolve_paths(git, root, operation)?.git_common_dir;
            &resolved_common_dir
        }
    };
    let real_objects_dir = common_dir.join("objects");
    let temp_env = TempGitIndexEnv::create(operation, target)?;

    let index_file = temp_env.index_file.to_string_lossy();
    let objects_dir = temp_env.objects_dir.to_string_lossy();
    let alt_objects_dir = format_alternate_object_dir(&real_objects_dir);
    let extra_env = [
        ("GIT_INDEX_FILE", index_file.as_ref()),
        ("GIT_OBJECT_DIRECTORY", objects_dir.as_ref()),
        ("GIT_ALTERNATE_OBJECT_DIRECTORIES", alt_objects_dir.as_str()),
    ];

    // 1. 用 HEAD 树条目初始化临时索引，使 Git 的 CRLF 判定与 `git commit --only` 一致。
    let mut index_info = Vec::new();
    for (path, entry) in tracked_paths {
        index_info.extend_from_slice(entry.mode.as_bytes());
        index_info.push(b' ');
        index_info.extend_from_slice(entry.object_id.as_bytes());
        index_info.push(b'\t');
        index_info.extend_from_slice(path.as_bytes());
        index_info.push(0);
    }
    run_in_worktree_with_env_and_input(
        git,
        root,
        &["--no-optional-locks", "update-index", "-z", "--index-info"],
        &index_info,
        &extra_env,
        operation,
    )?;

    // 2. 在临时索引和临时对象库中对工作区文件重新计算摘要，不触碰真实 .git/index 或 .git/objects。
    let mut stdin_paths = Vec::new();
    for (path, _) in tracked_paths {
        stdin_paths.extend_from_slice(path.as_bytes());
        stdin_paths.push(0);
    }
    run_in_worktree_with_env_and_input(
        git,
        root,
        &["--no-optional-locks", "update-index", "-z", "--stdin"],
        &stdin_paths,
        &extra_env,
        operation,
    )?;

    // 3. 从临时索引读取更新后的 blob OID。
    let output = run_in_worktree_with_env(
        git,
        root,
        &["--no-optional-locks", "ls-files", "--stage", "-z"],
        &extra_env,
        operation,
    )?;
    let requested: HashSet<&str> = tracked_paths.iter().map(|(path, _)| *path).collect();
    let mut hashes = BTreeMap::new();
    for record in split_nul_records(&output.stdout, operation, target)? {
        let (entry, path) = parse_stage_record(record, operation, target)?;
        if !requested.contains(path.as_str()) {
            return Err(invalid_output(
                operation,
                target,
                format!("临时索引返回了未请求的路径：{path}"),
            ));
        }
        if hashes.insert(path.clone(), entry.object_id).is_some() {
            return Err(invalid_output(
                operation,
                target,
                format!("临时索引输出包含重复路径：{path}"),
            ));
        }
    }
    if hashes.len() != requested.len() {
        return Err(invalid_output(
            operation,
            target,
            format!(
                "临时索引摘要数量不匹配：预期 {}，实际 {}",
                requested.len(),
                hashes.len()
            ),
        ));
    }
    Ok(hashes)
}

pub(crate) fn hash_worktree_content(
    git: &GitCli,
    root: &Path,
    relative_path: &str,
    operation: &'static str,
) -> Result<String, CoreError> {
    let target = root.display().to_string();
    let path_option = format!("--path={relative_path}");
    let output = run_in_worktree(
        git,
        root,
        &[
            "--no-optional-locks",
            "hash-object",
            path_option.as_str(),
            "--",
            relative_path,
        ],
        operation,
    )?;
    let text = decode_line(&output.stdout, operation, &target)?;
    validate_oid(&text, "工作区内容摘要")
        .map_err(|error| invalid_output(operation, &target, error.message))?;
    Ok(text)
}

pub(super) fn requires_single_path_hash(path: &str) -> bool {
    path.contains('\n') || path.contains('\r') || path.starts_with('"')
}

fn parse_hash_object_batch_output(
    bytes: &[u8],
    expected_count: usize,
    operation: &'static str,
    target: &str,
) -> Result<Vec<String>, CoreError> {
    let text = std::str::from_utf8(bytes)
        .map_err(|_| invalid_output(operation, target, "Git 输出不是有效的 UTF-8"))?;
    let mut oids = Vec::with_capacity(expected_count);
    for line in text.lines() {
        let oid = line.strip_suffix('\r').unwrap_or(line);
        validate_oid(oid, "工作区内容摘要")
            .map_err(|error| invalid_output(operation, target, error.message))?;
        oids.push(oid.to_owned());
    }
    if oids.len() != expected_count {
        return Err(invalid_output(
            operation,
            target,
            format!(
                "Git 批量摘要输出数量不匹配：预期 {expected_count}，实际 {}",
                oids.len()
            ),
        ));
    }
    Ok(oids)
}
