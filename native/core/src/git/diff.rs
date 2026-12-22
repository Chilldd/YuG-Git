use std::path::Path;

use crate::error::{CoreError, ErrorKind};

use super::executor::GitCli;
use super::history_parse::{parse_name_status_output, ParsedCommitFile};
use super::status::validate_oid;
use super::{
    execute, execute_with_input, execute_with_stdout_limit, invalid_output, run_in_worktree,
    CommandOutput,
};

pub(crate) struct RawDiff {
    pub is_binary: bool,
    pub bytes: Vec<u8>,
    pub truncated: bool,
}

pub(crate) enum DiffMode {
    HeadToIndex,
    IndexToWorktree,
    HeadToWorktree { base: String },
    CommitToCommit { base: String, commit: String },
}

pub(crate) fn diff_tracked(
    git: &GitCli,
    root: &Path,
    mode: &DiffMode,
    paths: &[String],
    full_context: bool,
    max_bytes: usize,
    operation: &'static str,
) -> Result<RawDiff, CoreError> {
    let patch_args = build_args(mode, paths, full_context);
    let patch = run_diff_command_with_limit(git, root, &patch_args, false, max_bytes, operation)?;
    if !patch.stdout_truncated && is_binary_patch(&patch.stdout) {
        return Ok(RawDiff {
            is_binary: true,
            bytes: Vec::new(),
            truncated: false,
        });
    }
    Ok(RawDiff {
        is_binary: false,
        bytes: patch.stdout,
        truncated: patch.stdout_truncated,
    })
}

pub(crate) fn diff_added_file(
    git: &GitCli,
    root: &Path,
    relative_path: &str,
    full_context: bool,
    max_bytes: usize,
    operation: &'static str,
) -> Result<RawDiff, CoreError> {
    let patch_args = build_no_index_args(relative_path, full_context);
    let patch = run_diff_command_with_limit(git, root, &patch_args, true, max_bytes, operation)?;
    if !patch.stdout_truncated && is_binary_patch(&patch.stdout) {
        return Ok(RawDiff {
            is_binary: true,
            bytes: Vec::new(),
            truncated: false,
        });
    }
    Ok(RawDiff {
        is_binary: false,
        bytes: patch.stdout,
        truncated: patch.stdout_truncated,
    })
}

/// 仅对比 HEAD 与暂存区的文件改动，不扫描工作区文件。重命名检测与 `git status` 使用同一配置，
/// 避免单路径校正把用户禁用重命名检测时拆分的删除/新增重新识别为重命名。
pub(crate) fn read_staged_name_status(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<Vec<ParsedCommitFile>, CoreError> {
    let target = root.display().to_string();
    let rename_flag = if status_rename_detection_enabled(git, root, operation)? {
        "--find-renames"
    } else {
        "--no-renames"
    };
    let output = run_in_worktree(
        git,
        root,
        &[
            "-c",
            "core.quotePath=false",
            "--no-optional-locks",
            "--literal-pathspecs",
            "diff",
            "--cached",
            "--name-status",
            "-z",
            rename_flag,
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
        ],
        operation,
    )?;
    parse_name_status_output(&output.stdout)
        .map_err(|error| invalid_output(operation, &target, error.message))
}

/// 读取 `git status` 生效的重命名检测开关：`status.renames` 优先于 `diff.renames`，均未设置时默认开启。
fn status_rename_detection_enabled(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<bool, CoreError> {
    for key in ["status.renames", "diff.renames"] {
        if let Some(enabled) = read_rename_config(git, root, key, operation)? {
            return Ok(enabled);
        }
    }
    Ok(true)
}

fn read_rename_config(
    git: &GitCli,
    root: &Path,
    key: &str,
    operation: &'static str,
) -> Result<Option<bool>, CoreError> {
    let target = root.display().to_string();
    let output = execute(
        git,
        root,
        &["--no-optional-locks", "config", "--get", key],
        operation,
        &target,
    )?;
    if output.exit_code == Some(1) && output.stdout.is_empty() && output.stderr.is_empty() {
        return Ok(None);
    }
    if !output.success {
        return Err(config_read_error(output, operation, target, key));
    }
    let raw = String::from_utf8_lossy(&output.stdout);
    if let Some(enabled) = parse_rename_config_value(raw.trim()) {
        return Ok(Some(enabled));
    }
    // 隐式布尔键与显式空值在 --get 中均为空输出，交由 Git 按布尔语义区分。
    let bool_output = execute(
        git,
        root,
        &["--no-optional-locks", "config", "--type=bool", "--get", key],
        operation,
        &target,
    )?;
    if bool_output.success {
        let value = String::from_utf8_lossy(&bool_output.stdout);
        return Ok(Some(value.trim() == "true"));
    }
    Err(config_read_error(bool_output, operation, target, key))
}

fn parse_rename_config_value(value: &str) -> Option<bool> {
    if value.eq_ignore_ascii_case("copies") || value.eq_ignore_ascii_case("copy") {
        return Some(true);
    }
    match value.to_ascii_lowercase().as_str() {
        "true" | "yes" | "on" | "1" => Some(true),
        "false" | "no" | "off" | "0" => Some(false),
        _ => None,
    }
}

fn config_read_error(
    output: CommandOutput,
    operation: &'static str,
    target: String,
    key: &str,
) -> CoreError {
    CoreError::new(
        ErrorKind::GitCommandFailed,
        operation,
        target,
        format!("读取仓库 {key} 配置失败（{}）", output.exit_description()),
        "确认仓库配置正常后重试",
    )
    .with_stderr(&output.stderr)
}

pub(crate) fn empty_tree_oid(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<String, CoreError> {
    let target = root.display().to_string();
    let output = execute_with_input(
        git,
        root,
        &[
            "--no-optional-locks",
            "hash-object",
            "-t",
            "tree",
            "--stdin",
        ],
        b"",
        operation,
        &target,
    )?;
    if !output.success {
        return Err(CoreError::new(
            ErrorKind::GitCommandFailed,
            operation,
            target,
            format!("读取空树对象 ID 失败（{}）", output.exit_description()),
            "确认本机 Git 和仓库状态后重试",
        )
        .with_stderr(&output.stderr));
    }
    let text = std::str::from_utf8(&output.stdout)
        .map_err(|_| invalid_output(operation, &target, "空树对象 ID 不是有效的 UTF-8"))?;
    let oid = text.trim();
    validate_oid(oid, "空树对象 ID")
        .map_err(|error| invalid_output(operation, &target, error.message))?;
    Ok(oid.to_owned())
}

/// 按对象 ID 长度返回对应的 Git 空树对象 ID 常量。
/// 仅在完整 40 位 SHA-1 或 64 位 SHA-256 十六进制 OID 时命中。
pub(crate) fn empty_tree_oid_for_oid(oid: &str) -> Option<&'static str> {
    if validate_oid(oid, "空树对象 ID").is_err() {
        return None;
    }
    match oid.len() {
        40 => Some("4b825dc642cb6eb9a060e54bf8d69288fbee4904"),
        64 => Some("6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321"),
        _ => None,
    }
}

fn build_args(mode: &DiffMode, paths: &[String], full_context: bool) -> Vec<String> {
    let mut args = base_args(full_context);
    match mode {
        DiffMode::HeadToIndex => args.push("--cached".to_owned()),
        DiffMode::IndexToWorktree => {}
        DiffMode::HeadToWorktree { base } => args.push(base.clone()),
        DiffMode::CommitToCommit { base, commit } => {
            args.push(base.clone());
            args.push(commit.clone());
        }
    }
    args.push("--".to_owned());
    args.extend(paths.iter().cloned());
    args
}

fn build_no_index_args(relative_path: &str, full_context: bool) -> Vec<String> {
    let mut args = base_args(full_context);
    args.push("--no-index".to_owned());
    args.push("--".to_owned());
    args.push("/dev/null".to_owned());
    // 防止单连字符文件名 `-` 被 `git diff --no-index` 当作标准输入读取。
    args.push(if relative_path == "-" {
        "./-".to_owned()
    } else {
        relative_path.to_owned()
    });
    args
}

fn base_args(full_context: bool) -> Vec<String> {
    let mut args = vec![
        "-c".to_owned(),
        "core.quotePath=false".to_owned(),
        "--no-optional-locks".to_owned(),
        "--literal-pathspecs".to_owned(),
        "diff".to_owned(),
        "--no-ext-diff".to_owned(),
        "--no-textconv".to_owned(),
        "--no-color".to_owned(),
        "--find-renames".to_owned(),
    ];
    if full_context {
        args.push("-U999999".to_owned());
    }
    args
}

fn run_diff_command_with_limit(
    git: &GitCli,
    root: &Path,
    args: &[String],
    allow_diff_exit: bool,
    max_bytes: usize,
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    let target = root.display().to_string();
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let output = execute_with_stdout_limit(git, root, &arg_refs, max_bytes, operation, &target)?;
    check_diff_output(output, allow_diff_exit, operation, target)
}

fn check_diff_output(
    output: CommandOutput,
    allow_diff_exit: bool,
    operation: &'static str,
    target: String,
) -> Result<CommandOutput, CoreError> {
    if output.stdout_truncated
        || output.success
        || (allow_diff_exit && output.exit_code == Some(1) && !output.stdout.is_empty())
    {
        return Ok(output);
    }
    Err(CoreError::new(
        ErrorKind::GitCommandFailed,
        operation,
        target,
        format!("Git 差异命令失败（{}）", output.exit_description()),
        "查看诊断信息并确认仓库状态后重试",
    )
    .with_stderr(&output.stderr))
}

/// 在单次 `git diff` 统一补丁输出中识别二进制差异标记；仅在补丁头区域匹配，
/// 避免把文本文件 hunk 内容中碰巧出现的同名字符串误判为二进制文件。
fn is_binary_patch(patch: &[u8]) -> bool {
    let mut in_hunk = false;
    for raw_line in patch.split(|&byte| byte == b'\n') {
        let line = raw_line.strip_suffix(b"\r").unwrap_or(raw_line);
        if line.starts_with(b"diff --git ") {
            in_hunk = false;
            continue;
        }
        if line.starts_with(b"@@ ") {
            in_hunk = true;
            continue;
        }
        if !in_hunk
            && ((line.starts_with(b"Binary files ") && line.ends_with(b" differ"))
                || line == b"GIT binary patch")
        {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::{build_no_index_args, empty_tree_oid_for_oid, is_binary_patch};

    #[test]
    fn detects_binary_patch_headers_and_ignores_text_hunk_lines() {
        let binary = b"diff --git a/a.bin b/a.bin\nindex 1111111..2222222 100644\nBinary files a/a.bin and b/a.bin differ\n";
        assert!(is_binary_patch(binary));

        let untracked_binary = b"diff --git a/dev/null b/new.bin\nnew file mode 100644\nindex 0000000..1111111\nBinary files /dev/null and b/new.bin differ\n";
        assert!(is_binary_patch(untracked_binary));

        let text_with_literal = b"diff --git a/note.txt b/note.txt\nindex 1111111..2222222 100644\n--- a/note.txt\n+++ b/note.txt\n@@ -1 +1 @@\n-old\n+Binary files a/x and b/x differ\n";
        assert!(!is_binary_patch(text_with_literal));

        assert!(!is_binary_patch(b""));
    }

    #[test]
    fn guards_literal_dash_filename_in_no_index_args() {
        let args = build_no_index_args("-", false);
        assert_eq!(args.last().map(String::as_str), Some("./-"));
        let normal = build_no_index_args("-note.txt", false);
        assert_eq!(normal.last().map(String::as_str), Some("-note.txt"));
    }

    #[test]
    fn resolves_empty_tree_oid_by_object_id_length() {
        assert_eq!(
            empty_tree_oid_for_oid(&"a".repeat(40)),
            Some("4b825dc642cb6eb9a060e54bf8d69288fbee4904")
        );
        assert_eq!(
            empty_tree_oid_for_oid(&"b".repeat(64)),
            Some("6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321")
        );
        assert_eq!(empty_tree_oid_for_oid("abc"), None);
        assert_eq!(empty_tree_oid_for_oid(&"g".repeat(40)), None);
        assert_eq!(empty_tree_oid_for_oid(&"a".repeat(41)), None);
    }
}
