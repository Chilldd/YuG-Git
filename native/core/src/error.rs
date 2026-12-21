use std::fmt;

/// 预期错误的分类。
///
/// 调用方应按分类展示原因和下一步，并保留兜底分支。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum ErrorKind {
    /// 找不到或无法启动本机 Git。
    GitUnavailable,
    /// 目录已失效、不是仓库或不再对应原来的工作树。
    RepositoryUnavailable,
    /// 目标是没有工作目录的裸仓库。
    BareRepositoryUnsupported,
    /// 仓库列表中不存在指定的工作树。
    RepositoryNotRegistered,
    /// 重新定位后的工作树根目录已被另一个条目占用。
    RepositoryPathConflict,
    /// 请求中的文件路径不在当前工作树状态清单中，或不是可读取的文件。
    InvalidRequest,
    /// Git 命令正常启动但以失败状态退出。
    GitCommandFailed,
    /// Git 输出不符合当前命令约定的机器格式。
    InvalidGitOutput,
    /// 当前分支、HEAD、工作树状态或所选文件版本与提交预览不一致。
    VersionChanged,
    /// 同一工作树已有另一个提交请求正在执行。
    CommitInProgress,
    /// Git 锁文件被其他操作占用，未执行提交写入。
    GitLocked,
    /// 提交被 Git 钩子拒绝（保留分类；当前不根据提交退出码单独推断）。
    HookRejected,
    /// 找不到或无法确定 Git 提交身份。
    MissingIdentity,
    /// 无法确定提交是否已创建，需要重新读取历史和暂存区核对。
    CommitResultUnknown,
    /// 本机设置文件无法读取或解析。
    SettingsReadFailed,
    /// 本机设置文件无法写入或替换。
    SettingsWriteFailed,
    /// 目标本地分支包含尚未合并的提交，普通删除被拒绝。
    BranchNotMerged,
    /// 非强制移除工作树时检测到未提交改动或未跟踪文件。
    WorktreeDirty,
    /// 目标工作树处于锁定状态，拒绝移除。
    WorktreeLocked,
    /// 切换分支、合并或拉取因本地未提交改动或未跟踪文件将被覆盖而受阻。
    LocalChangesBlocked,
}

/// 核心库对外返回的错误，包含操作、目标、原因和下一步建议。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CoreError {
    kind: ErrorKind,
    details: Box<ErrorDetails>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ErrorDetails {
    operation: String,
    target: String,
    reason: String,
    next_step: String,
    diagnostics: Option<String>,
    paths: Vec<String>,
}

impl CoreError {
    pub(crate) fn new(
        kind: ErrorKind,
        operation: impl Into<String>,
        target: impl Into<String>,
        reason: impl Into<String>,
        next_step: impl Into<String>,
    ) -> Self {
        Self {
            kind,
            details: Box::new(ErrorDetails {
                operation: operation.into(),
                target: target.into(),
                reason: reason.into(),
                next_step: next_step.into(),
                diagnostics: None,
                paths: Vec::new(),
            }),
        }
    }

    pub(crate) fn with_stderr(mut self, stderr: &[u8]) -> Self {
        if let Some(text) = sanitize_diagnostics(stderr) {
            self.details.diagnostics = Some(text);
        }
        self
    }

    pub(crate) fn with_paths(mut self, paths: Vec<String>) -> Self {
        self.details.paths = paths;
        self
    }

    pub(crate) fn extend_paths(mut self, paths: impl IntoIterator<Item = String>) -> Self {
        for path in paths {
            if !self.details.paths.contains(&path) {
                self.details.paths.push(path);
            }
        }
        self
    }

    pub fn kind(&self) -> ErrorKind {
        self.kind
    }

    pub fn operation(&self) -> &str {
        &self.details.operation
    }

    pub fn target(&self) -> &str {
        &self.details.target
    }

    pub fn reason(&self) -> &str {
        &self.details.reason
    }

    pub fn next_step(&self) -> &str {
        &self.details.next_step
    }

    /// 脱敏并截断后的 Git 标准错误输出，仅用于界面折叠展示。
    pub fn diagnostics(&self) -> Option<&str> {
        self.details.diagnostics.as_deref()
    }

    /// 与错误相关的 Git 相对路径：版本变化时受影响的路径，或失败后保留的路径。
    pub fn affected_paths(&self) -> &[String] {
        &self.details.paths
    }
}

impl fmt::Display for CoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "{}（{}）：{}；下一步：{}",
            self.details.operation,
            self.details.target,
            self.details.reason,
            self.details.next_step
        )?;
        if !self.details.paths.is_empty() {
            write!(f, "；相关路径：{}", self.details.paths.join("、"))?;
        }
        Ok(())
    }
}

impl std::error::Error for CoreError {}

fn sanitize_diagnostics(stderr: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(stderr);
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let redacted = redact_sensitive_text(trimmed);
    const LIMIT: usize = 2000;
    if redacted.chars().count() <= LIMIT {
        return Some(redacted);
    }
    let mut shortened: String = redacted.chars().take(LIMIT).collect();
    shortened.push('…');
    Some(shortened)
}

fn redact_sensitive_text(input: &str) -> String {
    let urls_redacted = redact_urls(input);
    redact_auth_headers_and_tokens(&urls_redacted)
}

fn redact_urls(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0usize;

    while let Some(rel_sep) = input[cursor..].find("://") {
        let sep_pos = cursor + rel_sep;
        if !has_valid_url_scheme(&input[cursor..sep_pos]) {
            let next = sep_pos + 3;
            out.push_str(&input[cursor..next]);
            cursor = next;
            continue;
        }

        let after_scheme = sep_pos + 3;
        out.push_str(&input[cursor..after_scheme]);

        let url_end = after_scheme
            + input[after_scheme..]
                .find(is_url_terminator)
                .unwrap_or(input.len() - after_scheme);
        let url_rest = &input[after_scheme..url_end];
        redact_url_body(url_rest, &mut out);
        cursor = url_end;
    }

    out.push_str(&input[cursor..]);
    out
}

fn has_valid_url_scheme(prefix: &str) -> bool {
    let bytes = prefix.as_bytes();
    let mut start = bytes.len();
    while start > 0 {
        let b = bytes[start - 1];
        if b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.') {
            start -= 1;
        } else {
            break;
        }
    }
    start < bytes.len() && bytes[start].is_ascii_alphabetic()
}

fn is_url_terminator(ch: char) -> bool {
    ch.is_whitespace() || matches!(ch, '\'' | '"' | '`' | '<' | '>' | ')' | ']' | '\0')
}

fn redact_url_body(body: &str, out: &mut String) {
    let auth_end = body.find(['/', '?', '#']).unwrap_or(body.len());
    let authority = &body[..auth_end];
    if let Some(last_at) = authority.rfind('@') {
        out.push_str("***@");
        out.push_str(&authority[last_at + 1..]);
    } else {
        out.push_str(authority);
    }

    let rest = &body[auth_end..];
    let Some(q_pos) = rest.find('?') else {
        out.push_str(rest);
        return;
    };
    let frag_pos = rest.find('#').unwrap_or(rest.len());
    if q_pos >= frag_pos {
        out.push_str(rest);
        return;
    }

    out.push_str(&rest[..=q_pos]);
    let query = &rest[q_pos + 1..frag_pos];
    for (idx, param) in query.split('&').enumerate() {
        if idx > 0 {
            out.push('&');
        }
        if let Some((key, value)) = param.split_once('=') {
            if is_sensitive_query_key(key) && !value.is_empty() {
                out.push_str(key);
                out.push_str("=***");
            } else {
                out.push_str(param);
            }
        } else {
            out.push_str(param);
        }
    }
    out.push_str(&rest[frag_pos..]);
}

fn is_sensitive_query_key(key: &str) -> bool {
    let lower = key.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "token"
            | "access_token"
            | "auth_token"
            | "id_token"
            | "refresh_token"
            | "private_token"
            | "oauth_token"
            | "api_key"
            | "apikey"
            | "key"
            | "secret"
            | "password"
            | "passwd"
            | "pwd"
            | "auth"
            | "sig"
            | "signature"
            | "credential"
            | "session"
            | "jwt"
            | "x-amz-signature"
            | "x-amz-security-token"
            | "x-amz-credential"
    ) || lower.ends_with("_token")
        || lower.ends_with("-token")
        || lower.ends_with("_secret")
        || lower.ends_with("-secret")
        || lower.ends_with("_key")
        || lower.ends_with("-key")
        || lower.ends_with("_password")
        || lower.ends_with("-password")
        || lower.ends_with("_passwd")
        || lower.ends_with("-passwd")
        || lower.ends_with("_credential")
        || lower.ends_with("-credential")
}

fn redact_auth_headers_and_tokens(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for chunk in input.split_inclusive('\n') {
        let (line, ending) = if let Some(stripped) = chunk.strip_suffix("\r\n") {
            (stripped, "\r\n")
        } else if let Some(stripped) = chunk.strip_suffix('\n') {
            (stripped, "\n")
        } else {
            (chunk, "")
        };
        let redacted_line = redact_header_line(line);
        let redacted_line = redact_bearer_tokens(&redacted_line);
        out.push_str(&redacted_line);
        out.push_str(ending);
    }
    out
}

fn redact_header_line(line: &str) -> String {
    const AUTH_SCHEME_HEADERS: &[&str] = &["authorization", "proxy-authorization"];
    const OPAQUE_HEADERS: &[&str] = &[
        "private-token",
        "x-api-key",
        "x-auth-token",
        "x-access-token",
        "x-gitlab-token",
        "x-github-token",
        "cookie",
        "set-cookie",
    ];

    let lower = line.to_ascii_lowercase();
    for header in AUTH_SCHEME_HEADERS {
        if let Some(colon_pos) = find_header_colon(&lower, header) {
            return mask_auth_header_value(line, colon_pos);
        }
    }
    for header in OPAQUE_HEADERS {
        if let Some(colon_pos) = find_header_colon(&lower, header) {
            return mask_opaque_header_value(line, colon_pos);
        }
    }
    line.to_owned()
}

fn find_header_colon(lower_line: &str, header: &str) -> Option<usize> {
    let needle = format!("{header}:");
    let mut search_from = 0usize;
    while let Some(rel) = lower_line[search_from..].find(&needle) {
        let pos = search_from + rel;
        let boundary_ok = if pos == 0 {
            true
        } else {
            let prev = lower_line.as_bytes()[pos - 1];
            prev.is_ascii_whitespace() || matches!(prev, b'=' | b'\'' | b'"' | b'>' | b'<')
        };
        if boundary_ok {
            return Some(pos + header.len());
        }
        search_from = pos + 1;
    }
    None
}

fn mask_auth_header_value(line: &str, colon_pos: usize) -> String {
    let prefix = &line[..=colon_pos];
    let after_colon = &line[colon_pos + 1..];
    let ws_len = after_colon
        .bytes()
        .take_while(|b| *b == b' ' || *b == b'\t')
        .count();
    let ws = &after_colon[..ws_len];
    let value = &after_colon[ws_len..];
    if value.trim().is_empty() {
        return line.to_owned();
    }
    let trailing_quote = value
        .chars()
        .last()
        .filter(|ch| matches!(ch, '\'' | '"'))
        .map(|ch| ch.to_string())
        .unwrap_or_default();

    const SCHEMES: &[&str] = &[
        "bearer",
        "basic",
        "token",
        "digest",
        "oauth",
        "negotiate",
        "aws4-hmac-sha256",
    ];
    let lower_val = value.to_ascii_lowercase();
    for scheme in SCHEMES {
        if lower_val.starts_with(scheme)
            && value
                .as_bytes()
                .get(scheme.len())
                .is_some_and(|b| *b == b' ' || *b == b'\t')
        {
            let original_scheme = &value[..scheme.len()];
            return format!("{prefix}{ws}{original_scheme} ***{trailing_quote}");
        }
    }
    format!("{prefix}{ws}***{trailing_quote}")
}

fn mask_opaque_header_value(line: &str, colon_pos: usize) -> String {
    let prefix = &line[..=colon_pos];
    let after_colon = &line[colon_pos + 1..];
    let ws_len = after_colon
        .bytes()
        .take_while(|b| *b == b' ' || *b == b'\t')
        .count();
    let ws = &after_colon[..ws_len];
    let value = &after_colon[ws_len..];
    if value.trim().is_empty() {
        return line.to_owned();
    }
    let trailing_quote = value
        .chars()
        .last()
        .filter(|ch| matches!(ch, '\'' | '"'))
        .map(|ch| ch.to_string())
        .unwrap_or_default();
    format!("{prefix}{ws}***{trailing_quote}")
}

fn redact_bearer_tokens(line: &str) -> String {
    let lower = line.to_ascii_lowercase();
    let needle = "bearer ";
    let mut out = String::with_capacity(line.len());
    let mut cursor = 0usize;

    while let Some(rel) = lower[cursor..].find(needle) {
        let pos = cursor + rel;
        let boundary_ok = pos == 0
            || !lower.as_bytes()[pos - 1].is_ascii_alphanumeric()
                && lower.as_bytes()[pos - 1] != b'_';
        let token_start = pos + needle.len();
        if !boundary_ok {
            out.push_str(&line[cursor..token_start]);
            cursor = token_start;
            continue;
        }
        let token_end = token_start
            + line[token_start..]
                .find(|ch: char| ch.is_whitespace() || matches!(ch, '\'' | '"' | ';' | ',' | ')'))
                .unwrap_or(line.len() - token_start);
        let token = &line[token_start..token_end];
        out.push_str(&line[cursor..token_start]);
        if !token.is_empty() && token != "***" {
            out.push_str("***");
        } else {
            out.push_str(token);
        }
        cursor = token_end;
    }

    out.push_str(&line[cursor..]);
    out
}

#[cfg(test)]
mod tests {
    use super::sanitize_diagnostics;

    #[test]
    fn redacts_single_token_and_userpass_urls_in_git_stderr() {
        let stderr = b"fatal: Authentication failed for 'https://ghp_secretToken123@127.0.0.1:8443/org/repo.git/'\n";
        let sanitized = sanitize_diagnostics(stderr).expect("sanitized");
        assert_eq!(
            sanitized,
            "fatal: Authentication failed for 'https://***@127.0.0.1:8443/org/repo.git/'"
        );

        let userpass = b"fatal: unable to access 'https://alice:p@ss:word@github.com/org/repo.git/': 403\n";
        let sanitized = sanitize_diagnostics(userpass).expect("sanitized");
        assert_eq!(
            sanitized,
            "fatal: unable to access 'https://***@github.com/org/repo.git/': 403"
        );
    }

    #[test]
    fn redacts_sensitive_query_params_and_auth_headers_before_truncation() {
        let query = b"remote: https://example.com/repo.git?private_token=glpat-secret99&branch=main&api_key=k123#frag\n";
        let sanitized = sanitize_diagnostics(query).expect("sanitized");
        assert_eq!(
            sanitized,
            "remote: https://example.com/repo.git?private_token=***&branch=main&api_key=***#frag"
        );

        let headers = b"> Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig\n\
            > Proxy-Authorization: Basic dXNlcjpwYXNz\n\
            > Private-Token: glpat-123456\n\
            error: extraHeader='Authorization: token ghp_abc123'\n";
        let sanitized = sanitize_diagnostics(headers).expect("sanitized");
        assert!(!sanitized.contains("eyJhbGciOiJIUzI1NiJ9"));
        assert!(!sanitized.contains("dXNlcjpwYXNz"));
        assert!(!sanitized.contains("glpat-123456"));
        assert!(!sanitized.contains("ghp_abc123"));
        assert!(sanitized.contains("Authorization: Bearer ***"));
        assert!(sanitized.contains("Proxy-Authorization: Basic ***"));
        assert!(sanitized.contains("Private-Token: ***"));

        // 凭据跨越 2000 字符截断边界时也必须先完成脱敏，不能泄露明文前缀。
        let pad = "x".repeat(1985);
        let boundary = format!("{pad} https://ghp_boundary_secret_1234567890@github.com/org/r.git");
        let sanitized = sanitize_diagnostics(boundary.as_bytes()).expect("sanitized");
        assert!(!sanitized.contains("ghp_boundary"));
        assert!(sanitized.contains("https://***@"));
        assert!(sanitized.ends_with('…'));
    }

    #[test]
    fn preserves_non_sensitive_git_diagnostics() {
        let normal = b"fatal: unable to access 'https://github.com/org/repo.git/': Could not resolve host: github.com\n";
        let sanitized = sanitize_diagnostics(normal).expect("sanitized");
        assert_eq!(
            sanitized,
            "fatal: unable to access 'https://github.com/org/repo.git/': Could not resolve host: github.com"
        );
    }
}
