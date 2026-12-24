use std::io::Write;
use std::path::Path;

use tempfile::TempPath;

use crate::error::{CoreError, ErrorKind};

use super::executor::GitCli;
use super::{
    execute, execute_with_env, execute_with_env_and_input, execute_with_input, CommandOutput,
};

mod environment;
pub(crate) use environment::*;
pub(crate) fn intent_add(
    git: &GitCli,
    root: &Path,
    paths: &[String],
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    if paths.is_empty() {
        return Ok(CommandOutput {
            success: true,
            exit_code: Some(0),
            stdout: Vec::new(),
            stderr: Vec::new(),
            stdout_truncated: false,
        });
    }
    let target = root.display().to_string();
    let input = encode_nul_paths(paths);
    execute_with_input(
        git,
        root,
        &[
            "--literal-pathspecs",
            "add",
            "--intent-to-add",
            "--pathspec-from-file=-",
            "--pathspec-file-nul",
        ],
        &input,
        operation,
        &target,
    )
}

/// 单次批量从索引移除多个意向添加条目，通过 NUL 分隔 stdin 传入路径，避免逐文件启动子进程与命令行超长。
pub(crate) fn remove_intent_entries(
    git: &GitCli,
    root: &Path,
    paths: &[String],
    operation: &'static str,
) -> Result<bool, CoreError> {
    if paths.is_empty() {
        return Ok(true);
    }
    let target = root.display().to_string();
    let input = encode_nul_paths(paths);
    let output = execute_with_input(
        git,
        root,
        &[
            "--literal-pathspecs",
            "update-index",
            "--force-remove",
            "-z",
            "--stdin",
        ],
        &input,
        operation,
        &target,
    )?;
    Ok(output.success)
}

pub(crate) fn run_commit_only(
    git: &GitCli,
    root: &Path,
    message: &str,
    paths: &[String],
    amend: bool,
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    let target = root.display().to_string();
    let pathspec_file = if paths.is_empty() {
        None
    } else {
        Some(TempPathspecFile::create(
            &encode_nul_paths(paths),
            operation,
            &target,
        )?)
    };
    let pathspec_arg = pathspec_file
        .as_ref()
        .map(|file| format!("--pathspec-from-file={}", file.path().to_string_lossy()));
    let mut args = vec!["--literal-pathspecs", "commit"];
    if amend {
        args.push("--amend");
    }
    args.extend(["--only", "-F", "-"]);
    if let Some(arg) = pathspec_arg.as_deref() {
        args.push(arg);
        args.push("--pathspec-file-nul");
    }
    execute_with_input(git, root, &args, message.as_bytes(), operation, &target)
}

/// 在 `core.filemode=false` 且存在暂存可执行位变更或可执行脚本重命名时，
/// 通过独立临时索引提交所选路径以精确保留预期文件模式，避免 `git commit --only` 重建索引时丢失 `100755`/降权变更。
pub(crate) fn run_commit_with_preserved_modes(
    git: &GitCli,
    root: &Path,
    head: Option<&str>,
    message: &str,
    endpoints: &[(String, Option<String>)],
    amend: bool,
    operation: &'static str,
) -> Result<CommandOutput, CoreError> {
    let target = root.display().to_string();
    let mut builder = tempfile::Builder::new();
    builder.prefix("yug-git-commit-index-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(std::fs::Permissions::from_mode(0o700));
    }
    let temp_dir = builder.tempdir().map_err(|error| {
        CoreError::new(
            ErrorKind::GitCommandFailed,
            operation,
            &target,
            format!("创建临时提交索引目录失败：{error}"),
            "检查系统临时目录可用空间和权限后重试",
        )
    })?;
    let temp_index_path = temp_dir.path().join("index");
    let temp_index_str = temp_index_path.to_string_lossy().into_owned();
    let env = [("GIT_INDEX_FILE", temp_index_str.as_str())];

    if let Some(head_oid) = head {
        let output = execute_with_env(
            git,
            root,
            &["read-tree", head_oid],
            &env,
            operation,
            &target,
        )?;
        if !output.success {
            return Ok(output);
        }
    }

    let mut deleted_paths = Vec::new();
    let mut present_paths = Vec::new();
    let mut exec_paths = Vec::new();
    let mut non_exec_paths = Vec::new();
    let mut all_paths = Vec::with_capacity(endpoints.len());
    for (path, mode) in endpoints {
        all_paths.push(path.clone());
        match mode.as_deref() {
            None => deleted_paths.push(path.clone()),
            Some("100755") => {
                present_paths.push(path.clone());
                exec_paths.push(path.clone());
            }
            Some(_) => {
                present_paths.push(path.clone());
                non_exec_paths.push(path.clone());
            }
        }
    }

    if !deleted_paths.is_empty() {
        let input = encode_nul_paths(&deleted_paths);
        let output = execute_with_env_and_input(
            git,
            root,
            &[
                "--literal-pathspecs",
                "update-index",
                "--force-remove",
                "-z",
                "--stdin",
            ],
            &input,
            &env,
            operation,
            &target,
        )?;
        if !output.success {
            return Ok(output);
        }
    }

    if !present_paths.is_empty() {
        let input = encode_nul_paths(&present_paths);
        let output = execute_with_env_and_input(
            git,
            root,
            &[
                "--literal-pathspecs",
                "add",
                "-f",
                "--pathspec-from-file=-",
                "--pathspec-file-nul",
            ],
            &input,
            &env,
            operation,
            &target,
        )?;
        if !output.success {
            return Ok(output);
        }
    }

    if !exec_paths.is_empty() {
        let input = encode_nul_paths(&exec_paths);
        let output = execute_with_env_and_input(
            git,
            root,
            &[
                "--literal-pathspecs",
                "update-index",
                "--chmod=+x",
                "-z",
                "--stdin",
            ],
            &input,
            &env,
            operation,
            &target,
        )?;
        if !output.success {
            return Ok(output);
        }
    }

    if !non_exec_paths.is_empty() {
        let input = encode_nul_paths(&non_exec_paths);
        let output = execute_with_env_and_input(
            git,
            root,
            &[
                "--literal-pathspecs",
                "update-index",
                "--chmod=-x",
                "-z",
                "--stdin",
            ],
            &input,
            &env,
            operation,
            &target,
        )?;
        if !output.success {
            return Ok(output);
        }
    }

    let mut commit_args = vec!["commit"];
    if amend {
        commit_args.push("--amend");
    }
    commit_args.extend(["-F", "-"]);
    let commit_output = execute_with_env_and_input(
        git,
        root,
        &commit_args,
        message.as_bytes(),
        &env,
        operation,
        &target,
    )?;
    if !commit_output.success {
        return Ok(commit_output);
    }

    // 提交已写入历史，将真实索引中本次提交涉及的路径同步到新 HEAD，保持其他未选中暂存改动不动。
    if !all_paths.is_empty() {
        let input = encode_nul_paths(&all_paths);
        let reset_output = execute_with_input(
            git,
            root,
            &[
                "--literal-pathspecs",
                "reset",
                "-q",
                "HEAD",
                "--pathspec-from-file=-",
                "--pathspec-file-nul",
            ],
            &input,
            operation,
            &target,
        )?;
        if !reset_output.success {
            return Err(CoreError::new(
                ErrorKind::GitCommandFailed,
                operation,
                &target,
                format!(
                    "提交已写入新 HEAD，但同步真实暂存区失败（{}）",
                    reset_output.exit_description()
                ),
                "请先刷新工作区核对 HEAD 与暂存区状态，确认无需重复提交",
            )
            .with_stderr(&reset_output.stderr));
        }
    }

    Ok(commit_output)
}

fn encode_nul_paths(paths: &[String]) -> Vec<u8> {
    let total_len: usize = paths.iter().map(|path| path.len() + 1).sum();
    let mut bytes = Vec::with_capacity(total_len);
    for path in paths {
        bytes.extend_from_slice(path.as_bytes());
        bytes.push(0);
    }
    bytes
}

/// RAII 临时 NUL 分隔路径文件，采用仅属主可读写（Unix `0600`）的随机文件并在 Drop 时自动清理。
struct TempPathspecFile {
    path: TempPath,
}

impl TempPathspecFile {
    fn create(content: &[u8], operation: &'static str, target: &str) -> Result<Self, CoreError> {
        let mut file = tempfile::Builder::new()
            .prefix("yug-git-pathspecs-")
            .suffix(".nul")
            .tempfile()
            .map_err(|error| {
                CoreError::new(
                    ErrorKind::GitCommandFailed,
                    operation,
                    target,
                    format!("创建临时提交路径列表文件失败：{error}"),
                    "检查系统临时目录可用空间和权限后重试",
                )
            })?;
        file.write_all(content)
            .and_then(|()| file.flush())
            .map_err(|error| {
                CoreError::new(
                    ErrorKind::GitCommandFailed,
                    operation,
                    target,
                    format!("写入临时提交路径列表文件失败：{error}"),
                    "检查系统临时目录可用空间和权限后重试",
                )
            })?;
        Ok(Self {
            path: file.into_temp_path(),
        })
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn temp_pathspec_file_writes_nul_content_and_cleans_up_on_drop() {
        let paths = vec!["a.txt".to_owned(), "dir/中文 [1].txt".to_owned()];
        let encoded = encode_nul_paths(&paths);
        let temp_path = {
            let file = TempPathspecFile::create(&encoded, "测试", "repo").expect("create temp");
            let second = TempPathspecFile::create(&encoded, "测试", "repo").expect("create second");
            let path = file.path().to_path_buf();
            assert_ne!(path, second.path());
            assert!(path.exists(), "temp pathspec file must exist while alive");
            assert_eq!(std::fs::read(&path).expect("read temp"), encoded);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
                assert_eq!(mode, 0o600, "temp pathspec file must be owner-only 0600");
            }
            path
        };
        assert!(
            !temp_path.exists(),
            "temp pathspec file must be removed when dropped"
        );
    }
}
