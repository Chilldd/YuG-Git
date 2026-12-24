use super::*;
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
        Some(v) if v.eq_ignore_ascii_case("input") => Some(true),
        Some(v) => parse_git_bool(v),
    }
}

fn parse_git_bool(value: &str) -> Option<bool> {
    match value.to_ascii_lowercase().as_str() {
        "true" | "yes" | "on" | "1" => Some(true),
        "false" | "no" | "off" | "0" => Some(false),
        _ => None,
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
    last_value.map_or(Some(cfg!(unix)), parse_git_bool)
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

#[cfg(test)]
mod tests {
    use super::*;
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
        assert_eq!(
            parse_core_filemode_from_var_list(b"core.filemode=true\n"),
            Some(true)
        );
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
            parse_core_autocrlf_enabled_from_var_list(b"core.autocrlf=true\ncore.autocrlf=false\n"),
            Some(false)
        );
        assert_eq!(
            parse_core_autocrlf_enabled_from_var_list(b"core.autocrlf=unknown\n"),
            None
        );
    }
}
