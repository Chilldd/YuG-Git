use std::collections::BTreeSet;
use std::fs::File;
use std::io::Read;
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

/// 仅按精确文件路径过滤差异，避免 Git 将与文件同名的目录 pathspec 展开为整棵子树。
/// 由于关闭了全局 `--literal-pathspecs`，这里为每个路径构造只匹配该文件本身的 pathspec；
/// 当纯非 ASCII 路径退回 `:(literal)` 且存在嵌套目标路径时，通过 `excluded_paths` 排除同目录下的无关兄弟路径。
pub(crate) fn diff_tracked_exact(
    git: &GitCli,
    root: &Path,
    mode: &DiffMode,
    paths: &[String],
    excluded_paths: &[String],
    full_context: bool,
    max_bytes: usize,
    operation: &'static str,
) -> Result<RawDiff, CoreError> {
    let pathspecs = exact_file_pathspecs(paths, excluded_paths);
    let patch_args = build_args_for_pathspecs(mode, &pathspecs, full_context, false);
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

/// 纯 Rust 流式生成未跟踪普通文件的 unified diff，免去 `git diff --no-index` 子进程派生，
/// 并严格按预览字节上限截断读取，避免将大文件完整加载进内存。
pub(crate) fn diff_added_file_fast(
    full_path: &Path,
    relative_path: &str,
    max_bytes: usize,
) -> std::io::Result<RawDiff> {
    const BINARY_SNIFF_LIMIT: usize = 8000;
    let mut file = File::open(full_path)?;
    // 最多读取 max_bytes + 8 KiB 原文（含冗余余量以判断截断与行尾换行），绝不整文件读入。
    let read_cap = max_bytes.saturating_add(8192);
    let mut raw = Vec::new();
    let mut limited = file.by_ref().take((read_cap + 1) as u64);
    limited.read_to_end(&mut raw)?;
    let input_truncated = raw.len() > read_cap;
    if input_truncated {
        raw.truncate(read_cap);
    }

    let sniff_len = raw.len().min(BINARY_SNIFF_LIMIT);
    if raw[..sniff_len].contains(&0) {
        return Ok(RawDiff {
            is_binary: true,
            bytes: Vec::new(),
            truncated: false,
        });
    }

    let mut out = Vec::with_capacity(raw.len().min(max_bytes).saturating_add(256));
    let header_path = relative_path;
    let push_capped = |buf: &mut Vec<u8>, chunk: &[u8], cap: usize| -> bool {
        if buf.len() >= cap {
            return true;
        }
        let remain = cap - buf.len();
        if chunk.len() > remain {
            buf.extend_from_slice(&chunk[..remain]);
            true
        } else {
            buf.extend_from_slice(chunk);
            false
        }
    };

    if raw.is_empty() {
        let header = format!(
            "diff --git a/{header_path} b/{header_path}\nnew file mode 100644\nindex 0000000..e69de29\n"
        );
        let truncated = push_capped(&mut out, header.as_bytes(), max_bytes);
        return Ok(RawDiff {
            is_binary: false,
            bytes: out,
            truncated,
        });
    }

    let mut line_count = raw.iter().filter(|&&b| b == b'\n').count();
    let ends_with_newline = raw.last() == Some(&b'\n');
    if !ends_with_newline {
        line_count += 1;
    }

    let header = if line_count == 1 {
        format!(
            "diff --git a/{header_path} b/{header_path}\nnew file mode 100644\n--- /dev/null\n+++ b/{header_path}\n@@ -0,0 +1 @@\n"
        )
    } else {
        format!(
            "diff --git a/{header_path} b/{header_path}\nnew file mode 100644\n--- /dev/null\n+++ b/{header_path}\n@@ -0,0 +1,{line_count} @@\n"
        )
    };

    let mut truncated = input_truncated;
    if push_capped(&mut out, header.as_bytes(), max_bytes) {
        return Ok(RawDiff {
            is_binary: false,
            bytes: out,
            truncated: true,
        });
    }

    let mut start = 0usize;
    while start < raw.len() {
        let end = match raw[start..].iter().position(|&b| b == b'\n') {
            Some(rel) => start + rel + 1,
            None => raw.len(),
        };
        if push_capped(&mut out, b"+", max_bytes)
            || push_capped(&mut out, &raw[start..end], max_bytes)
        {
            truncated = true;
            break;
        }
        start = end;
    }

    if !truncated && !ends_with_newline {
        if push_capped(&mut out, b"\n\\ No newline at end of file\n", max_bytes) {
            truncated = true;
        }
    }

    Ok(RawDiff {
        is_binary: false,
        bytes: out,
        truncated,
    })
}

/// 调用方已确认启用重命名检测，仅扫描 HEAD 与暂存区之间的改动。
pub(crate) fn read_staged_renames(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<Vec<ParsedCommitFile>, CoreError> {
    let target = root.display().to_string();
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
            "--find-renames",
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
/// 通过单次 `--get-regexp` 合并读取两项配置，减少高频暂存增删预览时的子进程派生次数。
pub(crate) fn status_rename_detection_enabled(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<bool, CoreError> {
    let target = root.display().to_string();
    let output = execute(
        git,
        root,
        &[
            "--no-optional-locks",
            "config",
            "--get-regexp",
            "^(status|diff)\\.renames$",
        ],
        operation,
        &target,
    )?;
    if output.exit_code == Some(1) && output.stdout.is_empty() && output.stderr.is_empty() {
        return Ok(true);
    }
    if !output.success {
        return Err(config_read_error(
            output,
            operation,
            target,
            "status.renames / diff.renames",
        ));
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let mut status_val: Option<Option<&str>> = None;
    let mut diff_val: Option<Option<&str>> = None;
    for raw_line in text.lines() {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if line.is_empty() {
            continue;
        }
        let (key, value) = match line.split_once(|ch: char| ch.is_ascii_whitespace()) {
            Some((k, v)) => (k, Some(v)),
            None => (line, None),
        };
        if key.eq_ignore_ascii_case("status.renames") {
            status_val = Some(value);
        } else if key.eq_ignore_ascii_case("diff.renames") {
            diff_val = Some(value);
        }
    }
    let chosen = if let Some(val) = status_val {
        ("status.renames", val)
    } else if let Some(val) = diff_val {
        ("diff.renames", val)
    } else {
        return Ok(true);
    };
    match chosen.1 {
        // 无等号的隐式布尔配置（`--get-regexp` 仅输出键名）按 Git 语义视为 true。
        None => Ok(true),
        Some(raw) => {
            if let Some(enabled) = parse_rename_config_value(raw.trim()) {
                return Ok(enabled);
            }
            // 显式空值或非常规取值交由 Git 按布尔语义校验。
            let bool_output = execute(
                git,
                root,
                &["--no-optional-locks", "config", "--type=bool", "--get", chosen.0],
                operation,
                &target,
            )?;
            if bool_output.success {
                let value = String::from_utf8_lossy(&bool_output.stdout);
                return Ok(value.trim() == "true");
            }
            Err(config_read_error(bool_output, operation, target, chosen.0))
        }
    }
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

fn build_args_for_pathspecs(
    mode: &DiffMode,
    paths: &[String],
    full_context: bool,
    literal_pathspecs: bool,
) -> Vec<String> {
    let mut args = base_args(full_context, literal_pathspecs);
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
    let mut args = base_args(full_context, true);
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

pub(crate) fn needs_nested_exclusions(paths: &[String]) -> bool {
    paths.iter().any(|path| {
        glob_exact_path(path).is_none()
            && paths.iter().any(|other| is_nested_under(other, path))
    })
}

pub(crate) fn exact_file_pathspecs(paths: &[String], excluded_paths: &[String]) -> Vec<String> {
    let mut specs = Vec::with_capacity(paths.len());
    for path in paths {
        if let Some(pattern) = glob_exact_path(path) {
            specs.push(pattern);
        } else {
            // 路径中没有任何可用作字符类锚点的 ASCII 可见字符时退回字面量路径，
            // 并排除其作为目录时的子树；若其他目标路径本身位于该子树下，则仅排除同目录下的无关兄弟路径。
            specs.push(format!(":(literal){path}"));
            let has_nested_target = paths.iter().any(|other| is_nested_under(other, path));
            if !has_nested_target {
                specs.push(format!(":(literal,exclude){path}/"));
            } else {
                let mut excludes = BTreeSet::new();
                for candidate in excluded_paths {
                    if !is_nested_under(candidate, path) {
                        continue;
                    }
                    if let Some(exclude_spec) =
                        shallowest_non_target_exclude(path, candidate, paths)
                    {
                        excludes.insert(exclude_spec);
                    }
                }
                for exclude_spec in excludes {
                    specs.push(format!(":(literal,exclude){exclude_spec}"));
                }
            }
        }
    }
    specs
}

pub(crate) fn is_nested_under(child: &str, parent: &str) -> bool {
    child.len() > parent.len()
        && child.starts_with(parent)
        && child.as_bytes().get(parent.len()) == Some(&b'/')
}

/// 在 `parent/` 下为无关路径 `candidate` 找到最浅的、且不会遮蔽任何目标路径的排除前缀。
/// 若中间子目录不含任何目标路径，则折叠为目录排除（带尾斜杠），减少 pathspec 数量。
fn shallowest_non_target_exclude(
    parent: &str,
    candidate: &str,
    targets: &[String],
) -> Option<String> {
    if targets
        .iter()
        .any(|target| target == candidate || is_nested_under(target, candidate))
    {
        return None;
    }
    let rest_start = parent.len() + 1;
    let rest = &candidate[rest_start..];
    for (offset, _) in rest.match_indices('/') {
        let dir_prefix = &candidate[..rest_start + offset];
        let overlaps_target = targets
            .iter()
            .any(|target| target == dir_prefix || is_nested_under(target, dir_prefix));
        if !overlaps_target {
            return Some(format!("{dir_prefix}/"));
        }
    }
    Some(candidate.to_owned())
}

pub(crate) fn glob_exact_path(path: &str) -> Option<String> {
    // 字符类使 pathspec 成为 glob 模式，从而既不展开同名目录子树，也不做前缀匹配。
    let anchor = path
        .char_indices()
        .find(|(_, ch)| ch.is_ascii_alphanumeric())
        .or_else(|| {
            path.char_indices()
                .find(|(_, ch)| ch.is_ascii_graphic() && *ch != '/')
        })?
        .0;
    let mut pattern = String::from(":(glob)");
    for (index, ch) in path.char_indices() {
        if index == anchor {
            push_glob_char_class(&mut pattern, ch);
            continue;
        }
        match ch {
            '*' => pattern.push_str("[*]"),
            '?' => pattern.push_str("[?]"),
            '[' => pattern.push_str("[[]"),
            '\\' => pattern.push_str("[\\\\]"),
            _ => pattern.push(ch),
        }
    }
    Some(pattern)
}

fn push_glob_char_class(pattern: &mut String, ch: char) {
    match ch {
        ']' => pattern.push_str("[]]"),
        '[' => pattern.push_str("[[]"),
        '-' => pattern.push_str("[-]"),
        '!' => pattern.push_str("[\\!]"),
        '^' => pattern.push_str("[\\^]"),
        '*' => pattern.push_str("[*]"),
        '?' => pattern.push_str("[?]"),
        '\\' => pattern.push_str("[\\\\]"),
        _ => {
            pattern.push('[');
            pattern.push(ch);
            pattern.push(']');
        }
    }
}

fn base_args(full_context: bool, literal_pathspecs: bool) -> Vec<String> {
    let mut args = vec![
        "-c".to_owned(),
        "core.quotePath=false".to_owned(),
        "--no-optional-locks".to_owned(),
    ];
    if literal_pathspecs {
        args.push("--literal-pathspecs".to_owned());
    }
    args.extend([
        "diff".to_owned(),
        "--no-ext-diff".to_owned(),
        "--no-textconv".to_owned(),
        "--no-color".to_owned(),
        "--find-renames".to_owned(),
    ]);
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
    use super::{
        build_no_index_args, empty_tree_oid_for_oid, exact_file_pathspecs, is_binary_patch,
    };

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

    #[test]
    fn exact_file_pathspecs_excludes_non_target_siblings_for_nested_non_ascii_paths() {
        let targets = vec!["中文".to_owned(), "中文/子目录/子文件".to_owned()];
        let siblings = vec![
            "中文/sibling.txt".to_owned(),
            "中文/子目录/兄弟文件".to_owned(),
            "中文/其他目录/文件一".to_owned(),
            "中文/其他目录/文件二".to_owned(),
            "中文/子目录/子文件".to_owned(),
            "其他/无关.txt".to_owned(),
        ];
        let specs = exact_file_pathspecs(&targets, &siblings);
        assert_eq!(
            specs,
            vec![
                ":(literal)中文",
                ":(literal,exclude)中文/sibling.txt",
                ":(literal,exclude)中文/其他目录/",
                ":(literal,exclude)中文/子目录/兄弟文件",
                ":(literal)中文/子目录/子文件",
                ":(literal,exclude)中文/子目录/子文件/",
            ]
        );
    }
}
