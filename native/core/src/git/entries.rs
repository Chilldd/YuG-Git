use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::error::{CoreError, ErrorKind};

use super::executor::GitCli;
use super::status::validate_oid;
use super::worktree;
use super::{
    execute, invalid_output, run_in_worktree, run_in_worktree_with_env,
    run_in_worktree_with_env_and_input, run_in_worktree_with_input,
};

const INTENT_TO_ADD_FLAG: u64 = 0x2000_0000;
const MAX_PATHSPEC_CHUNK_BYTES: usize = 16 * 1024;
static TEMP_INDEX_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct GitFileEntry {
    pub mode: String,
    pub object_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct GitIndexEntry {
    pub entry: GitFileEntry,
    pub intent_to_add: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct GitTreeDiffEntry {
    pub before: Option<GitFileEntry>,
    pub after: Option<GitFileEntry>,
}

pub(crate) fn read_index_entries(
    git: &GitCli,
    root: &Path,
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
            "ls-files",
            "--stage",
            "-z",
            "--",
        ];
        args.extend(chunk.iter().copied());
        let output = run_in_worktree(git, root, &args, operation)?;
        let requested: BTreeSet<&str> = chunk.iter().copied().collect();
        for record in split_nul_records(&output.stdout, operation, &target)? {
            let (entry, path) = parse_stage_record(record, operation, &target)?;
            if !requested.contains(path.as_str()) {
                return Err(invalid_output(
                    operation,
                    &target,
                    format!("Git 返回了未请求的索引路径：{path}"),
                ));
            }
            if entries.insert(path.clone(), entry).is_some() {
                return Err(invalid_output(
                    operation,
                    &target,
                    format!("Git 索引输出包含重复路径：{path}"),
                ));
            }
        }
    }
    Ok(entries)
}

pub(crate) fn read_index_entries_with_flags(
    git: &GitCli,
    root: &Path,
    paths: &[String],
    operation: &'static str,
) -> Result<BTreeMap<String, GitIndexEntry>, CoreError> {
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
            "ls-files",
            "--stage",
            "--debug",
            "-z",
            "--",
        ];
        args.extend(chunk.iter().copied());
        let output = run_in_worktree(git, root, &args, operation)?;
        let chunk_entries =
            parse_index_entries_with_flags(&output.stdout, &chunk, operation, &target)?;
        for (path, entry) in chunk_entries {
            if entries.insert(path.clone(), entry).is_some() {
                return Err(invalid_output(
                    operation,
                    &target,
                    format!("Git 索引输出包含重复路径：{path}"),
                ));
            }
        }
    }
    Ok(entries)
}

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
            "-r",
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
            let (Some(mode), Some(_kind), Some(object_id), None) =
                (fields.next(), fields.next(), fields.next(), fields.next())
            else {
                return Err(invalid_output(operation, &target, "树条目字段数量无效"));
            };
            validate_mode_or_oid(mode, object_id, operation, &target)?;
            if !requested.contains(path.as_str()) {
                return Err(invalid_output(
                    operation,
                    &target,
                    format!("Git 返回了未请求的树路径：{path}"),
                ));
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
        let oids = parse_hash_object_batch_output(
            &output.stdout,
            batch_paths.len(),
            operation,
            &target,
        )?;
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

fn format_alternate_object_dir(path: &Path) -> String {
    let raw = path.to_string_lossy();
    #[cfg(windows)]
    let needs_quote = raw.contains(';') || raw.contains('"') || raw.contains('\n');
    #[cfg(not(windows))]
    let needs_quote = raw.contains(':') || raw.contains('"') || raw.contains('\n');

    if !needs_quote {
        return raw.into_owned();
    }
    let mut escaped = String::with_capacity(raw.len() + 2);
    escaped.push('"');
    for ch in raw.chars() {
        match ch {
            '\\' => escaped.push_str("\\\\"),
            '"' => escaped.push_str("\\\""),
            '\n' => escaped.push_str("\\n"),
            other => escaped.push(other),
        }
    }
    escaped.push('"');
    escaped
}

/// RAII 临时索引与临时对象目录，Drop 时自动清理整个目录。
struct TempGitIndexEnv {
    dir: PathBuf,
    index_file: PathBuf,
    objects_dir: PathBuf,
}

impl TempGitIndexEnv {
    fn create(operation: &'static str, target: &str) -> Result<Self, CoreError> {
        let base_dir = std::env::temp_dir();
        let pid = std::process::id();
        for _ in 0..64 {
            let seq = TEMP_INDEX_COUNTER.fetch_add(1, Ordering::Relaxed);
            let dir = base_dir.join(format!("yug-git-hash-env-{pid}-{seq}"));
            match fs::create_dir(&dir) {
                Ok(()) => {
                    let objects_dir = dir.join("objects");
                    let index_file = dir.join("index");
                    let guard = Self {
                        dir,
                        index_file,
                        objects_dir,
                    };
                    fs::create_dir(&guard.objects_dir).map_err(|error| {
                        CoreError::new(
                            ErrorKind::GitCommandFailed,
                            operation,
                            target,
                            format!("创建临时 Git 对象目录失败：{error}"),
                            "检查系统临时目录可用空间和权限后重试",
                        )
                    })?;
                    return Ok(guard);
                }
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => {
                    return Err(CoreError::new(
                        ErrorKind::GitCommandFailed,
                        operation,
                        target,
                        format!("创建临时 Git 索引目录失败：{error}"),
                        "检查系统临时目录可用空间和权限后重试",
                    ));
                }
            }
        }
        Err(CoreError::new(
            ErrorKind::GitCommandFailed,
            operation,
            target,
            "无法在临时目录分配唯一的 Git 临时索引目录",
            "清理系统临时目录后重试",
        ))
    }
}

impl Drop for TempGitIndexEnv {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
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

/// 优先直接读取 `git_dir/HEAD` 解析当前符号分支，避免额外启动 `git symbolic-ref`；
/// 遇到 reftable 占位符（`.invalid`）或异常格式时自动回退到 `read_symbolic_branch`。
pub(crate) fn read_symbolic_branch_in_git_dir(
    git: &GitCli,
    root: &Path,
    git_dir: &Path,
    operation: &'static str,
) -> Result<Option<String>, CoreError> {
    if let Ok(content) = fs::read_to_string(git_dir.join("HEAD")) {
        let trimmed = content.trim_end_matches(['\r', '\n']);
        if let Some(target_ref) = trimmed.strip_prefix("ref:") {
            let target_ref = target_ref.trim();
            if let Some(branch) = target_ref.strip_prefix("refs/heads/") {
                if !branch.is_empty() && branch != ".invalid" {
                    return Ok(Some(branch.to_owned()));
                }
            }
        } else if validate_oid(trimmed, "HEAD").is_ok() {
            return Ok(None);
        }
    }
    read_symbolic_branch(git, root, operation)
}

pub(crate) fn read_symbolic_branch(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<Option<String>, CoreError> {
    let target = root.display().to_string();
    let output = execute(
        git,
        root,
        &["--no-optional-locks", "symbolic-ref", "--quiet", "HEAD"],
        operation,
        &target,
    )?;
    if output.success {
        let reference = decode_line(&output.stdout, operation, &target)?;
        return reference
            .strip_prefix("refs/heads/")
            .filter(|name| !name.is_empty())
            .map(|name| Some(name.to_owned()))
            .ok_or_else(|| invalid_output(operation, &target, "HEAD 指向了无效的分支引用"));
    }
    if output.exit_code == Some(1) {
        return Ok(None);
    }
    Err(CoreError::new(
        ErrorKind::GitCommandFailed,
        operation,
        target,
        format!("读取当前分支失败（{}）", output.exit_description()),
        "确认仓库状态后重试",
    )
    .with_stderr(&output.stderr))
}

/// 单次读取当前 HEAD 的提交 ID 及全部父提交 ID（不读取 `.git/index`）。
pub(crate) fn read_head_commit_and_parents(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<(String, Vec<String>), CoreError> {
    let target = root.display().to_string();
    let output = execute(
        git,
        root,
        &[
            "--no-optional-locks",
            "rev-list",
            "--parents",
            "-n",
            "1",
            "HEAD",
        ],
        operation,
        &target,
    )?;
    if !output.success {
        return Err(CoreError::new(
            ErrorKind::GitCommandFailed,
            operation,
            target,
            format!("读取新 HEAD 及父提交失败（{}）", output.exit_description()),
            "确认仓库对象完整后重新读取历史和暂存区",
        )
        .with_stderr(&output.stderr));
    }
    parse_rev_list_parents_line(&output.stdout, operation, &target)
}

fn parse_rev_list_parents_line(
    stdout: &[u8],
    operation: &'static str,
    target: &str,
) -> Result<(String, Vec<String>), CoreError> {
    let line = decode_line(stdout, operation, target)?;
    let mut parts = line.split_whitespace();
    let Some(commit_id) = parts.next() else {
        return Err(invalid_output(operation, target, "Git 返回了空的 HEAD 提交记录"));
    };
    validate_oid(commit_id, "HEAD 提交 ID")
        .map_err(|error| invalid_output(operation, target, error.message))?;
    let mut parents = Vec::new();
    for parent in parts {
        validate_oid(parent, "父提交 ID")
            .map_err(|error| invalid_output(operation, target, error.message))?;
        parents.push(parent.to_owned());
    }
    Ok((commit_id.to_owned(), parents))
}

pub(crate) fn read_commit_parents(
    git: &GitCli,
    root: &Path,
    commit_id: &str,
    operation: &'static str,
) -> Result<Vec<String>, CoreError> {
    let target = root.display().to_string();
    let output = execute(
        git,
        root,
        &["--no-optional-locks", "cat-file", "commit", commit_id],
        operation,
        &target,
    )?;
    if !output.success {
        return Err(CoreError::new(
            ErrorKind::GitCommandFailed,
            operation,
            target,
            format!("读取新提交元数据失败（{}）", output.exit_description()),
            "确认仓库对象完整后重新读取历史和暂存区",
        )
        .with_stderr(&output.stderr));
    }
    let text = std::str::from_utf8(&output.stdout)
        .map_err(|_| invalid_output(operation, &target, "提交对象不是有效的 UTF-8"))?;
    let mut parents = Vec::new();
    for line in text.lines() {
        if line.is_empty() {
            break;
        }
        if let Some(parent) = line.strip_prefix("parent ") {
            validate_oid(parent, "父提交 ID")
                .map_err(|error| invalid_output(operation, &target, error.message))?;
            parents.push(parent.to_owned());
        }
    }
    Ok(parents)
}

fn split_nul_records<'a>(
    bytes: &'a [u8],
    operation: &'static str,
    target: &str,
) -> Result<Vec<&'a [u8]>, CoreError> {
    if bytes.is_empty() {
        return Ok(Vec::new());
    }
    if !bytes.ends_with(b"\0") {
        return Err(invalid_output(
            operation,
            target,
            "Git 输出缺少结尾的 NUL，可能被截断",
        ));
    }
    let records: Vec<&[u8]> = bytes[..bytes.len() - 1].split(|byte| *byte == 0).collect();
    if records.iter().any(|record| record.is_empty()) {
        return Err(invalid_output(
            operation,
            target,
            "Git 输出包含空的 NUL 分隔记录",
        ));
    }
    Ok(records)
}

fn parse_stage_record(
    record: &[u8],
    operation: &'static str,
    target: &str,
) -> Result<(GitFileEntry, String), CoreError> {
    let tab = record
        .iter()
        .position(|byte| *byte == b'\t')
        .ok_or_else(|| invalid_output(operation, target, "索引条目缺少路径分隔符"))?;
    let header = std::str::from_utf8(&record[..tab])
        .map_err(|_| invalid_output(operation, target, "索引条目头不是有效的 UTF-8"))?;
    let path = decode_path(&record[tab + 1..], operation, target)?;
    let mut fields = header.split(' ');
    let (Some(mode), Some(object_id), Some(stage), None) =
        (fields.next(), fields.next(), fields.next(), fields.next())
    else {
        return Err(invalid_output(operation, target, "索引条目字段数量无效"));
    };
    validate_mode_or_oid(mode, object_id, operation, target)?;
    if stage != "0" {
        return Err(invalid_output(
            operation,
            target,
            format!("索引路径 {path} 仍处于未合并阶段 {stage}"),
        ));
    }
    Ok((
        GitFileEntry {
            mode: mode.to_owned(),
            object_id: object_id.to_owned(),
        },
        path,
    ))
}

fn validate_mode_or_oid(
    mode: &str,
    object_id: &str,
    operation: &'static str,
    target: &str,
) -> Result<(), CoreError> {
    if mode.len() != 6 || !mode.bytes().all(|byte| (b'0'..=b'7').contains(&byte)) {
        return Err(invalid_output(operation, target, "文件模式格式无效"));
    }
    validate_oid(object_id, "对象 ID")
        .map_err(|error| invalid_output(operation, target, error.message))
}

fn decode_path(bytes: &[u8], operation: &'static str, target: &str) -> Result<String, CoreError> {
    if bytes.is_empty() {
        return Err(invalid_output(operation, target, "Git 返回了空路径"));
    }
    std::str::from_utf8(bytes)
        .map(str::to_owned)
        .map_err(|_| invalid_output(operation, target, "Git 返回的路径不是有效的 UTF-8"))
}

fn decode_line(bytes: &[u8], operation: &'static str, target: &str) -> Result<String, CoreError> {
    let text = std::str::from_utf8(bytes)
        .map_err(|_| invalid_output(operation, target, "Git 输出不是有效的 UTF-8"))?;
    let text = text.strip_suffix('\n').unwrap_or(text);
    let text = text.strip_suffix('\r').unwrap_or(text);
    if text.is_empty() {
        return Err(invalid_output(operation, target, "Git 返回了空输出"));
    }
    Ok(text.to_owned())
}

fn deduplicate_paths(paths: &[String]) -> Vec<&str> {
    let mut seen = BTreeSet::new();
    let mut unique = Vec::with_capacity(paths.len());
    for path in paths {
        if seen.insert(path.as_str()) {
            unique.push(path.as_str());
        }
    }
    unique
}

fn requires_single_path_hash(path: &str) -> bool {
    path.contains('\n') || path.contains('\r') || path.starts_with('"')
}

fn chunk_paths_by_bytes<'a>(paths: &[&'a str], max_chunk_bytes: usize) -> Vec<Vec<&'a str>> {
    let mut chunks = Vec::new();
    let mut current = Vec::new();
    let mut current_bytes = 0usize;
    for &path in paths {
        let cost = path.len().saturating_add(1);
        if !current.is_empty() && current_bytes.saturating_add(cost) >= max_chunk_bytes {
            chunks.push(current);
            current = Vec::new();
            current_bytes = 0;
        }
        current.push(path);
        current_bytes = current_bytes.saturating_add(cost);
    }
    if !current.is_empty() {
        chunks.push(current);
    }
    chunks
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

fn parse_index_entries_with_flags(
    bytes: &[u8],
    requested: &[&str],
    operation: &'static str,
    target: &str,
) -> Result<BTreeMap<String, GitIndexEntry>, CoreError> {
    if bytes.is_empty() {
        return Ok(BTreeMap::new());
    }
    let requested_set: BTreeSet<&str> = requested.iter().copied().collect();
    let mut entries = BTreeMap::new();
    let mut cursor = 0usize;
    while cursor < bytes.len() {
        let nul_rel = bytes[cursor..]
            .iter()
            .position(|byte| *byte == 0)
            .ok_or_else(|| invalid_output(operation, target, "索引条目缺少 NUL 分隔"))?;
        let (entry, path) =
            parse_stage_record(&bytes[cursor..cursor + nul_rel], operation, target)?;
        cursor += nul_rel + 1;

        let mut flags_hex: Option<&str> = None;
        while cursor < bytes.len() && bytes[cursor..].starts_with(b"  ") {
            let line_slice = match bytes[cursor..].iter().position(|byte| *byte == b'\n') {
                Some(nl) => {
                    let end = cursor + nl;
                    let slice = &bytes[cursor..end];
                    cursor = end + 1;
                    slice
                }
                None => {
                    let slice = &bytes[cursor..];
                    cursor = bytes.len();
                    slice
                }
            };
            let line = std::str::from_utf8(line_slice)
                .map_err(|_| invalid_output(operation, target, "索引调试输出不是有效的 UTF-8"))?;
            let line = line.strip_suffix('\r').unwrap_or(line);
            if let Some(value) = line
                .split("flags:")
                .nth(1)
                .and_then(|rest| rest.split_whitespace().next())
            {
                flags_hex = Some(value);
            }
        }
        let flags_str = flags_hex
            .ok_or_else(|| invalid_output(operation, target, "索引调试输出缺少 flags 字段"))?;
        let flags = u64::from_str_radix(flags_str, 16)
            .map_err(|_| invalid_output(operation, target, "索引 flags 字段格式无效"))?;

        if !requested_set.contains(path.as_str()) {
            return Err(invalid_output(
                operation,
                target,
                format!("Git 返回了未请求的索引路径：{path}"),
            ));
        }
        if entries
            .insert(
                path.clone(),
                GitIndexEntry {
                    entry,
                    intent_to_add: flags & INTENT_TO_ADD_FLAG != 0,
                },
            )
            .is_some()
        {
            return Err(invalid_output(
                operation,
                target,
                format!("Git 索引输出包含重复路径：{path}"),
            ));
        }
    }
    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::*;

    const OID_A: &str = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";
    const OID_B: &str = "ef0493b275aa2080237f676d2ef6559246f56636";

    #[test]
    fn parses_multi_entry_stage_debug_z_output() {
        let raw = format!(
            "100644 {OID_B} 0\ta.txt\0  ctime: 1:2\n  mtime: 1:2\n  size: 7\tflags: 0\n\
             100644 {OID_A} 0\tsub dir/中文 [1].txt\0  ctime: 0:0\r\n  size: 0\tflags: 20004000\r\n"
        );
        let requested = vec!["a.txt", "sub dir/中文 [1].txt", "missing.txt"];
        let parsed =
            parse_index_entries_with_flags(raw.as_bytes(), &requested, "测试", "repo").unwrap();
        assert_eq!(parsed.len(), 2);
        assert_eq!(
            parsed["a.txt"],
            GitIndexEntry {
                entry: GitFileEntry {
                    mode: "100644".to_owned(),
                    object_id: OID_B.to_owned(),
                },
                intent_to_add: false,
            }
        );
        assert_eq!(
            parsed["sub dir/中文 [1].txt"],
            GitIndexEntry {
                entry: GitFileEntry {
                    mode: "100644".to_owned(),
                    object_id: OID_A.to_owned(),
                },
                intent_to_add: true,
            }
        );
    }

    #[test]
    fn rejects_unrequested_duplicate_and_malformed_debug_entries() {
        let unrequested = format!("100644 {OID_A} 0\tother.txt\0  size: 0\tflags: 20004000\n");
        let err = parse_index_entries_with_flags(
            unrequested.as_bytes(),
            &["a.txt"],
            "测试",
            "repo",
        )
        .unwrap_err();
        assert_eq!(err.kind(), ErrorKind::InvalidGitOutput);
        assert!(err.reason().contains("未请求的索引路径"));

        let duplicate = format!(
            "100644 {OID_A} 0\ta.txt\0  size: 0\tflags: 20004000\n\
             100644 {OID_A} 0\ta.txt\0  size: 0\tflags: 20004000\n"
        );
        let err =
            parse_index_entries_with_flags(duplicate.as_bytes(), &["a.txt"], "测试", "repo")
                .unwrap_err();
        assert_eq!(err.kind(), ErrorKind::InvalidGitOutput);
        assert!(err.reason().contains("重复路径"));

        let missing_flags = format!("100644 {OID_A} 0\ta.txt\0  ctime: 0:0\n");
        let err = parse_index_entries_with_flags(
            missing_flags.as_bytes(),
            &["a.txt"],
            "测试",
            "repo",
        )
        .unwrap_err();
        assert_eq!(err.kind(), ErrorKind::InvalidGitOutput);
        assert!(err.reason().contains("缺少 flags"));
    }

    #[test]
    fn chunks_long_path_lists_strictly_under_limit() {
        let paths: Vec<String> = (0..400)
            .map(|i| format!("nested/directory/segment_{i:04}/file_name_{i:04}.txt"))
            .collect();
        let refs: Vec<&str> = paths.iter().map(String::as_str).collect();
        let chunks = chunk_paths_by_bytes(&refs, MAX_PATHSPEC_CHUNK_BYTES);
        assert!(chunks.len() > 1, "expected multiple chunks for 400 long paths");
        let mut flattened = Vec::new();
        for chunk in &chunks {
            let bytes: usize = chunk.iter().map(|path| path.len() + 1).sum();
            assert!(
                bytes < MAX_PATHSPEC_CHUNK_BYTES,
                "chunk byte size {bytes} must stay under {MAX_PATHSPEC_CHUNK_BYTES}"
            );
            flattened.extend(chunk.iter().copied());
        }
        assert_eq!(flattened, refs);
    }

    #[test]
    fn parses_rev_list_parents_for_root_normal_and_merge_commits() {
        let (head, parents) =
            parse_rev_list_parents_line(format!("{OID_A}\n").as_bytes(), "测试", "repo").unwrap();
        assert_eq!(head, OID_A);
        assert!(parents.is_empty());

        let (head, parents) = parse_rev_list_parents_line(
            format!("{OID_A} {OID_B}\r\n").as_bytes(),
            "测试",
            "repo",
        )
        .unwrap();
        assert_eq!(head, OID_A);
        assert_eq!(parents, vec![OID_B]);

        let (head, parents) = parse_rev_list_parents_line(
            format!("{OID_A} {OID_B} {OID_A}\n").as_bytes(),
            "测试",
            "repo",
        )
        .unwrap();
        assert_eq!(head, OID_A);
        assert_eq!(parents, vec![OID_B, OID_A]);

        let err = parse_rev_list_parents_line(b"not-a-valid-oid\n", "测试", "repo").unwrap_err();
        assert_eq!(err.kind(), ErrorKind::InvalidGitOutput);
    }

    #[test]
    fn detects_paths_requiring_single_path_hash_fallback() {
        assert!(!requires_single_path_hash("normal/path with spaces.txt"));
        assert!(!requires_single_path_hash("中文/[bracket]/mid\"quote.txt"));
        assert!(requires_single_path_hash("\"leading-quote.txt"));
        assert!(requires_single_path_hash("has\nnewline.txt"));
        assert!(requires_single_path_hash("has\rcarriage.txt"));
    }

    #[cfg(unix)]
    #[test]
    fn hashes_batch_and_fallback_paths_with_quotes_and_newlines() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path();
        let init = std::process::Command::new("git")
            .current_dir(root)
            .args(["init", "-b", "main"])
            .output()
            .expect("git init");
        assert!(init.status.success());

        let normal = "normal file.txt".to_owned();
        let quoted = "\"leading-quote.txt".to_owned();
        let newline = "line1\nline2.txt".to_owned();
        std::fs::write(root.join(&normal), b"normal body\n").unwrap();
        std::fs::write(root.join(&quoted), b"quoted body\n").unwrap();
        std::fs::write(root.join(&newline), b"newline body\n").unwrap();

        let git = GitCli::new();
        let paths = vec![normal.clone(), quoted.clone(), newline.clone()];
        let batched = hash_worktree_contents(&git, root, &paths, "测试").expect("batched hash");
        assert_eq!(batched.len(), 3);
        for path in &paths {
            let expected = hash_worktree_content(&git, root, path, "测试").expect("single hash");
            assert_eq!(batched[path], expected, "hash mismatch for {path:?}");
        }
    }
}
