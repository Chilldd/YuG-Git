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
        fs::write(&global, b"[gc]\n\tauto = 0\n[maintenance]\n\tauto = false\n")
            .expect("创建隔离全局配置");
        fs::write(&system, b"").expect("创建空系统配置");
        let envs = vec![
            (OsString::from("GIT_CONFIG_GLOBAL"), global.into_os_string()),
            (OsString::from("GIT_CONFIG_SYSTEM"), system.into_os_string()),
            (OsString::from("GIT_CONFIG_NOSYSTEM"), OsString::from("1")),
            (OsString::from("GIT_CONFIG_COUNT"), OsString::from("0")),
            (OsString::from("GIT_ATTR_NOSYSTEM"), OsString::from("1")),
            (
                OsString::from("GIT_CEILING_DIRECTORIES"),
                root.clone().into_os_string(),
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
        if let Ok(canonical) = self.root.canonicalize().map(strip_verbatim_prefix)
            && canonical.starts_with(&self.temp_base)
            && canonical
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with("yug-git-native-test-"))
        {
            let _ = fs::remove_dir_all(canonical);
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

#[cfg(unix)]
fn install_slow_git_wrapper(sandbox: &TempSandbox, name: &str, body: &str) -> GitCli {
    use std::os::unix::fs::PermissionsExt;

    let script_path = sandbox.path(name);
    fs::write(&script_path, body).expect("写入自定义 Git 包装脚本");
    let mut permissions = fs::metadata(&script_path)
        .expect("读取脚本权限")
        .permissions();
    permissions.set_mode(0o755);
    fs::set_permissions(&script_path, permissions).expect("设置脚本可执行权限");

    let mut cli = GitCli::with_program(script_path);
    for (key, value) in &sandbox.envs {
        cli = cli.with_env(key.clone(), value.clone());
    }
    cli
}

#[cfg(unix)]
#[test]
fn slow_repo_a_command_and_settings_write_do_not_block_repo_b_overview() {
    use std::sync::Arc;
    use std::thread;
    use std::time::{Duration, Instant};
    use yug_git_core::{CommitDraft, HistoryRequest};

    let sandbox = TempSandbox::new();
    let repo_a = sandbox.init_repo("repo-a");
    let repo_b = sandbox.init_repo("repo-b");
    for repo in [&repo_a, &repo_b] {
        sandbox.git_ok(repo, &["config", "user.name", "测试用户"]);
        sandbox.git_ok(repo, &["config", "user.email", "test@example.com"]);
        sandbox.git_ok(repo, &["config", "commit.gpgsign", "false"]);
        fs::write(repo.join("README.md"), "hello\n").expect("写入测试文件");
        sandbox.git_ok(repo, &["add", "--", "README.md"]);
        sandbox.git_ok(repo, &["commit", "-m", "init"]);
    }
    fs::write(repo_b.join("README.md"), "modified-b\n").expect("修改仓库 B 文件");

    let bare_remote = sandbox.path("remote-a.git");
    fs::create_dir_all(&bare_remote).expect("创建裸远端目录");
    sandbox.git_ok(&bare_remote, &["init", "--bare", "-b", "main"]);
    let bare_url = bare_remote.to_string_lossy().replace('\\', "/");
    sandbox.git_ok(&repo_a, &["remote", "add", "origin", &bare_url]);
    sandbox.git_ok(&repo_a, &["push", "-u", "origin", "main"]);

    let started = sandbox.path("repo-a-started");
    let release = sandbox.path("repo-a-release");
    let wrapper_body = format!(
        "#!/bin/sh\n\
         if [ \"$PWD\" = \"{repo_a}\" ]; then\n\
           for arg in \"$@\"; do\n\
             if [ \"$arg\" = \"fetch\" ]; then\n\
               : > \"{started}\"\n\
               i=0\n\
               while [ ! -f \"{release}\" ] && [ $i -lt 500 ]; do\n\
                 sleep 0.01\n\
                 i=$((i + 1))\n\
               done\n\
               break\n\
             fi\n\
           done\n\
         fi\n\
         exec git \"$@\"\n",
        repo_a = repo_a.display(),
        started = started.display(),
        release = release.display(),
    );
    let slow_git = install_slow_git_wrapper(&sandbox, "slow-git-gate.sh", &wrapper_body);

    let state = Arc::new(BridgeState::new(slow_git.clone()));
    state
        .initialize(Some(sandbox.path("appdata")), slow_git)
        .expect("初始化桥接状态");
    let wt_a = state
        .open_folder(repo_a.to_str().unwrap())
        .expect("打开仓库 A");
    let wt_b = state
        .open_folder(repo_b.to_str().unwrap())
        .expect("打开仓库 B");

    let state_a = Arc::clone(&state);
    let id_a = wt_a.id.clone();
    let fetch_handle = thread::spawn(move || state_a.fetch(&id_a));

    let deadline = Instant::now() + Duration::from_secs(5);
    while !started.exists() {
        assert!(
            Instant::now() < deadline,
            "仓库 A 的 fetch 未在预期时间内启动"
        );
        thread::sleep(Duration::from_millis(5));
    }

    // 仓库 A 的 fetch 仍阻塞在 release 之前；并发写设置和读取仓库 B 都应立即完成
    let state_draft = Arc::clone(&state);
    let id_a_draft = wt_a.id.clone();
    let draft_handle = thread::spawn(move || {
        state_draft.update_draft(
            &id_a_draft,
            Some(CommitDraft {
                message: "并发草稿".to_owned(),
                selected_paths: vec!["README.md".to_owned()],
            }),
        )
    });

    let state_pin = Arc::clone(&state);
    let id_b_pin = wt_b.id.clone();
    let pin_handle = thread::spawn(move || state_pin.set_pinned(&id_b_pin, true));

    let overview_b = state
        .overview(&wt_b.id)
        .expect("仓库 B overview 不应被仓库 A 或设置写入阻塞");
    assert!(!overview_b.is_clean);
    assert!(overview_b.files.iter().any(|f| f.path == "README.md"));

    let diff_b = state
        .with_tree(&wt_b.id, "读取文件差异", |service, tree| {
            service.file_diff(
                tree,
                "README.md",
                yug_git_core::DiffComparison::HeadToWorktree,
                false,
            )
        })
        .expect("仓库 B file_diff 不应被阻塞");
    assert!(matches!(
        diff_b.content,
        yug_git_core::DiffContent::Text { .. }
    ));

    let history_b = state
        .with_tree(&wt_b.id, "读取历史", |service, tree| {
            service.history(
                tree,
                HistoryRequest {
                    start_commit: None,
                    scope: yug_git_core::HistoryScope::CurrentHead,
                    query: None,
                    offset: 0,
                    limit: 5,
                },
            )
        })
        .expect("仓库 B history 不应被阻塞");
    assert_eq!(history_b.commits.len(), 1);

    draft_handle
        .join()
        .expect("草稿线程不应 panic")
        .expect("并发 save_draft 应在仓库 A fetch 完成前成功");
    pin_handle
        .join()
        .expect("置顶线程不应 panic")
        .expect("并发 set_pinned 应在仓库 A fetch 完成前成功");

    // 确认此时仓库 A 的 fetch 仍未结束（release 尚未写入）
    assert!(
        !fetch_handle.is_finished(),
        "仓库 B 读取与设置写入必须在仓库 A 慢命令结束前完成"
    );

    fs::write(&release, b"go").expect("释放仓库 A 慢命令");
    fetch_handle
        .join()
        .expect("仓库 A 线程不应 panic")
        .expect("仓库 A fetch 应成功完成");
}

#[cfg(unix)]
#[test]
fn repo_b_overview_and_save_draft_latency_under_500ms_slow_repo_a() {
    use std::sync::Arc;
    use std::thread;
    use std::time::{Duration, Instant};
    use yug_git_core::CommitDraft;

    let sandbox = TempSandbox::new();
    let repo_a = sandbox.init_repo("bench-repo-a");
    let repo_b = sandbox.init_repo("bench-repo-b");
    for repo in [&repo_a, &repo_b] {
        sandbox.git_ok(repo, &["config", "user.name", "测试用户"]);
        sandbox.git_ok(repo, &["config", "user.email", "test@example.com"]);
        sandbox.git_ok(repo, &["config", "commit.gpgsign", "false"]);
        fs::write(repo.join("file.txt"), "v1\n").expect("写入测试文件");
        sandbox.git_ok(repo, &["add", "--", "file.txt"]);
        sandbox.git_ok(repo, &["commit", "-m", "init"]);
    }

    let bare_remote = sandbox.path("bench-remote-a.git");
    fs::create_dir_all(&bare_remote).expect("创建裸远端目录");
    sandbox.git_ok(&bare_remote, &["init", "--bare", "-b", "main"]);
    let bare_url = bare_remote.to_string_lossy().replace('\\', "/");
    sandbox.git_ok(&repo_a, &["remote", "add", "origin", &bare_url]);
    sandbox.git_ok(&repo_a, &["push", "-u", "origin", "main"]);

    let started = sandbox.path("bench-started");
    let wrapper_body = format!(
        "#!/bin/sh\n\
         if [ \"$PWD\" = \"{repo_a}\" ]; then\n\
           for arg in \"$@\"; do\n\
             if [ \"$arg\" = \"fetch\" ]; then\n\
               : > \"{started}\"\n\
               sleep 0.5\n\
               break\n\
             fi\n\
           done\n\
         fi\n\
         exec git \"$@\"\n",
        repo_a = repo_a.display(),
        started = started.display(),
    );
    let slow_git = install_slow_git_wrapper(&sandbox, "slow-git-500ms.sh", &wrapper_body);

    let state = Arc::new(BridgeState::new(slow_git.clone()));
    state
        .initialize(Some(sandbox.path("appdata")), slow_git)
        .expect("初始化桥接状态");
    let wt_a = state
        .open_folder(repo_a.to_str().unwrap())
        .expect("打开仓库 A");
    let wt_b = state
        .open_folder(repo_b.to_str().unwrap())
        .expect("打开仓库 B");

    let state_a = Arc::clone(&state);
    let id_a = wt_a.id.clone();
    let slow_handle = thread::spawn(move || state_a.fetch(&id_a));

    let deadline = Instant::now() + Duration::from_secs(5);
    while !started.exists() {
        assert!(Instant::now() < deadline, "仓库 A 500ms fetch 未启动");
        thread::sleep(Duration::from_millis(2));
    }

    let state_draft = Arc::clone(&state);
    let id_a_draft = wt_a.id.clone();
    let draft_handle = thread::spawn(move || {
        let start = Instant::now();
        state_draft
            .update_draft(
                &id_a_draft,
                Some(CommitDraft {
                    message: "延迟基准草稿".to_owned(),
                    selected_paths: vec!["file.txt".to_owned()],
                }),
            )
            .expect("save_draft 应成功");
        start.elapsed()
    });

    // 短暂让出调度，使基线下的写锁请求先进入等待队列，暴露读者被写者阻塞的真实场景
    thread::sleep(Duration::from_millis(15));
    let overview_start = Instant::now();
    let overview_b = state.overview(&wt_b.id).expect("仓库 B overview 应成功");
    let overview_elapsed = overview_start.elapsed();
    assert!(overview_b.is_clean);

    let draft_elapsed = draft_handle.join().expect("草稿线程不应 panic");
    slow_handle
        .join()
        .expect("仓库 A 线程不应 panic")
        .expect("仓库 A fetch 应成功");

    eprintln!(
        "[latency-benchmark] repo_b_overview={:?}, save_draft={:?}",
        overview_elapsed, draft_elapsed
    );
    assert!(
        overview_elapsed < Duration::from_millis(200),
        "仓库 B overview 延迟过高: {:?}",
        overview_elapsed
    );
    assert!(
        draft_elapsed < Duration::from_millis(200),
        "save_draft 延迟过高: {:?}",
        draft_elapsed
    );
}

#[test]
fn bridge_watches_opened_worktree_and_rejects_unopened_repository() {
    use std::sync::mpsc;
    use std::time::Duration;
    use yug_git_core::WatchMode;

    let sandbox = TempSandbox::new();
    let repo = sandbox.init_repo("watch-bridge");
    fs::write(repo.join("hello.txt"), "v1\n").expect("写入初始文件");

    let state = BridgeState::new(sandbox.git_cli());
    state
        .initialize(Some(sandbox.path("appdata")), sandbox.git_cli())
        .expect("初始化设置");

    let missing = state.watch_worktree("not-found", WatchMode::Active, |_| {});
    assert_eq!(
        missing.err().map(|e| e.kind),
        Some(GitErrorKind::RepositoryNotRegistered)
    );

    let wt = state
        .open_folder(repo.to_str().expect("UTF-8 路径"))
        .expect("打开工作树");
    let (tx, rx) = mpsc::channel();
    let watcher = state
        .watch_worktree(&wt.id, WatchMode::Active, move |event| {
            let _ = tx.send(event);
        })
        .expect("桥接层启动监听");

    std::thread::sleep(Duration::from_millis(80));
    fs::write(repo.join("hello.txt"), "v2\n").expect("修改工作区文件");
    let received = rx
        .recv_timeout(Duration::from_secs(3))
        .expect("桥接层应收到工作区修改事件");
    assert_eq!(received.worktree_id.as_str(), wt.id);
    assert!(received.worktree_changed || received.rescan);

    watcher.stop();
}

#[test]
fn stale_activation_cannot_clobber_relocated_or_removed_repository() {
    use std::sync::{Arc, mpsc};
    use std::thread;
    use std::time::Duration;

    let sandbox = TempSandbox::new();
    let repo_old = sandbox.init_repo("race-old");
    let repo_new = sandbox.init_repo("race-new");
    let repo_remove = sandbox.init_repo("race-remove");
    for (repo, branch, file) in [
        (&repo_old, "old-branch", "old.txt"),
        (&repo_new, "new-branch", "new.txt"),
        (&repo_remove, "remove-branch", "remove.txt"),
    ] {
        sandbox.git_ok(repo, &["config", "user.name", "测试用户"]);
        sandbox.git_ok(repo, &["config", "user.email", "test@example.com"]);
        sandbox.git_ok(repo, &["config", "commit.gpgsign", "false"]);
        sandbox.git_ok(repo, &["checkout", "-b", branch]);
        fs::write(repo.join(file), "v1\n").expect("写入测试文件");
        sandbox.git_ok(repo, &["add", "--", file]);
        sandbox.git_ok(repo, &["commit", "-m", "init"]);
    }

    let state = Arc::new(BridgeState::new(sandbox.git_cli()));
    state
        .initialize(Some(sandbox.path("appdata")), sandbox.git_cli())
        .expect("初始化桥接状态");

    // 1. 后台激活完成于重定位之前、提交于重定位之后：迟到激活不得把工作树回写到旧目录
    let wt_reloc = state
        .open_folder(repo_old.to_str().unwrap())
        .expect("打开旧目录");
    let (entered_tx, entered_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    let state_reloc = Arc::clone(&state);
    let id_reloc = wt_reloc.id.clone();
    let activate_handle = thread::spawn(move || {
        state_reloc.activate_repository_with_hook(&id_reloc, || {
            entered_tx.send(()).expect("通知已进入提交前钩子");
            release_rx
                .recv_timeout(Duration::from_secs(5))
                .expect("等待释放旧激活");
        })
    });

    entered_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("旧激活应到达提交前位置");
    let relocated = state
        .relocate_repository(&wt_reloc.id, repo_new.to_str().unwrap())
        .expect("重定位到新目录应成功");
    assert_eq!(relocated.id, wt_reloc.id);

    release_tx.send(()).expect("释放旧激活线程");
    let stale_err = activate_handle
        .join()
        .expect("旧激活线程不应 panic")
        .expect_err("陈旧代次的激活写入必须被拒绝");
    assert_eq!(stale_err.kind, GitErrorKind::RepositoryUnavailable);

    let ov = state
        .overview(&wt_reloc.id)
        .expect("重定位后概览仍应绑定到新目录");
    assert_eq!(ov.head.branch.as_deref(), Some("new-branch"));

    // 2. 后台激活提交于移除之后：迟到激活不得将已移除仓库插回 catalog
    let wt_remove = state
        .open_folder(repo_remove.to_str().unwrap())
        .expect("打开待移除仓库");
    let (entered_tx, entered_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    let state_remove = Arc::clone(&state);
    let id_remove = wt_remove.id.clone();
    let remove_activate_handle = thread::spawn(move || {
        state_remove.activate_repository_with_hook(&id_remove, || {
            entered_tx.send(()).expect("通知已进入提交前钩子");
            release_rx
                .recv_timeout(Duration::from_secs(5))
                .expect("等待释放旧激活");
        })
    });

    entered_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("待移除仓库激活应到达提交前位置");
    state
        .remove_repository(&wt_remove.id)
        .expect("移除仓库应成功");

    release_tx.send(()).expect("释放待移除仓库旧激活线程");
    let removed_err = remove_activate_handle
        .join()
        .expect("旧激活线程不应 panic")
        .expect_err("已移除仓库的迟到激活必须被拒绝");
    assert_eq!(removed_err.kind, GitErrorKind::RepositoryNotRegistered);

    let ov_err = state
        .overview(&wt_remove.id)
        .expect_err("已移除仓库不得被迟到激活重新插入");
    assert_eq!(ov_err.kind, GitErrorKind::RepositoryNotRegistered);
    assert!(
        state
            .repositories()
            .expect("读取仓库列表")
            .iter()
            .all(|entry| entry.id != wt_remove.id)
    );

    // 3. 后台重定位提交于移除之后：迟到重定位同样不得把已移除仓库插回 catalog
    let repo_reloc_rm_old = sandbox.init_repo("race-reloc-rm-old");
    let repo_reloc_rm_new = sandbox.init_repo("race-reloc-rm-new");
    let wt_reloc_rm = state
        .open_folder(repo_reloc_rm_old.to_str().unwrap())
        .expect("打开待重定位再移除仓库");
    let (entered_tx, entered_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    let state_reloc_rm = Arc::clone(&state);
    let id_reloc_rm = wt_reloc_rm.id.clone();
    let target_new = repo_reloc_rm_new.to_str().unwrap().to_owned();
    let reloc_handle = thread::spawn(move || {
        state_reloc_rm.relocate_repository_with_hook(&id_reloc_rm, &target_new, || {
            entered_tx.send(()).expect("通知重定位已进入提交前钩子");
            release_rx
                .recv_timeout(Duration::from_secs(5))
                .expect("等待释放旧重定位");
        })
    });

    entered_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("重定位应到达提交前位置");
    state
        .remove_repository(&wt_reloc_rm.id)
        .expect("移除仓库应成功");

    release_tx.send(()).expect("释放旧重定位线程");
    let reloc_rm_err = reloc_handle
        .join()
        .expect("重定位线程不应 panic")
        .expect_err("已移除仓库的迟到重定位必须被拒绝");
    assert_eq!(reloc_rm_err.kind, GitErrorKind::RepositoryNotRegistered);
    assert_eq!(
        state
            .overview(&wt_reloc_rm.id)
            .expect_err("已移除仓库不得被迟到重定位重新插入")
            .kind,
        GitErrorKind::RepositoryNotRegistered
    );
}

#[test]
fn maps_all_core_error_kinds_exhaustively_to_bridge_error_kinds() {
    use yug_git_core::ErrorKind;

    let cases: &[(ErrorKind, GitErrorKind)] = &[
        (ErrorKind::GitUnavailable, GitErrorKind::GitUnavailable),
        (ErrorKind::RepositoryUnavailable, GitErrorKind::RepositoryUnavailable),
        (ErrorKind::BareRepositoryUnsupported, GitErrorKind::BareRepositoryUnsupported),
        (ErrorKind::RepositoryNotRegistered, GitErrorKind::RepositoryNotRegistered),
        (ErrorKind::RepositoryPathConflict, GitErrorKind::RepositoryPathConflict),
        (ErrorKind::InvalidRequest, GitErrorKind::InvalidRequest),
        (ErrorKind::GitCommandFailed, GitErrorKind::GitCommandFailed),
        (ErrorKind::InvalidGitOutput, GitErrorKind::InvalidGitOutput),
        (ErrorKind::VersionChanged, GitErrorKind::VersionChanged),
        (ErrorKind::CommitInProgress, GitErrorKind::CommitInProgress),
        (ErrorKind::GitLocked, GitErrorKind::GitLocked),
        (ErrorKind::HookRejected, GitErrorKind::HookRejected),
        (ErrorKind::MissingIdentity, GitErrorKind::MissingIdentity),
        (ErrorKind::CommitResultUnknown, GitErrorKind::CommitResultUnknown),
        (ErrorKind::SettingsReadFailed, GitErrorKind::SettingsReadFailed),
        (ErrorKind::SettingsWriteFailed, GitErrorKind::SettingsWriteFailed),
        (ErrorKind::BranchNotMerged, GitErrorKind::BranchNotMerged),
        (ErrorKind::WorktreeDirty, GitErrorKind::WorktreeDirty),
        (ErrorKind::WorktreeLocked, GitErrorKind::WorktreeLocked),
        (ErrorKind::LocalChangesBlocked, GitErrorKind::LocalChangesBlocked),
    ];

    for (core_kind, expected_bridge_kind) in cases {
        assert_eq!(
            crate::model::GitError::map_error_kind(*core_kind),
            *expected_bridge_kind
        );
    }

    // 桥接层独有的两种错误分类：NotInitialized 与 Unknown
    let uninit = crate::model::GitError::new(GitErrorKind::NotInitialized, "op", "t", "r", "n");
    assert_eq!(uninit.kind, GitErrorKind::NotInitialized);
    let unknown = crate::model::GitError::new(GitErrorKind::Unknown, "op", "t", "r", "n");
    assert_eq!(unknown.kind, GitErrorKind::Unknown);
}

#[path = "tests_workspace.rs"]
mod workspace;
