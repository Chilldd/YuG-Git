#![allow(dead_code)]

use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use tempfile::TempDir;
use yug_git_core::GitCli;

const REPOSITORY_ENV_VARS: &[&str] = &[
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_NAMESPACE",
    "GIT_CONFIG_COUNT",
    "GIT_CONFIG_PARAMETERS",
];

pub struct TestSandbox {
    _temp: TempDir,
    envs: Vec<(OsString, OsString)>,
    pub hooks_dir: PathBuf,
}

impl TestSandbox {
    pub fn new() -> Self {
        let temp = tempfile::tempdir().expect("create test temp directory");
        let home = temp.path().join("home");
        fs::create_dir_all(&home).expect("create isolated home");
        let global_config = temp.path().join("global.gitconfig");
        let system_config = temp.path().join("system.gitconfig");
        fs::write(
            &global_config,
            b"[gc]\n\tauto = 0\n[maintenance]\n\tauto = false\n",
        )
        .expect("write isolated global git config");
        fs::write(&system_config, b"").expect("write empty system git config");
        let hooks_dir = temp.path().join("empty-hooks");
        fs::create_dir_all(&hooks_dir).expect("create empty hooks directory");
        let ceiling_dir = {
            let raw = temp
                .path()
                .canonicalize()
                .unwrap_or_else(|_| temp.path().to_path_buf());
            let s = raw.to_string_lossy();
            if let Some(stripped) = s.strip_prefix(r"\\?\") {
                PathBuf::from(stripped)
            } else {
                raw
            }
        };

        let envs = vec![
            (
                OsString::from("GIT_CONFIG_GLOBAL"),
                global_config.into_os_string(),
            ),
            (
                OsString::from("GIT_CONFIG_SYSTEM"),
                system_config.into_os_string(),
            ),
            (OsString::from("GIT_CONFIG_NOSYSTEM"), OsString::from("1")),
            (OsString::from("GIT_CONFIG_COUNT"), OsString::from("0")),
            (OsString::from("GIT_ATTR_NOSYSTEM"), OsString::from("1")),
            (
                OsString::from("GIT_CEILING_DIRECTORIES"),
                ceiling_dir.into_os_string(),
            ),
            (OsString::from("HOME"), home.clone().into_os_string()),
            (OsString::from("USERPROFILE"), home.clone().into_os_string()),
            (
                OsString::from("XDG_CONFIG_HOME"),
                home.join(".config").into_os_string(),
            ),
            (OsString::from("GIT_TERMINAL_PROMPT"), OsString::from("0")),
        ];

        Self {
            _temp: temp,
            envs,
            hooks_dir,
        }
    }

    pub fn path(&self, relative: &str) -> PathBuf {
        self._temp.path().join(relative)
    }

    pub fn assert_within_sandbox(&self, path: &Path) -> PathBuf {
        let sandbox_root = self
            ._temp
            .path()
            .canonicalize()
            .expect("canonicalize sandbox root");
        let canonical = path
            .canonicalize()
            .unwrap_or_else(|error| panic!("failed to canonicalize {}: {error}", path.display()));
        assert!(
            path_is_within(&sandbox_root, &canonical),
            "path escapes test sandbox: path={} sandbox={}",
            canonical.display(),
            sandbox_root.display()
        );
        canonical
    }

    /// 在真实写入前确认目标目录及其 Git 根目录都位于当前沙箱临时根内。
    pub fn assert_git_root_in_sandbox(&self, cwd: &Path) -> PathBuf {
        self.assert_git_cwd_in_sandbox(cwd);
        let output = self.git(cwd, &["rev-parse", "--show-toplevel"]);
        assert!(
            output.status.success(),
            "failed to resolve git root for {}: {}",
            cwd.display(),
            String::from_utf8_lossy(&output.stderr)
        );
        let root = String::from_utf8_lossy(&output.stdout).trim().to_owned();
        self.assert_within_sandbox(Path::new(&root))
    }

    pub fn install_hook(&self, hooks_dir: &Path, name: &str, script: &str) {
        fs::create_dir_all(hooks_dir).expect("create hooks directory");
        self.assert_within_sandbox(hooks_dir);
        let path = hooks_dir.join(name);
        fs::write(&path, script).expect("write hook script");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut permissions = fs::metadata(&path).expect("hook metadata").permissions();
            permissions.set_mode(0o755);
            fs::set_permissions(&path, permissions).expect("chmod hook");
        }
    }

    pub fn git_cli(&self) -> GitCli {
        self.git_cli_with_program("git")
    }

    pub fn git_cli_with_program(&self, program: impl Into<OsString>) -> GitCli {
        let mut cli = GitCli::with_program(program);
        for (key, value) in &self.envs {
            cli = cli.with_env(key.clone(), value.clone());
        }
        cli
    }

    pub fn git(&self, cwd: &Path, args: &[&str]) -> Output {
        self.assert_git_cwd_in_sandbox(cwd);
        let mut command = Command::new("git");
        command.current_dir(cwd).args(args);
        for name in REPOSITORY_ENV_VARS {
            command.env_remove(name);
        }
        for (key, value) in &self.envs {
            command.env(key, value);
        }
        command
            .output()
            .unwrap_or_else(|error| panic!("failed to spawn git {args:?}: {error}"))
    }

    /// 所有测试 Git 操作都必须落在当前沙箱临时根内，避免误写开发仓库或本机配置。
    fn assert_git_cwd_in_sandbox(&self, cwd: &Path) {
        let sandbox_root =
            self._temp.path().canonicalize().unwrap_or_else(|error| {
                panic!("failed to canonicalize test sandbox root: {error}")
            });
        let canonical_cwd = cwd.canonicalize().unwrap_or_else(|error| {
            panic!(
                "test git working directory must exist and be canonicalizable: {}: {error}",
                cwd.display()
            )
        });
        assert!(
            path_is_within(&sandbox_root, &canonical_cwd),
            "refusing to run git outside test sandbox: cwd={} sandbox={}",
            canonical_cwd.display(),
            sandbox_root.display()
        );
    }

    pub fn git_ok(&self, cwd: &Path, args: &[&str]) -> String {
        let output = self.git(cwd, args);
        assert!(
            output.status.success(),
            "git {args:?} failed with exit {:?}\nstdout: {}\nstderr: {}",
            output.status.code(),
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).into_owned()
    }

    pub fn init_repo(&self, dir: &Path) {
        fs::create_dir_all(dir).expect("create repo directory");
        self.assert_git_cwd_in_sandbox(dir);
        self.git_ok(dir, &["init", "-b", "main"]);
        let root = self.assert_git_root_in_sandbox(dir);
        let directory = self.assert_within_sandbox(dir);
        assert!(
            path_is_within(&root, &directory) && path_is_within(&directory, &root),
            "initialized git root {} does not match repository dir {}",
            root.display(),
            directory.display()
        );
        self.configure_repo(dir);
    }

    pub fn configure_repo(&self, dir: &Path) {
        let hooks = self.hooks_dir.to_string_lossy().replace('\\', "/");
        self.git_ok(dir, &["config", "user.name", "测试用户"]);
        self.git_ok(dir, &["config", "user.email", "test@example.com"]);
        self.git_ok(dir, &["config", "commit.gpgsign", "false"]);
        self.git_ok(dir, &["config", "core.autocrlf", "false"]);
        self.git_ok(dir, &["config", "core.hooksPath", &hooks]);
    }

    pub fn commit_file(
        &self,
        dir: &Path,
        relative_path: &str,
        content: &str,
        message: &str,
    ) -> String {
        let full = dir.join(relative_path);
        if let Some(parent) = full.parent() {
            fs::create_dir_all(parent).expect("create parent directory");
        }
        fs::write(&full, content).expect("write fixture file");
        self.git_ok(dir, &["add", "--", relative_path]);
        self.git_ok(dir, &["commit", "-m", message]);
        self.git_ok(dir, &["rev-parse", "HEAD"]).trim().to_owned()
    }

    pub fn index_stage_line(&self, repo: &Path, path: &str) -> Option<String> {
        let output = self.git(repo, &["ls-files", "--stage", "-z", "--", path]);
        assert!(
            output.status.success(),
            "git ls-files failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        if output.stdout.is_empty() {
            return None;
        }
        let bytes = &output.stdout[..output.stdout.len() - 1];
        Some(String::from_utf8_lossy(bytes).into_owned())
    }

    pub fn index_blob(&self, repo: &Path, path: &str) -> Option<Vec<u8>> {
        let line = self.index_stage_line(repo, path)?;
        let oid = line
            .split_whitespace()
            .nth(1)
            .expect("index line has object id");
        let output = self.git(repo, &["cat-file", "blob", oid]);
        assert!(
            output.status.success(),
            "git cat-file failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        Some(output.stdout)
    }

    pub fn ls_tree_line(&self, repo: &Path, commit: &str, path: &str) -> Option<String> {
        let output = self.git(repo, &["ls-tree", "-z", commit, "--", path]);
        assert!(
            output.status.success(),
            "git ls-tree failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        if output.stdout.is_empty() {
            return None;
        }
        let bytes = &output.stdout[..output.stdout.len() - 1];
        Some(String::from_utf8_lossy(bytes).into_owned())
    }

    pub fn rev_parse_head(&self, repo: &Path) -> Option<String> {
        let output = self.git(repo, &["rev-parse", "--verify", "--quiet", "HEAD"]);
        if output.status.success() {
            Some(String::from_utf8_lossy(&output.stdout).trim().to_owned())
        } else {
            None
        }
    }

    pub fn status_porcelain(&self, repo: &Path) -> String {
        self.git_ok(
            repo,
            &[
                "-c",
                "core.quotePath=false",
                "status",
                "--porcelain=v2",
                "--branch",
            ],
        )
    }
}

fn path_is_within(root: &Path, candidate: &Path) -> bool {
    #[cfg(windows)]
    {
        fn normalize(path: &Path) -> String {
            let raw = path.to_string_lossy().replace('/', "\\");
            let without_prefix = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
            without_prefix
                .to_lowercase()
                .trim_end_matches('\\')
                .to_owned()
        }
        let root = normalize(root);
        let candidate = normalize(candidate);
        candidate == root || candidate.starts_with(&format!("{root}\\"))
    }
    #[cfg(not(windows))]
    {
        candidate.starts_with(root)
    }
}
