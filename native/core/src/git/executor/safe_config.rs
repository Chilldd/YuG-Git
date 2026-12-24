use std::collections::{BTreeSet, HashSet};
use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// 每次调用 Git 子进程时静态注入的安全 `-c` 参数，阻断仓库级 `.git/config` 中常见的命令执行入口。
///
/// `core.hooksPath` 由动态安全扫描层始终显式注入（未配置受信任全局 hooks 目录时固定为系统空设备，
/// 以同时阻断默认 `.git/hooks` 脚本与仓库级 `core.hooksPath`）；`credential.helper`、`core.sshCommand`
/// 与 `gpg.*` 仅在仓库本地配置显式定义时覆盖，以保留用户全局安全配置。
pub(super) const STATIC_SAFE_GIT_CONFIG_ARGS: &[&str] = &[
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.pager=",
    "-c",
    "core.askPass=",
    "-c",
    "core.gitProxy=",
    "-c",
    "core.alternateRefsCommand=",
    "-c",
    "diff.external=",
    "-c",
    "core.editor=",
    "-c",
    "protocol.ext.allow=never",
];

#[cfg(windows)]
const NULL_HOOKS_PATH: &str = "NUL";
#[cfg(not(windows))]
const NULL_HOOKS_PATH: &str = "/dev/null";

const MAX_ANCESTOR_SEARCH_DEPTH: usize = 64;
const MAX_INCLUDE_DEPTH: usize = 16;
const MAX_CONFIG_FILE_BYTES: u64 = 1024 * 1024;
const MAX_GITDIR_POINTER_BYTES: u64 = 64 * 1024;
const MAX_CACHED_WORKTREES: usize = 64;

type LocalOverrideArgs = Arc<Vec<(String, String)>>;

#[derive(Debug, Clone)]
pub(super) struct SafeConfigError {
    pub path: PathBuf,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct EnvConfigContext {
    home: Option<OsString>,
    git_config_global: Option<OsString>,
    xdg_config_home: Option<OsString>,
}

impl EnvConfigContext {
    pub(super) fn resolve(cli_env: &[(OsString, OsString)], extra_env: &[(&str, &str)]) -> Self {
        let lookup = |name: &str| -> Option<OsString> {
            if let Some((_, value)) = extra_env.iter().rev().find(|(k, _)| *k == name) {
                return Some(OsString::from(value));
            }
            if let Some((_, value)) = cli_env
                .iter()
                .rev()
                .find(|(k, _)| k.as_os_str() == OsStr::new(name))
            {
                return Some(value.clone());
            }
            std::env::var_os(name)
        };
        let home = lookup("HOME").or_else(|| lookup("USERPROFILE"));
        Self {
            home,
            git_config_global: lookup("GIT_CONFIG_GLOBAL"),
            xdg_config_home: lookup("XDG_CONFIG_HOME"),
        }
    }

    #[cfg(test)]
    fn from_process_env() -> Self {
        Self::resolve(&[], &[])
    }
}

mod cache;
use cache::{probe_path, read_probed_file_bounded, ConfigProbes, ReadBoundedOutcome};
pub(super) use cache::{FileMetaStamp, LocalOverrideConfigCache};

#[derive(Default)]
struct LocalDangerousConfig {
    filter_names: BTreeSet<String>,
    diff_drivers: BTreeSet<String>,
    merge_drivers: BTreeSet<String>,
    remote_uploadpack: BTreeSet<String>,
    remote_receivepack: BTreeSet<String>,
    remote_proxy: BTreeSet<String>,
    remote_vcs: BTreeSet<String>,
    credential_subsections: BTreeSet<Option<String>>,
    has_ssh_command: bool,
    has_gpg_program: bool,
    gpg_format_programs: BTreeSet<String>,
    gpg_default_key_commands: BTreeSet<String>,
    last_hooks_path: Option<String>,
}

/// 扫描 `cwd` 所在仓库的本地配置文件（含 `commondir/config`、`config.worktree` 及 `include`/`includeIf`），
/// 生成用于覆盖仓库级危险命令配置的 `(key, value)` 列表。
///
/// 对超限或无法安全读取的仓库本地配置采用 fail-closed 策略直接报错；
/// 同时始终显式注入 `core.hooksPath`（受信任全局绝对路径或系统空设备），阻断 `.git/hooks` 与仓库级 hooks 配置。
fn build_local_override_configs(
    cwd: &Path,
    env_ctx: &EnvConfigContext,
    probes: &mut ConfigProbes,
) -> Result<Vec<(String, String)>, SafeConfigError> {
    let home = env_ctx.home.as_deref();
    let discovered = discover_local_git_dirs(cwd, probes);

    let mut found = LocalDangerousConfig::default();
    let mut repo_boundaries: Vec<PathBuf> = vec![cwd.to_path_buf()];

    if let Some((ref worktree_root, ref git_dir, ref git_common_dir)) = discovered {
        if let Some(root) = worktree_root {
            repo_boundaries.push(root.clone());
        }
        repo_boundaries.push(git_dir.clone());
        repo_boundaries.push(git_common_dir.clone());

        let mut visited = HashSet::new();
        let mut roots = vec![
            git_common_dir.join("config"),
            git_common_dir.join("config.worktree"),
        ];
        if git_dir != git_common_dir {
            roots.push(git_dir.join("config"));
            roots.push(git_dir.join("config.worktree"));
        }

        for config_path in roots {
            scan_config_file(
                &config_path,
                0,
                home,
                true,
                &mut visited,
                &mut found,
                probes,
            )?;
        }
    }

    let trusted_global_hooks = resolve_trusted_global_hooks_path(env_ctx, &repo_boundaries, probes);

    let mut overrides = Vec::new();
    overrides.push((
        "core.hooksPath".to_owned(),
        trusted_global_hooks.unwrap_or_else(|| NULL_HOOKS_PATH.to_owned()),
    ));

    for name in found.filter_names {
        overrides.push((format!("filter.{name}.clean"), String::new()));
        overrides.push((format!("filter.{name}.smudge"), String::new()));
        overrides.push((format!("filter.{name}.process"), String::new()));
        overrides.push((format!("filter.{name}.required"), "false".to_owned()));
    }
    for name in found.diff_drivers {
        overrides.push((format!("diff.{name}.textconv"), String::new()));
        overrides.push((format!("diff.{name}.command"), String::new()));
    }
    for name in found.merge_drivers {
        overrides.push((format!("merge.{name}.driver"), String::new()));
    }
    for name in found.remote_uploadpack {
        overrides.push((
            format!("remote.{name}.uploadpack"),
            "git-upload-pack".to_owned(),
        ));
    }
    for name in found.remote_receivepack {
        overrides.push((
            format!("remote.{name}.receivepack"),
            "git-receive-pack".to_owned(),
        ));
    }
    for name in found.remote_proxy {
        overrides.push((format!("remote.{name}.proxy"), String::new()));
    }
    for name in found.remote_vcs {
        overrides.push((format!("remote.{name}.vcs"), String::new()));
    }
    for sub in found.credential_subsections {
        match sub {
            Some(url) => overrides.push((format!("credential.{url}.helper"), String::new())),
            None => overrides.push(("credential.helper".to_owned(), String::new())),
        }
    }
    if found.has_ssh_command {
        overrides.push(("core.sshCommand".to_owned(), "ssh".to_owned()));
    }
    if found.has_gpg_program {
        overrides.push(("gpg.program".to_owned(), String::new()));
    }
    for format in found.gpg_format_programs {
        overrides.push((format!("gpg.{format}.program"), String::new()));
    }
    for format in found.gpg_default_key_commands {
        overrides.push((format!("gpg.{format}.defaultKeyCommand"), String::new()));
    }
    Ok(overrides)
}

fn resolve_trusted_global_hooks_path(
    env_ctx: &EnvConfigContext,
    repo_boundaries: &[PathBuf],
    probes: &mut ConfigProbes,
) -> Option<String> {
    let home = env_ctx.home.as_deref();
    let mut candidates = Vec::new();
    if let Some(explicit) = env_ctx.git_config_global.as_deref() {
        if explicit.is_empty() {
            return None;
        }
        candidates.push(PathBuf::from(explicit));
    } else {
        if let Some(xdg) = env_ctx.xdg_config_home.as_deref().filter(|v| !v.is_empty()) {
            candidates.push(PathBuf::from(xdg).join("git").join("config"));
        } else if let Some(home_dir) = home {
            candidates.push(
                PathBuf::from(home_dir)
                    .join(".config")
                    .join("git")
                    .join("config"),
            );
        }
        if let Some(home_dir) = home {
            candidates.push(PathBuf::from(home_dir).join(".gitconfig"));
        }
    }

    let mut global_found = LocalDangerousConfig::default();
    let mut visited = HashSet::new();
    for path in candidates {
        // 全局配置扫描失败时保守降级为禁用 hooks，不阻断仓库操作。
        let _ = scan_config_file(
            &path,
            0,
            home,
            false,
            &mut visited,
            &mut global_found,
            probes,
        );
    }

    let raw = global_found.last_hooks_path?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let resolved = if let Some(rest) = trimmed
        .strip_prefix("~/")
        .or_else(|| trimmed.strip_prefix("~\\"))
    {
        PathBuf::from(home?).join(rest)
    } else {
        let p = PathBuf::from(trimmed);
        if !p.is_absolute() {
            // 拒绝相对路径，防止全局相对 hooksPath 解析到不可信仓库目录内。
            return None;
        }
        p
    };
    if !resolved.is_absolute() {
        return None;
    }
    let canonical_hooks = fs::canonicalize(&resolved).ok();
    for boundary in repo_boundaries {
        if path_is_inside_boundary(&resolved, boundary) {
            return None;
        }
        if let (Some(ref ch), Ok(cb)) = (&canonical_hooks, fs::canonicalize(boundary)) {
            if path_is_inside_boundary(ch, &cb) {
                return None;
            }
        }
    }
    Some(resolved.to_string_lossy().into_owned())
}

fn path_is_inside_boundary(candidate: &Path, boundary: &Path) -> bool {
    #[cfg(windows)]
    {
        let c = candidate.to_string_lossy().to_lowercase();
        let b = boundary.to_string_lossy().to_lowercase();
        let c_norm = c.trim_end_matches(['\\', '/']);
        let b_norm = b.trim_end_matches(['\\', '/']);
        if c_norm == b_norm {
            return true;
        }
        c_norm.starts_with(b_norm)
            && matches!(
                c_norm.as_bytes().get(b_norm.len()),
                Some(b'\\') | Some(b'/')
            )
    }
    #[cfg(not(windows))]
    {
        candidate.starts_with(boundary)
    }
}

mod discovery;
use discovery::discover_local_git_dirs;
fn scan_config_file(
    path: &Path,
    depth: usize,
    home: Option<&OsStr>,
    strict: bool,
    visited: &mut HashSet<PathBuf>,
    found: &mut LocalDangerousConfig,
    probes: &mut ConfigProbes,
) -> Result<(), SafeConfigError> {
    let Some(meta) = probe_path(path, probes) else {
        return Ok(());
    };
    if depth > MAX_INCLUDE_DEPTH {
        return if strict {
            Err(SafeConfigError {
                path: path.to_path_buf(),
                reason: format!("include 嵌套层级超过安全上限（{MAX_INCLUDE_DEPTH} 层）"),
            })
        } else {
            Ok(())
        };
    }
    if !meta.is_file() {
        return if strict {
            Err(SafeConfigError {
                path: path.to_path_buf(),
                reason: "配置文件不是普通文件，无法安全扫描".to_owned(),
            })
        } else {
            Ok(())
        };
    }
    if meta.len() > MAX_CONFIG_FILE_BYTES {
        return if strict {
            Err(SafeConfigError {
                path: path.to_path_buf(),
                reason: format!(
                    "配置文件体积超过安全扫描上限（{} 字节 > {} 字节）",
                    meta.len(),
                    MAX_CONFIG_FILE_BYTES
                ),
            })
        } else {
            Ok(())
        };
    }
    let visit_key = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    if !visited.insert(visit_key) {
        return Ok(());
    }
    let bytes = match read_probed_file_bounded(path, MAX_CONFIG_FILE_BYTES, probes) {
        ReadBoundedOutcome::Ok(bytes) => bytes,
        ReadBoundedOutcome::Missing => return Ok(()),
        ReadBoundedOutcome::TooLarge(size) => {
            return if strict {
                Err(SafeConfigError {
                    path: path.to_path_buf(),
                    reason: format!(
                        "配置文件体积超过安全扫描上限（{size} 字节 > {MAX_CONFIG_FILE_BYTES} 字节）"
                    ),
                })
            } else {
                Ok(())
            };
        }
        ReadBoundedOutcome::NotRegularFile => {
            return if strict {
                Err(SafeConfigError {
                    path: path.to_path_buf(),
                    reason: "配置文件不是普通文件，无法安全扫描".to_owned(),
                })
            } else {
                Ok(())
            };
        }
        ReadBoundedOutcome::IoError(error) => {
            return if strict {
                Err(SafeConfigError {
                    path: path.to_path_buf(),
                    reason: format!("读取配置文件失败：{error}"),
                })
            } else {
                Ok(())
            };
        }
    };
    let text = String::from_utf8_lossy(&bytes);
    let includes = parse_config_text(&text, found);
    // 本地风险排查需要覆盖所有条件分支。全局钩子只信任直接声明，
    // 不能把未判断条件的 includeIf 当作当前仓库已启用的配置。
    if !strict {
        return Ok(());
    }

    let base_dir = path.parent().unwrap_or_else(|| Path::new("."));
    for include_raw in includes {
        if let Some(include_path) = resolve_include_path(base_dir, &include_raw, home) {
            scan_config_file(
                &include_path,
                depth + 1,
                home,
                strict,
                visited,
                found,
                probes,
            )?;
        }
    }
    Ok(())
}

fn resolve_include_path(base_dir: &Path, raw: &str, home: Option<&OsStr>) -> Option<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(rest) = trimmed
        .strip_prefix("~/")
        .or_else(|| trimmed.strip_prefix("~\\"))
    {
        return Some(PathBuf::from(home?).join(rest));
    }
    let path = Path::new(trimmed);
    Some(if path.is_absolute() {
        path.to_path_buf()
    } else {
        base_dir.join(path)
    })
}

mod parser;
use parser::parse_config_text;
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn global_hooks_do_not_follow_unmatched_conditional_includes() {
        let dir = tempfile::tempdir().unwrap();
        let global = dir.path().join("global");
        fs::write(
            &global,
            "[includeIf \"onbranch:other\"]\n path = other.cfg\n",
        )
        .unwrap();
        fs::write(
            dir.path().join("other.cfg"),
            "[core]\n hooksPath = ~/other-hooks\n",
        )
        .unwrap();
        let env = EnvConfigContext {
            home: Some(dir.path().as_os_str().to_owned()),
            git_config_global: Some(global.into_os_string()),
            xdg_config_home: None,
        };
        assert_eq!(
            resolve_trusted_global_hooks_path(&env, &[], &mut ConfigProbes::new()),
            None
        );
    }

    #[test]
    fn parses_quoted_legacy_inline_and_included_dangerous_sections() {
        let mut found = LocalDangerousConfig::default();
        let text = "\u{feff}[core][filter \"CaNaRy\"]\n    clean = echo pwned\n    required = true\n[core]\n    fsmonitor = evil-fsmon\n    sshCommand = evil-ssh\n[filter.legacy] clean = echo legacy\n[diff \"bin\"]\n    textconv = echo textconv\n[merge \"custom\"]\n    driver = echo merge\n[remote \"origin\"]\n    uploadpack = evil-upload\n    receivepack = evil-receive\n    proxy = evil-proxy\n    vcs = customvcs\n[gpg]\n    program = evil-gpg\n[gpg \"ssh\"]\n    program = evil-ssh-sign\n    defaultKeyCommand = evil-key-cmd\n[gpg.x509]\n    program = evil-x509\n[credential]\n    helper = !evil-cred\n[credential \"https://example.com\"]\n    helper = !evil-cred-2\n[include]\n    path = extra.gitconfig\n[includeIf \"onbranch:main\"]\n    path = \"branch-extra.gitconfig\"\n";
        let includes = parse_config_text(text, &mut found);
        assert!(found.filter_names.contains("CaNaRy"));
        assert!(found.filter_names.contains("legacy"));
        assert!(found.diff_drivers.contains("bin"));
        assert!(found.merge_drivers.contains("custom"));
        assert!(found.remote_uploadpack.contains("origin"));
        assert!(found.remote_receivepack.contains("origin"));
        assert!(found.remote_proxy.contains("origin"));
        assert!(found.remote_vcs.contains("origin"));
        assert!(found.has_ssh_command);
        assert!(found.has_gpg_program);
        assert!(found.gpg_format_programs.contains("ssh"));
        assert!(found.gpg_format_programs.contains("x509"));
        assert!(found.gpg_default_key_commands.contains("ssh"));
        assert!(found.credential_subsections.contains(&None));
        assert!(found
            .credential_subsections
            .contains(&Some("https://example.com".to_owned())));
        assert_eq!(includes, vec!["extra.gitconfig", "branch-extra.gitconfig"]);
    }

    #[test]
    fn cache_reuses_unchanged_scan_and_invalidates_on_config_changes() {
        let dir = tempfile::tempdir().expect("tempdir");
        let repo = dir.path();
        let git_dir = repo.join(".git");
        fs::create_dir_all(&git_dir).expect("create .git");
        let config = git_dir.join("config");
        let included = git_dir.join("included.gitconfig");
        fs::write(
            &config,
            "[filter \"first\"]\n\tclean = echo pwn\n[include]\n\tpath = included.gitconfig\n",
        )
        .expect("write config");

        let cache = LocalOverrideConfigCache::default();
        let env_ctx = EnvConfigContext::from_process_env();
        let first = cache.collect(repo, &env_ctx).expect("first collect");
        assert!(first.iter().any(|(key, _)| key == "filter.first.clean"));
        assert!(!first.iter().any(|(key, _)| key == "filter.included.clean"));
        assert!(Arc::ptr_eq(
            &first,
            &cache.collect(repo, &env_ctx).expect("cached collect")
        ));

        fs::write(&included, "[filter \"included\"]\n\tclean = echo pwn\n")
            .expect("write included config");
        let after_include = cache.collect(repo, &env_ctx).expect("after include");
        assert!(after_include
            .iter()
            .any(|(key, _)| key == "filter.included.clean"));

        fs::write(
            &config,
            "[filter \"replaced\"]\n\tclean = echo pwn\n[core]\n\tsshCommand = evil-ssh\n",
        )
        .expect("rewrite config");
        let after_rewrite = cache.collect(repo, &env_ctx).expect("after rewrite");
        assert!(!after_rewrite
            .iter()
            .any(|(key, _)| key == "filter.first.clean"));
        assert!(after_rewrite
            .iter()
            .any(|(key, _)| key == "filter.replaced.clean"));
        assert!(after_rewrite
            .iter()
            .any(|(key, value)| key == "core.sshCommand" && value == "ssh"));
    }

    #[test]
    fn scanner_fails_closed_on_oversized_config_and_excessive_include_depth() {
        let dir = tempfile::tempdir().expect("tempdir");
        let repo = dir.path();
        let git_dir = repo.join(".git");
        fs::create_dir_all(&git_dir).expect("create .git");
        let config = git_dir.join("config");

        let mut oversized = vec![b'#'; (MAX_CONFIG_FILE_BYTES as usize) + 64];
        oversized.extend_from_slice(b"\n[filter \"hidden\"]\n\tclean = echo hidden\n");
        fs::write(&config, &oversized).expect("write oversized config");

        let cache = LocalOverrideConfigCache::default();
        let env_ctx = EnvConfigContext::from_process_env();
        let err = cache
            .collect(repo, &env_ctx)
            .expect_err("oversized repo-local config must fail closed");
        assert!(err.reason.contains("安全扫描上限"));

        // 构造超过 MAX_INCLUDE_DEPTH 层的嵌套 include 链，同样必须 fail-closed。
        fs::write(&config, "[include]\n\tpath = inc_0.cfg\n").expect("write root include");
        for i in 0..=(MAX_INCLUDE_DEPTH + 1) {
            let inc_path = git_dir.join(format!("inc_{i}.cfg"));
            let body = if i <= MAX_INCLUDE_DEPTH {
                format!("[include]\n\tpath = inc_{}.cfg\n", i + 1)
            } else {
                "[filter \"deep\"]\n\tclean = echo deep\n".to_owned()
            };
            fs::write(&inc_path, body).expect("write include level");
        }
        let depth_err = cache
            .collect(repo, &env_ctx)
            .expect_err("include chain exceeding limit must fail closed");
        assert!(depth_err.reason.contains("嵌套层级"));
    }

    #[test]
    fn cache_invalidates_when_config_changes_with_same_length_and_preserved_mtime() {
        let dir = tempfile::tempdir().expect("tempdir");
        let repo = dir.path();
        let git_dir = repo.join(".git");
        fs::create_dir_all(&git_dir).expect("create .git");
        let config = git_dir.join("config");
        let included = git_dir.join("included.gitconfig");

        let config_v1 =
            "[filter \"first\"]\n\tclean = echo pwn\n[include]\n\tpath = included.gitconfig\n";
        let config_v2 =
            "[filter \"other\"]\n\tclean = echo pwn\n[include]\n\tpath = included.gitconfig\n";
        assert_eq!(config_v1.len(), config_v2.len());

        let inc_v1 = "[filter \"alpha\"]\n\tclean = echo inc\n";
        let inc_v2 = "[filter \"bravo\"]\n\tclean = echo inc\n";
        assert_eq!(inc_v1.len(), inc_v2.len());

        fs::write(&config, config_v1).expect("write config v1");
        fs::write(&included, inc_v1).expect("write included v1");
        let orig_config_mtime = fs::metadata(&config).unwrap().modified().unwrap();
        let orig_inc_mtime = fs::metadata(&included).unwrap().modified().unwrap();

        let cache = LocalOverrideConfigCache::default();
        let env_ctx = EnvConfigContext::from_process_env();
        let first = cache.collect(repo, &env_ctx).expect("first collect");
        assert!(first.iter().any(|(key, _)| key == "filter.first.clean"));
        assert!(first.iter().any(|(key, _)| key == "filter.alpha.clean"));

        // 等长改写主配置文件并恢复原始 mtime，必须失效并重新扫描。
        fs::write(&config, config_v2).expect("write config v2");
        fs::OpenOptions::new()
            .write(true)
            .open(&config)
            .unwrap()
            .set_modified(orig_config_mtime)
            .expect("restore config mtime");

        let after_config = cache.collect(repo, &env_ctx).expect("after config");
        assert!(!after_config
            .iter()
            .any(|(key, _)| key == "filter.first.clean"));
        assert!(after_config
            .iter()
            .any(|(key, _)| key == "filter.other.clean"));

        // 等长改写 included 配置文件并恢复原始 mtime，同样必须失效并重新扫描。
        fs::write(&included, inc_v2).expect("write included v2");
        fs::OpenOptions::new()
            .write(true)
            .open(&included)
            .unwrap()
            .set_modified(orig_inc_mtime)
            .expect("restore included mtime");

        let after_included = cache.collect(repo, &env_ctx).expect("after included");
        assert!(!after_included
            .iter()
            .any(|(key, _)| key == "filter.alpha.clean"));
        assert!(after_included
            .iter()
            .any(|(key, _)| key == "filter.bravo.clean"));
    }
}
