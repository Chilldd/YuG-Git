use std::collections::{BTreeMap, HashSet};
use std::path::Path;

use tempfile::TempDir;

use crate::error::{CoreError, ErrorKind};

use super::super::executor::GitCli;
use super::super::status::validate_oid;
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
    // attempts to load `.git/index` if present; point `GIT_INDEX_FILE` to a nonexistent file
    // inside a private random temp directory so tree verification stays isolated from `.git/index`
    // and cannot be interfered with via predictable shared temp paths.
    let isolated_dir = create_isolated_index_dir(operation, &target)?;
    let missing_index = isolated_dir.path().join("index");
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

pub(crate) struct HeadCommitDiff {
    pub commit_id: String,
    pub parent_ids: Vec<String>,
    pub entries: BTreeMap<String, GitTreeDiffEntry>,
}

/// 单次读取当前 HEAD 的提交 ID、父提交 ID 以及相对于父提交（或根提交为空树）的原始树差异。
pub(crate) fn read_head_commit_and_tree_diff(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<HeadCommitDiff, CoreError> {
    let target = root.display().to_string();
    let args = [
        "--no-optional-locks",
        "--literal-pathspecs",
        "diff-tree",
        "-r",
        "--raw",
        "-z",
        "--no-renames",
        "--no-abbrev",
        "--root",
        "--format=%H%x00%P",
        "HEAD",
    ];
    let isolated_dir = create_isolated_index_dir(operation, &target)?;
    let missing_index = isolated_dir.path().join("index");
    let missing_index = missing_index.to_string_lossy();
    let output = run_in_worktree_with_env(
        git,
        root,
        &args,
        &[("GIT_INDEX_FILE", missing_index.as_ref())],
        operation,
    )?;
    let first_nul = output
        .stdout
        .iter()
        .position(|byte| *byte == 0)
        .ok_or_else(|| invalid_output(operation, &target, "HEAD 元数据缺少 NUL 分隔"))?;
    let commit_id = std::str::from_utf8(&output.stdout[..first_nul])
        .map_err(|_| invalid_output(operation, &target, "HEAD 提交 ID 不是有效的 UTF-8"))?;
    validate_oid(commit_id, "HEAD 提交 ID")
        .map_err(|error| invalid_output(operation, &target, error.message))?;
    let rest = &output.stdout[first_nul + 1..];
    let second_nul = rest
        .iter()
        .position(|byte| *byte == 0)
        .ok_or_else(|| invalid_output(operation, &target, "HEAD 父提交元数据缺少 NUL 分隔"))?;
    let parents_text = std::str::from_utf8(&rest[..second_nul])
        .map_err(|_| invalid_output(operation, &target, "HEAD 父提交元数据不是有效的 UTF-8"))?;
    let mut parent_ids = Vec::new();
    for parent in parents_text.split_whitespace() {
        validate_oid(parent, "父提交 ID")
            .map_err(|error| invalid_output(operation, &target, error.message))?;
        parent_ids.push(parent.to_owned());
    }
    let diff_bytes = &rest[second_nul + 1..];
    let diff_bytes = if let Some(bytes) = diff_bytes.strip_prefix(b"\r\n") {
        bytes
    } else if let Some(bytes) = diff_bytes.strip_prefix(b"\n") {
        bytes
    } else {
        return Err(invalid_output(
            operation,
            &target,
            "HEAD 元数据与树差异之间缺少换行分隔",
        ));
    };
    let entries = parse_tree_diff_output(diff_bytes, operation, &target)?;
    Ok(HeadCommitDiff {
        commit_id: commit_id.to_owned(),
        parent_ids,
        entries,
    })
}

fn create_isolated_index_dir(operation: &'static str, target: &str) -> Result<TempDir, CoreError> {
    let mut builder = tempfile::Builder::new();
    builder.prefix("yug-git-no-index-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(std::fs::Permissions::from_mode(0o700));
    }
    builder.tempdir().map_err(|error| {
        CoreError::new(
            ErrorKind::GitCommandFailed,
            operation,
            target,
            format!("创建临时索引隔离目录失败：{error}"),
            "检查系统临时目录可用空间和权限后重试",
        )
    })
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

#[cfg(test)]
mod tests {
    use super::*;

    struct RemoveDirOnDrop(std::path::PathBuf);
    impl Drop for RemoveDirOnDrop {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn isolated_index_dir_is_private_unpredictable_and_cleaned_up_on_drop() {
        let dir1 = create_isolated_index_dir("测试", "repo").expect("create dir1");
        let dir2 = create_isolated_index_dir("测试", "repo").expect("create dir2");
        let path1 = dir1.path().to_path_buf();
        let path2 = dir2.path().to_path_buf();
        let legacy = std::env::temp_dir().join(format!("yug-git-no-index-{}", std::process::id()));

        assert_ne!(path1, path2);
        assert_ne!(path1, legacy);
        assert!(!path1.join("index").exists());

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path1).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o700, "isolated index dir must be owner-only 0700");
        }

        drop(dir1);
        drop(dir2);
        assert!(!path1.exists());
        assert!(!path2.exists());
    }

    #[test]
    fn read_tree_diff_ignores_preexisting_predictable_pid_index_file() {
        let legacy_dir =
            std::env::temp_dir().join(format!("yug-git-no-index-{}", std::process::id()));
        let _cleanup = RemoveDirOnDrop(legacy_dir.clone());
        std::fs::create_dir_all(&legacy_dir).expect("create legacy predictable dir");
        std::fs::write(legacy_dir.join("index"), b"corrupt-index-payload")
            .expect("write corrupt predictable index");

        let repo_dir = tempfile::tempdir().expect("tempdir");
        let root = repo_dir.path();
        let run_git = |args: &[&str]| {
            let out = std::process::Command::new("git")
                .current_dir(root)
                .args(args)
                .output()
                .expect("run git");
            assert!(
                out.status.success(),
                "git {args:?} failed: {}",
                String::from_utf8_lossy(&out.stderr)
            );
            String::from_utf8_lossy(&out.stdout).trim().to_owned()
        };
        run_git(&["init", "-b", "main"]);
        run_git(&["config", "user.name", "Test"]);
        run_git(&["config", "user.email", "test@example.com"]);
        run_git(&["config", "commit.gpgsign", "false"]);
        std::fs::write(root.join("a.txt"), b"v1\n").unwrap();
        run_git(&["add", "a.txt"]);
        run_git(&["commit", "-m", "c1"]);
        let c1 = run_git(&["rev-parse", "HEAD"]);
        std::fs::write(root.join("a.txt"), b"v2\n").unwrap();
        run_git(&["add", "a.txt"]);
        run_git(&["commit", "-m", "c2"]);
        let c2 = run_git(&["rev-parse", "HEAD"]);

        let git = GitCli::new();
        let diff = read_tree_diff(&git, root, Some(&c1), &c2, "测试")
            .expect("read_tree_diff must not be affected by predictable PID temp path");
        assert!(diff.contains_key("a.txt"));
        assert!(diff["a.txt"].before.is_some());
        assert!(diff["a.txt"].after.is_some());
    }
}
