use std::{fs, path::Path};
use crate::{error::{CoreError, ErrorKind}, paths::canonicalize_existing};
use super::{execute, GitCli};

const OP: &str = "克隆仓库";
fn invalid(target: &str, reason: &str) -> CoreError {
    CoreError::new(ErrorKind::InvalidRequest, OP, target, reason, "检查远端地址和目标目录")
}

/// 仅允许 HTTPS、SSH 和 Git 常见 SSH 简写；不接受自定义 remote helper 或 URL 内嵌凭据。
fn valid_remote(remote: &str) -> bool {
    if remote.is_empty() || remote.starts_with('-') || remote.chars().any(|c| c.is_control() || c.is_whitespace()) { return false; }
    if let Some(rest) = remote.strip_prefix("https://") {
        return rest.split_once('/').is_some_and(|(host, path)| !host.is_empty() && !host.contains('@') && !path.is_empty()) && !remote.contains('?') && !remote.contains('#');
    }
    if let Some(rest) = remote.strip_prefix("ssh://") {
        return rest.split_once('/').is_some_and(|(host, path)| !host.is_empty() && !host.contains("::") && !host.contains(':') && !path.is_empty());
    }
    remote.split_once(':').is_some_and(|(host, path)| host.split_once('@').is_some_and(|(user, machine)| !user.is_empty() && !machine.is_empty() && !machine.starts_with('-') && host.chars().all(|c| c.is_ascii_alphanumeric() || "@._-".contains(c))) && !path.is_empty() && !path.starts_with(':'))
}

pub(crate) fn clone_repository(git: &GitCli, remote: &str, destination: &str) -> Result<(), CoreError> {
    if !valid_remote(remote) { return Err(invalid(destination, "只支持 HTTPS 或 SSH 仓库地址，请勿在 URL 中嵌入凭据")); }
    let path = Path::new(destination);
    if !path.is_absolute() || path.file_name().is_none() { return Err(invalid(destination, "请选择新目录的绝对路径")); }
    let parent = path.parent().ok_or_else(|| invalid(destination, "缺少父目录"))?;
    let parent = canonicalize_existing(parent).map_err(|_| invalid(destination, "父目录不存在或不可访问"))?;
    if !parent.is_dir() { return Err(invalid(destination, "父路径不是目录")); }
    let dest = parent.join(path.file_name().unwrap());
    if dest.components().any(|c| c.as_os_str().to_string_lossy().eq_ignore_ascii_case(".git")) { return Err(invalid(destination, "不能克隆到 Git 元数据目录")); }
    match fs::symlink_metadata(&dest) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {},
        _ => return Err(invalid(destination, "目标目录必须尚不存在")),
    }
    let dest = dest.to_str().ok_or_else(|| invalid(destination, "目标路径无法表示为文本"))?;
    let output = execute(git, &parent, &["-c", "protocol.allow=never", "-c", "protocol.https.allow=always", "-c", "protocol.ssh.allow=always", "clone", "--no-recurse-submodules", "--", remote, dest], OP, destination)?;
    if !output.success {
        // 不回显可能由认证服务返回的凭据；提供常见错误分类。
        let stderr = String::from_utf8_lossy(&output.stderr).to_lowercase();
        let reason = if stderr.contains("authentication") || stderr.contains("permission denied") || stderr.contains("could not read username") {
            "远端认证失败或没有访问权限"
        } else if stderr.contains("could not resolve") || stderr.contains("failed to connect") || stderr.contains("connection timed out") {
            "无法连接远端仓库"
        } else if stderr.contains("repository not found") || stderr.contains("not found") {
            "远端仓库不存在或不可访问"
        } else { "Git 克隆失败" };
        return Err(CoreError::new(ErrorKind::GitCommandFailed, OP, destination, reason, "检查网络、远端访问权限及目标目录；不要直接覆盖已有文件"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::valid_remote;
    #[test]
    fn permits_only_expected_remote_forms() {
        for url in ["https://github.com/a/b.git", "ssh://git@github.com/a/b.git", "git@github.com:a/b.git"] { assert!(valid_remote(url), "{url}"); }
        for url in ["ext::sh -c test", "--upload-pack=x", "file:///tmp/x", "https://token@host/a", "https://host/a?token=x", "git@-host:repo", "/tmp/repo"] { assert!(!valid_remote(url), "{url}"); }
    }
}
