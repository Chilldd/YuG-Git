use std::io::Write;
use std::path::Path;

use tempfile::TempPath;

use crate::error::{CoreError, ErrorKind};

use super::executor::GitCli;
use super::{
    execute, execute_with_env, execute_with_env_and_input, execute_with_input, CommandOutput,
};

/// 读取仓库的 `core.filemode` 配置；未显式设置时按 Git 默认语义回退（Unix 为 `true`，其他平台为 `false`）。
pub(crate) fn read_core_filemode(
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
            "--bool",
            "--get",
            "core.filemode",
        ],
        operation,
        &target,
    )?;
    if output.success {
        return Ok(String::from_utf8_lossy(&output.stdout).trim() == "true");
    }
    if output.exit_code == Some(1) {
        return Ok(cfg!(unix));
    }
    Err(CoreError::new(
        ErrorKind::GitCommandFailed,
        operation,
        target,
        format!(
            "读取仓库 core.filemode 配置失败（{}）",
            output.exit_description()
        ),
        "确认仓库配置正常后重试",
    )
    .with_stderr(&output.stderr))
}

pub(crate) struct CommitEnvInfo {
    pub core_filemode: bool,
    pub core_autocrlf_enabled: Option<bool>,
    pub has_strict_identity: bool,
}

/// 读取仓库的 `core.autocrlf` 配置是否启用自动换行转换（`true` 或 `input`）。
pub(crate) fn read_core_autocrlf_enabled(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<bool, CoreError> {
    let target = root.display().to_string();
    let output = execute(
        git,
        root,
        &["--no-optional-locks", "config", "--get", "core.autocrlf"],
        operation,
        &target,
    )?;
    if output.success {
        let raw = String::from_utf8_lossy(&output.stdout);
        return Ok(parse_autocrlf_value(Some(raw.trim())).unwrap_or(true));
    }
    if output.exit_code == Some(1) {
        return Ok(false);
    }
    Err(CoreError::new(
        ErrorKind::GitCommandFailed,
        operation,
        target,
        format!(
            "读取仓库 core.autocrlf 配置失败（{}）",
            output.exit_description()
        ),
        "确认仓库配置正常后重试",
    )
    .with_stderr(&output.stderr))
}

/// 单次执行 `git var -l` 同时读取 `core.filemode`、`core.autocrlf` 与严格身份信息，避免提交阶段重复启动子进程。
pub(crate) fn read_commit_env(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<CommitEnvInfo, CoreError> {
    let target = root.display().to_string();
    let output = execute(
        git,
        root,
        &["--no-optional-locks", "var", "-l"],
        operation,
        &target,
    )?;
    if output.success {
        let core_filemode = match parse_core_filemode_from_var_list(&output.stdout) {
            Some(value) => value,
            None => read_core_filemode(git, root, operation)?,
        };
        return Ok(CommitEnvInfo {
            core_filemode,
            core_autocrlf_enabled: parse_core_autocrlf_enabled_from_var_list(&output.stdout),
            has_strict_identity: has_strict_identity_in_var_list(&output.stdout),
        });
    }
    Ok(CommitEnvInfo {
        core_filemode: read_core_filemode(git, root, operation)?,
        core_autocrlf_enabled: None,
        has_strict_identity: false,
    })
}

fn parse_core_autocrlf_enabled_from_var_list(stdout: &[u8]) -> Option<bool> {
    let text = std::str::from_utf8(stdout).ok()?;
    let mut last_value: Option<&str> = None;
    for raw_line in text.lines() {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if let Some(value) = line.strip_prefix("core.autocrlf=") {
            last_value = Some(value.trim());
        }
    }
    parse_autocrlf_value(last_value)
}

pub(crate) fn parse_autocrlf_value(value: Option<&str>) -> Option<bool> {
    match value {
        None => Some(false),
        Some(v)
            if v.eq_ignore_ascii_case("true")
                || v.eq_ignore_ascii_case("yes")
                || v.eq_ignore_ascii_case("on")
                || v == "1"
                || v.eq_ignore_ascii_case("input") =>
        {
            Some(true)
        }
        Some(v)
            if v.eq_ignore_ascii_case("false")
                || v.eq_ignore_ascii_case("no")
                || v.eq_ignore_ascii_case("off")
                || v == "0" =>
        {
            Some(false)
        }
        Some(_) => None,
    }
}

fn parse_core_filemode_from_var_list(stdout: &[u8]) -> Option<bool> {
    let text = std::str::from_utf8(stdout).ok()?;
    let mut last_value: Option<&str> = None;
    for raw_line in text.lines() {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if let Some(value) = line.strip_prefix("core.filemode=") {
            last_value = Some(value.trim());
        }
    }
    match last_value {
        None => Some(cfg!(unix)),
        Some(v) if v.eq_ignore_ascii_case("true") || v.eq_ignore_ascii_case("yes") || v.eq_ignore_ascii_case("on") || v == "1" => Some(true),
        Some(v) if v.eq_ignore_ascii_case("false") || v.eq_ignore_ascii_case("no") || v.eq_ignore_ascii_case("off") || v == "0" => Some(false),
        Some(_) => None,
    }
}

pub(crate) fn ensure_identity(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<(), CoreError> {
    let target = root.display().to_string();
    let output = execute(
        git,
        root,
        &["--no-optional-locks", "var", "-l"],
        operation,
        &target,
    )?;
    if output.success && has_strict_identity_in_var_list(&output.stdout) {
        return Ok(());
    }
    ensure_identity_strict_fallback(git, root, operation, &target)
}

pub(crate) fn ensure_identity_strict(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
) -> Result<(), CoreError> {
    let target = root.display().to_string();
    ensure_identity_strict_fallback(git, root, operation, &target)
}

fn ensure_identity_strict_fallback(
    git: &GitCli,
    root: &Path,
    operation: &'static str,
    target: &str,
) -> Result<(), CoreError> {
    for variable in ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"] {
        let output = execute(
            git,
            root,
            &["--no-optional-locks", "var", variable],
            operation,
            target,
        )?;
        if !output.success {
            return Err(CoreError::new(
                ErrorKind::MissingIdentity,
                operation,
                target,
                "缺少 Git 提交身份，无法确定作者或提交者（user.name / user.email）",
                "在仓库或本机 Git 配置中设置 user.name 和 user.email 后重新生成预览并提交",
            )
            .with_stderr(&output.stderr));
        }
    }
    Ok(())
}

/// 仅当 `git var -l` 明确同时给出非空 `user.name`、`user.email` 以及非空 author/committer ident 时
/// 走单子进程快速路径；其余情况（缺失配置、仅环境变量、可疑空白或特殊字符）统一回退严格校验。
fn has_strict_identity_in_var_list(stdout: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(stdout) else {
        return false;
    };
    let mut user_name: Option<&str> = None;
    let mut user_email: Option<&str> = None;
    let mut author_ident: Option<&str> = None;
    let mut committer_ident: Option<&str> = None;

    for raw_line in text.lines() {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if let Some(value) = line.strip_prefix("user.name=") {
            user_name = Some(value);
        } else if let Some(value) = line.strip_prefix("user.email=") {
            user_email = Some(value);
        } else if let Some(value) = line.strip_prefix("GIT_AUTHOR_IDENT=") {
            author_ident = Some(value);
        } else if let Some(value) = line.strip_prefix("GIT_COMMITTER_IDENT=") {
            committer_ident = Some(value);
        }
    }

    user_name.is_some_and(is_valid_ident_part)
        && user_email.is_some_and(is_valid_ident_part)
        && author_ident.is_some_and(ident_has_non_empty_name_and_email)
        && committer_ident.is_some_and(ident_has_non_empty_name_and_email)
}

fn is_valid_ident_part(value: &str) -> bool {
    let trimmed = value.trim();
    !trimmed.is_empty() && !trimmed.contains('<') && !trimmed.contains('>')
}

fn ident_has_non_empty_name_and_email(value: &str) -> bool {
    let Some(lt) = value.find('<') else {
        return false;
    };
    let Some(gt_rel) = value[lt + 1..].find('>') else {
        return false;
    };
    let name = value[..lt].trim();
    let email = value[lt + 1..lt + 1 + gt_rel].trim();
    !name.is_empty() && !email.is_empty() && !email.chars().any(char::is_whitespace)
}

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

    #[test]
    fn var_list_identity_fast_path_requires_explicit_non_empty_user_and_idents() {
        let valid = b"user.name=Alice\nuser.email=alice@example.com\n\
            GIT_COMMITTER_IDENT=Alice <alice@example.com> 1700000000 +0800\n\
            GIT_AUTHOR_IDENT=Alice <alice@example.com> 1700000000 +0800\n";
        assert!(has_strict_identity_in_var_list(valid));

        let overridden_empty = b"user.name=Alice\nuser.email=alice@example.com\n\
            user.email=\n\
            GIT_COMMITTER_IDENT=Alice <> 1700000000 +0800\n\
            GIT_AUTHOR_IDENT=Alice <> 1700000000 +0800\n";
        assert!(!has_strict_identity_in_var_list(overridden_empty));

        let missing_config = b"GIT_COMMITTER_IDENT=Alice <alice@example.com> 1700000000 +0800\n\
            GIT_AUTHOR_IDENT=Alice <alice@example.com> 1700000000 +0800\n";
        assert!(!has_strict_identity_in_var_list(missing_config));

        let empty_author_email = b"user.name=Alice\nuser.email=alice@example.com\n\
            GIT_COMMITTER_IDENT=Alice <alice@example.com> 1700000000 +0800\n\
            GIT_AUTHOR_IDENT=Alice <> 1700000000 +0800\n";
        assert!(!has_strict_identity_in_var_list(empty_author_email));
    }

    #[test]
    fn parses_core_filemode_from_var_list_with_last_value_wins() {
        assert_eq!(parse_core_filemode_from_var_list(b"core.filemode=true\n"), Some(true));
        assert_eq!(
            parse_core_filemode_from_var_list(b"core.filemode=true\ncore.filemode=false\n"),
            Some(false)
        );
        assert_eq!(
            parse_core_filemode_from_var_list(b"core.filemode=1\n"),
            Some(true)
        );
        assert_eq!(
            parse_core_filemode_from_var_list(b"core.filemode=0\n"),
            Some(false)
        );
        assert_eq!(
            parse_core_filemode_from_var_list(b"core.filemode=maybe\n"),
            None
        );
        assert_eq!(
            parse_core_filemode_from_var_list(b"user.name=Alice\n"),
            Some(cfg!(unix))
        );
    }

    #[test]
    fn parses_core_autocrlf_from_var_list_with_last_value_wins() {
        assert_eq!(
            parse_core_autocrlf_enabled_from_var_list(b"user.name=Alice\n"),
            Some(false)
        );
        assert_eq!(
            parse_core_autocrlf_enabled_from_var_list(b"core.autocrlf=true\n"),
            Some(true)
        );
        assert_eq!(
            parse_core_autocrlf_enabled_from_var_list(b"core.autocrlf=input\n"),
            Some(true)
        );
        assert_eq!(
            parse_core_autocrlf_enabled_from_var_list(
                b"core.autocrlf=true\ncore.autocrlf=false\n"
            ),
            Some(false)
        );
        assert_eq!(
            parse_core_autocrlf_enabled_from_var_list(b"core.autocrlf=unknown\n"),
            None
        );
    }
}
