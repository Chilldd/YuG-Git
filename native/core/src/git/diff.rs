use std::path::Path;

use crate::error::{CoreError, ErrorKind};

use super::executor::GitCli;
use super::status::validate_oid;
use super::{
    execute, execute_with_input, execute_with_stdout_limit, invalid_output, CommandOutput,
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
    max_bytes: usize,
    operation: &'static str,
) -> Result<RawDiff, CoreError> {
    let numstat_args = build_args(mode, paths, true);
    let numstat = run_diff_command(git, root, &numstat_args, false, operation)?;
    if has_binary_record(&numstat.stdout) {
        return Ok(RawDiff {
            is_binary: true,
            bytes: Vec::new(),
            truncated: false,
        });
    }
    let patch_args = build_args(mode, paths, false);
    let patch =
        run_diff_command_with_limit(git, root, &patch_args, false, max_bytes, operation)?;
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
    max_bytes: usize,
    operation: &'static str,
) -> Result<RawDiff, CoreError> {
    let numstat_args = build_no_index_args(relative_path, true);
    let numstat = run_diff_command(git, root, &numstat_args, true, operation)?;
    if has_binary_record(&numstat.stdout) {
        return Ok(RawDiff {
            is_binary: true,
            bytes: Vec::new(),
            truncated: false,
        });
    }
    let patch_args = build_no_index_args(relative_path, false);
    let patch =
        run_diff_command_with_limit(git, root, &patch_args, true, max_bytes, operation)?;
    Ok(RawDiff {
        is_binary: false,
        bytes: patch.stdout,
        truncated: patch.stdout_truncated,
    })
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

fn build_args(mode: &DiffMode, paths: &[String], numstat: bool) -> Vec<String> {
    let mut args = base_args(numstat);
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

fn build_no_index_args(relative_path: &str, numstat: bool) -> Vec<String> {
    let mut args = base_args(numstat);
    args.push("--no-index".to_owned());
    args.push("--".to_owned());
    args.push("/dev/null".to_owned());
    args.push(relative_path.to_owned());
    args
}

fn base_args(numstat: bool) -> Vec<String> {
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
    if numstat {
        args.push("--numstat".to_owned());
        args.push("-z".to_owned());
    }
    args
}

fn run_diff_command(
    git: &GitCli,
    root: &Path,
    args: &[String],
    allow_diff_exit: bool,
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    let target = root.display().to_string();
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let output = execute(git, root, &arg_refs, operation, &target)?;
    check_diff_output(output, allow_diff_exit, operation, target)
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

fn has_binary_record(numstat: &[u8]) -> bool {
    numstat
        .split(|byte| *byte == 0)
        .any(|record| record.starts_with(b"-\t-\t"))
}
