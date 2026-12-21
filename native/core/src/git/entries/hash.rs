use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::File;
use std::io::Read;
use std::path::Path;

use crate::error::CoreError;

use super::super::commit::read_core_autocrlf_enabled;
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
/// 对已存在于 `base_entries`（HEAD 树）中的跟踪文件，先执行零子进程 CR 字节预检，
/// 仅对包含 `\r` 且受 `core.autocrlf` 或 `text=auto` 影响的跟踪文件构造临时
/// `GIT_INDEX_FILE` 和 `GIT_OBJECT_DIRECTORY` 执行 `git update-index`，使 Git
/// 遵循与 `git commit --only` 一致的 CRLF 保留规则，且绝不修改真实 `.git/index`
/// 或 `.git/objects`；其余跟踪文件直接并入无落盘 `git hash-object --stdin-paths`。
pub(crate) fn hash_worktree_contents_with_base(
    git: &GitCli,
    root: &Path,
    git_common_dir: Option<&Path>,
    relative_paths: &[String],
    base_entries: &BTreeMap<String, GitFileEntry>,
    operation: &'static str,
) -> Result<BTreeMap<String, String>, CoreError> {
    hash_worktree_contents_with_base_and_autocrlf(
        git,
        root,
        git_common_dir,
        relative_paths,
        base_entries,
        None,
        operation,
    )
}

pub(crate) fn hash_worktree_contents_with_base_and_autocrlf(
    git: &GitCli,
    root: &Path,
    git_common_dir: Option<&Path>,
    relative_paths: &[String],
    base_entries: &BTreeMap<String, GitFileEntry>,
    core_autocrlf_enabled: Option<bool>,
    operation: &'static str,
) -> Result<BTreeMap<String, String>, CoreError> {
    if relative_paths.is_empty() {
        return Ok(BTreeMap::new());
    }
    let target = root.display().to_string();
    let mut cr_tracked_paths: Vec<(&str, &GitFileEntry)> = Vec::new();
    let mut batch_paths = Vec::new();
    let mut fallback_paths = Vec::new();
    for path in deduplicate_paths(relative_paths) {
        if let Some(base_entry) = base_entries.get(path) {
            if file_contains_cr(&root.join(path)) {
                cr_tracked_paths.push((path, base_entry));
                continue;
            }
        }
        if requires_single_path_hash(path) {
            fallback_paths.push(path);
        } else {
            batch_paths.push(path);
        }
    }

    let mut tracked_paths: Vec<(&str, &GitFileEntry)> = Vec::new();
    if !cr_tracked_paths.is_empty() {
        let autocrlf_enabled = match core_autocrlf_enabled {
            Some(enabled) => enabled,
            None => read_core_autocrlf_enabled(git, root, operation)?,
        };
        let needs_temp_index = classify_paths_needing_auto_crlf_temp_index(
            git,
            root,
            &cr_tracked_paths,
            autocrlf_enabled,
            operation,
            &target,
        )?;
        for ((path, base_entry), use_temp_index) in cr_tracked_paths
            .into_iter()
            .zip(needs_temp_index.into_iter())
        {
            if use_temp_index {
                tracked_paths.push((path, base_entry));
            } else if requires_single_path_hash(path) {
                fallback_paths.push(path);
            } else {
                batch_paths.push(path);
            }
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

/// 零子进程检查工作区文件是否包含 CR（`0x0D`）字节。
/// 任一 I/O 读取失败时保守返回 `true`，交由后续 Git 流程产生完整错误或按安全路径计算。
pub(super) fn file_contains_cr(path: &Path) -> bool {
    let Ok(mut file) = File::open(path) else {
        return true;
    };
    let mut buf = [0u8; 64 * 1024];
    loop {
        match file.read(&mut buf) {
            Ok(0) => return false,
            Ok(n) => {
                if buf[..n].contains(&b'\r') {
                    return true;
                }
            }
            Err(_) => return true,
        }
    }
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(super) struct CrlfAttrState<'a> {
    pub(super) text: Option<&'a str>,
    pub(super) eol: Option<&'a str>,
    pub(super) crlf: Option<&'a str>,
}

/// 判定给定属性与 `core.autocrlf` 组合是否进入 Git 的 `CRLF_AUTO*` 分支
/// （仅该分支会读取索引中的旧 blob 决定是否保留 CRLF，从而与 `git hash-object` 产生分歧）。
pub(super) fn uses_auto_crlf(state: CrlfAttrState<'_>, core_autocrlf_enabled: bool) -> bool {
    match state.text {
        Some("unset") => false,
        Some("set") => false,
        Some("auto") => true,
        Some("unspecified") => match state.crlf {
            Some("set") | Some("unset") | Some("input") => false,
            Some("unspecified") => match state.eol {
                Some("lf") | Some("crlf") => false,
                Some("unspecified") | Some("unset") => core_autocrlf_enabled,
                _ => true,
            },
            _ => true,
        },
        _ => true,
    }
}

pub(super) fn parse_check_attr_crlf_output<'a>(
    bytes: &'a [u8],
) -> Option<HashMap<&'a str, CrlfAttrState<'a>>> {
    if bytes.is_empty() {
        return Some(HashMap::new());
    }
    if !bytes.ends_with(b"\0") {
        return None;
    }
    let fields: Vec<&[u8]> = bytes[..bytes.len() - 1].split(|&b| b == 0).collect();
    if fields.len() % 3 != 0 {
        return None;
    }
    let mut map: HashMap<&'a str, CrlfAttrState<'a>> = HashMap::new();
    for triple in fields.chunks_exact(3) {
        let path = std::str::from_utf8(triple[0]).ok()?;
        let attr = std::str::from_utf8(triple[1]).ok()?;
        let value = std::str::from_utf8(triple[2]).ok()?;
        let entry = map.entry(path).or_default();
        match attr {
            "text" => entry.text = Some(value),
            "eol" => entry.eol = Some(value),
            "crlf" => entry.crlf = Some(value),
            _ => {}
        }
    }
    Some(map)
}

fn classify_paths_needing_auto_crlf_temp_index(
    git: &GitCli,
    root: &Path,
    cr_tracked_paths: &[(&str, &GitFileEntry)],
    core_autocrlf_enabled: bool,
    operation: &'static str,
    target: &str,
) -> Result<Vec<bool>, CoreError> {
    let mut stdin_paths =
        Vec::with_capacity(cr_tracked_paths.iter().map(|(path, _)| path.len() + 1).sum());
    for (path, _) in cr_tracked_paths {
        stdin_paths.extend_from_slice(path.as_bytes());
        stdin_paths.push(0);
    }
    let output = run_in_worktree_with_input(
        git,
        root,
        &[
            "--no-optional-locks",
            "check-attr",
            "-z",
            "--stdin",
            "text",
            "eol",
            "crlf",
        ],
        &stdin_paths,
        operation,
    )?;
    let Some(attrs) = parse_check_attr_crlf_output(&output.stdout) else {
        return Err(invalid_output(
            operation,
            target,
            "Git check-attr 输出格式无效",
        ));
    };
    Ok(cr_tracked_paths
        .iter()
        .map(|(path, _)| {
            attrs
                .get(path)
                .copied()
                .map_or(true, |state| uses_auto_crlf(state, core_autocrlf_enabled))
        })
        .collect())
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
