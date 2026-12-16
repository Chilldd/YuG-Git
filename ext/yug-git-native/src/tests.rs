//! 桥接层单元测试：只使用隔离临时目录、配置和自建临时仓库。

use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::Value;

use yug_git_core::GitCli;

use crate::bridge::{BridgeState, SETTINGS_FILE_NAME};
use crate::model::GitErrorKind;

const CONTRACT_SAMPLES: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../src/contracts/samples.json"
));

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

struct TempSandbox {
    root: PathBuf,
    temp_base: PathBuf,
    envs: Vec<(OsString, OsString)>,
}

impl TempSandbox {
    fn new() -> Self {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let temp_base =
            strip_verbatim_prefix(std::env::temp_dir().canonicalize().expect("系统临时目录"));
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("系统时间")
            .as_nanos();
        let created = temp_base.join(format!(
            "yug-git-native-test-{}-{}-{}",
            std::process::id(),
            nonce,
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&created).expect("创建临时目录");
        let root = strip_verbatim_prefix(created.canonicalize().expect("规范化临时目录"));
        assert!(root.starts_with(&temp_base));
        assert!(
            root.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with("yug-git-native-test-"))
        );
        let home = root.join("home");
        for directory in [home.clone(), root.join("empty-hooks"), root.join("appdata")] {
            fs::create_dir_all(directory).expect("创建隔离目录");
        }
        let global = root.join("global.gitconfig");
        let system = root.join("system.gitconfig");
        fs::write(&global, b"").expect("创建空全局配置");
        fs::write(&system, b"").expect("创建空系统配置");
        let envs = vec![
            (OsString::from("GIT_CONFIG_GLOBAL"), global.into_os_string()),
            (OsString::from("GIT_CONFIG_SYSTEM"), system.into_os_string()),
            (OsString::from("GIT_CONFIG_NOSYSTEM"), OsString::from("1")),
            (OsString::from("GIT_CONFIG_COUNT"), OsString::from("0")),
            (OsString::from("GIT_ATTR_NOSYSTEM"), OsString::from("1")),
            (OsString::from("HOME"), home.clone().into_os_string()),
            (OsString::from("USERPROFILE"), home.clone().into_os_string()),
            (
                OsString::from("XDG_CONFIG_HOME"),
                home.join(".config").into_os_string(),
            ),
            (OsString::from("GIT_TERMINAL_PROMPT"), OsString::from("0")),
        ];
        Self {
            root,
            temp_base,
            envs,
        }
    }

    fn path(&self, relative: &str) -> PathBuf {
        self.root.join(relative)
    }

    fn assert_inside(&self, path: &Path) -> PathBuf {
        let canonical = strip_verbatim_prefix(path.canonicalize().expect("解析临时路径"));
        assert!(canonical.starts_with(&self.temp_base));
        assert!(canonical.starts_with(&self.root));
        canonical
    }

    fn git_cli(&self) -> GitCli {
        let mut cli = GitCli::new();
        for (key, value) in &self.envs {
            cli = cli.with_env(key.clone(), value.clone());
        }
        cli
    }

    fn git_command(&self) -> Command {
        let mut command = Command::new("git");
        for name in REPOSITORY_ENV_VARS {
            command.env_remove(name);
        }
        for (key, value) in &self.envs {
            command.env(key, value);
        }
        command
    }

    fn git_ok(&self, cwd: &Path, args: &[&str]) {
        self.assert_inside(cwd);
        let output = self
            .git_command()
            .current_dir(cwd)
            .args(args)
            .output()
            .expect("启动隔离 Git");
        assert!(
            output.status.success(),
            "git {args:?} 失败：{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    fn init_repo(&self, name: &str) -> PathBuf {
        let repo = self.path(name);
        fs::create_dir_all(&repo).expect("创建临时仓库目录");
        self.git_ok(&repo, &["init", "-b", "main"]);
        self.assert_git_root(&repo);
        repo
    }

    fn assert_git_root(&self, repo: &Path) {
        let output = self
            .git_command()
            .current_dir(repo)
            .args(["rev-parse", "--show-toplevel"])
            .output()
            .expect("读取临时仓库根目录");
        assert!(output.status.success());
        let text = String::from_utf8(output.stdout).expect("仓库根目录输出 UTF-8");
        let root = strip_verbatim_prefix(
            Path::new(text.trim())
                .canonicalize()
                .expect("规范化仓库根目录"),
        );
        assert_eq!(root, self.assert_inside(repo));
    }
}

impl Drop for TempSandbox {
    fn drop(&mut self) {
        if let Ok(canonical) = self.root.canonicalize().map(strip_verbatim_prefix) {
            if canonical.starts_with(&self.temp_base)
                && canonical
                    .file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| name.starts_with("yug-git-native-test-"))
            {
                let _ = fs::remove_dir_all(canonical);
            }
        }
    }
}

fn strip_verbatim_prefix(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::{OsStrExt, OsStringExt};
        let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
        const PREFIX: [u16; 4] = [b'\\' as u16, b'\\' as u16, b'?' as u16, b'\\' as u16];
        if wide.starts_with(&PREFIX) {
            return PathBuf::from(OsString::from_wide(&wide[PREFIX.len()..]));
        }
        path
    }
    #[cfg(not(windows))]
    {
        path
    }
}

fn contract_samples() -> Value {
    serde_json::from_str(CONTRACT_SAMPLES).expect("解析契约样例")
}

fn write_sample_settings(sandbox: &TempSandbox, samples: &Value) -> PathBuf {
    let appdata = sandbox.path("appdata");
    fs::create_dir_all(&appdata).expect("创建设置目录");
    let repositories = samples["repositories"].as_array().expect("样例仓库列表");
    let stored: Vec<Value> = repositories
        .iter()
        .enumerate()
        .map(|(index, repo)| {
            serde_json::json!({
                "id": repo["id"],
                "path": repo["path"],
                "pinned": repo["pinned"],
                "opened_order": (repositories.len() - index) as u64,
            })
        })
        .collect();
    let settings = serde_json::json!({
        "version": 1,
        "next_repository_seq": repositories.len(),
        "next_open_seq": repositories.len(),
        "repositories": stored,
        "drafts": {},
    });
    fs::write(
        appdata.join(SETTINGS_FILE_NAME),
        serde_json::to_vec(&settings).expect("序列化样例设置"),
    )
    .expect("写入样例设置");
    appdata
}

#[test]
fn git_version_is_independent_from_settings_initialization() {
    let sandbox = TempSandbox::new();
    let state = BridgeState::new(sandbox.git_cli());
    let version = state.git_version().expect("读取 Git 版本");
    assert!(version.starts_with("git version "), "{version}");
    let error = state.repositories().expect_err("未初始化不应返回仓库列表");
    assert_eq!(error.kind, GitErrorKind::NotInitialized);
    let version_error = {
        let missing = BridgeState::new(GitCli::with_program("yug-git-missing-git-executable"));
        missing.git_version().expect_err("缺少 Git 应失败")
    };
    assert_eq!(version_error.kind, GitErrorKind::GitUnavailable);
    assert_eq!(version_error.operation, "读取 Git 版本");
    assert_eq!(version_error.target, "yug-git-missing-git-executable");
    assert_eq!(version_error.diagnostics, None);
    assert!(version_error.affected_paths.is_empty());
}

#[test]
fn uninitialized_repositories_error_matches_contract_sample() {
    let samples = contract_samples();
    let expected = &samples["repositoriesBeforeInitialize"]["error"];
    let sandbox = TempSandbox::new();
    let state = BridgeState::new(sandbox.git_cli());
    let error = state.repositories().expect_err("未初始化应返回结构化错误");
    assert_eq!(error.kind, GitErrorKind::NotInitialized);
    assert_eq!(error.operation, expected["operation"].as_str().unwrap());
    assert_eq!(error.target, expected["target"].as_str().unwrap());
    assert_eq!(error.reason, expected["reason"].as_str().unwrap());
    assert_eq!(error.next_step, expected["nextStep"].as_str().unwrap());
    assert!(expected["diagnostics"].is_null());
    assert_eq!(error.diagnostics, None);
    assert_eq!(
        error.affected_paths,
        expected["affectedPaths"]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    );
}

#[test]
fn initialize_without_data_dir_fails_without_touching_settings() {
    let sandbox = TempSandbox::new();
    let state = BridgeState::new(sandbox.git_cli());
    let error = state
        .initialize(None, sandbox.git_cli())
        .expect_err("缺少应用数据目录应失败");
    assert_eq!(error.kind, GitErrorKind::SettingsReadFailed);
    assert_eq!(error.operation, "初始化本机设置");
    assert_eq!(error.target, "应用数据目录");
    assert_eq!(error.reason, "当前运行环境没有可用的应用数据目录");
    let list_error = state.repositories().expect_err("初始化失败后仍未初始化");
    assert_eq!(list_error.kind, GitErrorKind::NotInitialized);
    assert!(!sandbox.path("appdata").join(SETTINGS_FILE_NAME).exists());
}

#[test]
fn malformed_settings_are_reported_without_overwrite() {
    let sandbox = TempSandbox::new();
    let appdata = sandbox.path("appdata");
    let settings = appdata.join(SETTINGS_FILE_NAME);
    fs::create_dir_all(&appdata).expect("创建设置目录");
    fs::write(&settings, b"{not json").expect("写入损坏设置");
    let state = BridgeState::new(sandbox.git_cli());
    let error = state
        .initialize(Some(appdata), sandbox.git_cli())
        .expect_err("损坏设置应失败");
    assert_eq!(error.kind, GitErrorKind::SettingsReadFailed);
    assert_eq!(fs::read(&settings).expect("读取设置"), b"{not json");
}

#[test]
fn repositories_match_contract_sample_from_shared_settings() {
    let samples = contract_samples();
    let sandbox = TempSandbox::new();
    let appdata = write_sample_settings(&sandbox, &samples);
    let state = BridgeState::new(sandbox.git_cli());
    state
        .initialize(Some(appdata), sandbox.git_cli())
        .expect("初始化设置");
    let repositories = state.repositories().expect("读取仓库列表");
    let expected = samples["repositories"].as_array().unwrap();
    assert_eq!(repositories.len(), expected.len());
    for (repo, expected) in repositories.iter().zip(expected) {
        assert_eq!(repo.id, expected["id"].as_str().unwrap());
        assert_eq!(repo.path, expected["path"].as_str().unwrap());
        assert_eq!(repo.pinned, expected["pinned"].as_bool().unwrap());
    }
}

#[test]
fn worktree_management_uses_temp_repositories_and_isolated_config() {
    let sandbox = TempSandbox::new();
    let appdata = sandbox.path("appdata");
    let state = BridgeState::new(sandbox.git_cli());
    state
        .initialize(Some(appdata.clone()), sandbox.git_cli())
        .expect("初始化设置");
    assert!(state.repositories().expect("读取空列表").is_empty());

    let repo1 = sandbox.init_repo("repo1");
    let folder1 = repo1.to_str().unwrap().to_owned();
    let opened = state.open_folder(&folder1).expect("打开仓库");
    assert_eq!(opened.root, sandbox.assert_inside(&repo1).to_str().unwrap());
    let list = state.repositories().expect("读取列表");
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].id, opened.id);
    assert_eq!(list[0].path, opened.root);
    assert!(!list[0].pinned);

    state.set_pinned(&opened.id, true).expect("置顶仓库");
    assert!(state.repositories().expect("读取列表")[0].pinned);
    let reopened = state.open_folder(&folder1).expect("重新打开同一仓库");
    assert_eq!(reopened.id, opened.id);
    assert_eq!(state.repositories().expect("去重后的列表").len(), 1);
    let activated = state.activate_repository(&opened.id).expect("切换仓库");
    assert_eq!(activated.root, opened.root);

    let repo2 = sandbox.init_repo("repo2");
    let folder2 = repo2.to_str().unwrap().to_owned();
    let opened2 = state.open_folder(&folder2).expect("打开第二个仓库");
    assert_ne!(opened2.id, opened.id);
    assert_eq!(state.repositories().expect("列表").len(), 2);
    let conflict = state
        .relocate_repository(&opened2.id, &folder1)
        .expect_err("目标目录已被占用");
    assert_eq!(conflict.kind, GitErrorKind::RepositoryPathConflict);

    let repo3 = sandbox.init_repo("repo3");
    let folder3 = repo3.to_str().unwrap().to_owned();
    let relocated = state
        .relocate_repository(&opened2.id, &folder3)
        .expect("重新定位仓库");
    assert_eq!(relocated.id, opened2.id);
    assert_eq!(
        relocated.root,
        sandbox.assert_inside(&repo3).to_str().unwrap()
    );

    state.remove_repository(&opened2.id).expect("移除仓库");
    assert!(repo3.is_dir(), "移除不应删除磁盘目录");
    assert_eq!(state.repositories().expect("移除后的列表").len(), 1);
    let removed = state
        .activate_repository(&opened2.id)
        .expect_err("已移除条目不可切换");
    assert_eq!(removed.kind, GitErrorKind::RepositoryNotRegistered);

    let plain = sandbox.path("plain");
    fs::create_dir_all(&plain).expect("创建普通目录");
    sandbox.assert_inside(&plain);
    let not_repo = state
        .open_folder(plain.to_str().unwrap())
        .expect_err("普通目录应拒绝");
    assert_eq!(not_repo.kind, GitErrorKind::RepositoryUnavailable);

    let bare = sandbox.path("bare.git");
    fs::create_dir_all(&bare).expect("创建裸仓库目录");
    sandbox.assert_inside(&bare);
    sandbox.git_ok(&bare, &["init", "--bare"]);
    let bare_error = state
        .open_folder(bare.to_str().unwrap())
        .expect_err("裸仓库应拒绝");
    assert_eq!(bare_error.kind, GitErrorKind::BareRepositoryUnsupported);

    let reloaded = BridgeState::new(sandbox.git_cli());
    reloaded
        .initialize(Some(appdata), sandbox.git_cli())
        .expect("重新初始化设置");
    let persisted = reloaded.repositories().expect("读取持久化列表");
    assert_eq!(persisted.len(), 1);
    assert_eq!(persisted[0].id, opened.id);
    assert_eq!(persisted[0].path, opened.root);
    assert!(persisted[0].pinned);
}

#[path = "tests_workspace.rs"]
mod workspace;
