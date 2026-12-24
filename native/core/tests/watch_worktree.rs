mod common;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use yug_git_core::{WatchConfig, WatchEvent, WatchMode, WorkspaceService};

use common::TestSandbox;

fn make_repo(sandbox: &TestSandbox, name: &str) -> PathBuf {
    let dir = sandbox.path(name);
    sandbox.init_repo(&dir);
    dir
}

fn write_repo_file(repo: &Path, relative: &str, content: &str) {
    let path = repo.join(relative);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("创建父目录");
    }
    fs::write(&path, content).expect("写入测试文件");
}

fn fast_watch_config() -> WatchConfig {
    WatchConfig {
        active_debounce: Duration::from_millis(60),
        active_max_wait: Duration::from_millis(220),
        active_cooldown: Duration::from_millis(80),
        inactive_debounce: Duration::from_millis(120),
        inactive_max_wait: Duration::from_millis(360),
        inactive_cooldown: Duration::from_millis(160),
        lock_backoff_initial: Duration::from_millis(40),
        lock_backoff_max: Duration::from_millis(80),
        lock_max_retries: 2,
        ignore_probe_threshold: 3,
        enable_ignore_dir_cache: true,
    }
}

fn recv_matching(
    rx: &mpsc::Receiver<WatchEvent>,
    timeout: Duration,
    predicate: impl Fn(&WatchEvent) -> bool,
) -> Option<WatchEvent> {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        let remaining = deadline.saturating_duration_since(Instant::now());
        match rx.recv_timeout(remaining) {
            Ok(event) => {
                if predicate(&event) {
                    return Some(event);
                }
            }
            Err(_) => return None,
        }
    }
    None
}

fn drain_events(rx: &mpsc::Receiver<WatchEvent>, quiet_for: Duration) {
    while rx.recv_timeout(quiet_for).is_ok() {}
}

#[test]
fn watches_worktree_edits_git_refs_and_releases_handle_for_removal() {
    let sandbox = TestSandbox::new();
    let repo = make_repo(&sandbox, "watch-basic");
    sandbox.commit_file(&repo, "src/app.ts", "export const v = 1;\n", "初始提交");

    let service = WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli())
        .expect("创建服务");
    let wt = service.open_folder(&repo).expect("打开仓库");

    let (tx, rx) = mpsc::channel();
    let watcher = service
        .watch_worktree_with_config(&wt, WatchMode::Active, fast_watch_config(), move |ev| {
            let _ = tx.send(ev);
        })
        .expect("启动监听");

    // 给 OS 监听器一点就绪时间。
    std::thread::sleep(Duration::from_millis(80));
    drain_events(&rx, Duration::from_millis(50));

    // 1. 修改工作区文件，应收到归一化后的 Git 风格相对路径。
    write_repo_file(&repo, "src/app.ts", "export const v = 2;\n");
    let edit_event = recv_matching(&rx, Duration::from_secs(3), |ev| {
        ev.worktree_changed
            && (ev.touched_paths.iter().any(|p| p == "src/app.ts")
                || ev.rescan
                || ev.paths_overflow)
    })
    .expect("应收到工作区文件修改事件");
    assert_eq!(edit_event.worktree_id, *wt.id());

    // 2. 外部创建分支，应收到 git_refs_changed。
    let branch_out = sandbox.git(&repo, &["branch", "feature-watch"]);
    assert!(branch_out.status.success());
    let ref_event = recv_matching(&rx, Duration::from_secs(3), |ev| {
        ev.git_refs_changed || ev.rescan
    })
    .expect("应收到分支引用变更事件");
    assert!(ref_event.git_state_changed || ref_event.rescan);

    // 3. 仅写入 .git/index.lock 不应触发事件。
    drain_events(&rx, Duration::from_millis(120));
    let lock_path = repo.join(".git").join("index.lock");
    fs::write(&lock_path, b"lock").expect("写锁文件");
    fs::remove_file(&lock_path).expect("删锁文件");
    assert!(
        rx.recv_timeout(Duration::from_millis(260)).is_err(),
        "仅增删 index.lock 不应触发刷新事件"
    );

    // 4. 停止监听后，Windows 上应可立即删除整个工作树目录（无句柄占用）。
    watcher.stop();
    fs::remove_dir_all(&repo).expect("停止监听后应立即释放目录句柄允许删除目录");
}

#[test]
fn watches_linked_worktree_and_shared_common_dir_refs() {
    let sandbox = TestSandbox::new();
    let main_repo = make_repo(&sandbox, "main-repo");
    sandbox.commit_file(&main_repo, "README.md", "hello\n", "初始提交");
    let linked_dir = sandbox.path("linked-wt");
    let out = sandbox.git(
        &main_repo,
        &[
            "worktree",
            "add",
            "-b",
            "wt-branch",
            linked_dir.to_str().unwrap(),
        ],
    );
    assert!(
        out.status.success(),
        "创建 linked worktree 失败: {}",
        String::from_utf8_lossy(&out.stderr)
    );

    let service = WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli())
        .expect("创建服务");
    let wt = service.open_folder(&linked_dir).expect("打开关联工作树");

    let (tx, rx) = mpsc::channel();
    let watcher = service
        .watch_worktree_with_config(&wt, WatchMode::Active, fast_watch_config(), move |ev| {
            let _ = tx.send(ev);
        })
        .expect("启动关联工作树监听");

    std::thread::sleep(Duration::from_millis(80));
    drain_events(&rx, Duration::from_millis(50));

    // 修改 linked worktree 内文件。
    write_repo_file(&linked_dir, "README.md", "hello linked\n");
    let wt_ev = recv_matching(&rx, Duration::from_secs(3), |ev| ev.worktree_changed)
        .expect("linked worktree 工作区修改应触发事件");
    assert_eq!(wt_ev.worktree_id, *wt.id());

    // 在主仓库创建新分支（写入共享的 git_common_dir/refs/heads），linked worktree 监听应感知。
    drain_events(&rx, Duration::from_millis(120));
    let br = sandbox.git(&main_repo, &["branch", "shared-branch"]);
    assert!(br.status.success());
    let ref_ev = recv_matching(&rx, Duration::from_secs(3), |ev| {
        ev.git_refs_changed || ev.rescan
    })
    .expect("主仓库写入公共 refs 应触发 linked worktree 引用事件");
    assert!(ref_ev.git_state_changed || ref_ev.rescan);

    watcher.stop();
}

#[test]
fn dynamic_ignore_dir_cache_silences_build_storm_and_respects_invalidation_and_negation() {
    let sandbox = TestSandbox::new();
    let repo = make_repo(&sandbox, "watch-ignore");
    sandbox.commit_file(
        &repo,
        ".gitignore",
        "target/\nbuild/*\n!build/keep.txt\n",
        "配置忽略规则",
    );
    fs::create_dir_all(repo.join("target/debug")).expect("创建 target");
    fs::create_dir_all(repo.join("build")).expect("创建 build");

    let service = WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli())
        .expect("创建服务");
    let wt = service.open_folder(&repo).expect("打开仓库");

    let (tx, rx) = mpsc::channel();
    let watcher = service
        .watch_worktree_with_config(&wt, WatchMode::Active, fast_watch_config(), move |ev| {
            let _ = tx.send(ev);
        })
        .expect("启动监听");

    std::thread::sleep(Duration::from_millis(80));
    drain_events(&rx, Duration::from_millis(50));

    // 1. 触发 target/ 高频写入，激活忽略目录探测并缓存 target/。
    for i in 0..6 {
        write_repo_file(&repo, &format!("target/debug/obj-{i}.o"), "bin\n");
    }
    recv_matching(&rx, Duration::from_secs(3), |ev| ev.worktree_changed)
        .expect("首批 target/ 写入应触发探测前的初始工作区事件");
    // 等待异步探测线程完成并排空首批事件。
    std::thread::sleep(Duration::from_millis(350));
    drain_events(&rx, Duration::from_millis(150));

    // 2. 缓存生效后继续写 target/debug/*，不应再触发任何刷新事件。
    for i in 10..15 {
        write_repo_file(&repo, &format!("target/debug/obj-{i}.o"), "more\n");
    }
    assert!(
        rx.recv_timeout(Duration::from_millis(350)).is_err(),
        "纯忽略目录 target/ 缓存生效后应静音构建风暴"
    );

    // 3. build/* + !build/keep.txt：build/ 本身未被忽略，绝不应误缓存，keep.txt 变更必须收到！
    for i in 0..5 {
        write_repo_file(&repo, &format!("build/tmp-{i}.o"), "tmp\n");
    }
    recv_matching(&rx, Duration::from_secs(3), |ev| ev.worktree_changed)
        .expect("build/ 写入应触发工作区事件");
    std::thread::sleep(Duration::from_millis(250));
    drain_events(&rx, Duration::from_millis(120));

    write_repo_file(&repo, "build/keep.txt", "important\n");
    let keep_ev = recv_matching(&rx, Duration::from_secs(3), |ev| {
        ev.worktree_changed
            && (ev.touched_paths.iter().any(|p| p == "build/keep.txt")
                || ev.rescan
                || ev.paths_overflow)
    })
    .expect("带否定规则的 build/keep.txt 必须持续触发事件");
    assert!(keep_ev.worktree_changed);

    // 4. 外部通过 git add -f 强制跟踪 target/forced.txt -> 写 .git/index 必须清空缓存！
    drain_events(&rx, Duration::from_millis(120));
    write_repo_file(&repo, "target/forced.txt", "v1\n");
    let add_out = sandbox.git(&repo, &["add", "-f", "target/forced.txt"]);
    assert!(add_out.status.success());
    recv_matching(&rx, Duration::from_secs(3), |ev| {
        ev.git_state_changed || ev.rescan
    })
    .expect("git add -f 应触发 index 变更并清空忽略目录缓存");
    drain_events(&rx, Duration::from_millis(120));

    // 之后再次修改 target/forced.txt 必须被监听到（因 target 下已有 tracked 文件，不会再被缓存）。
    write_repo_file(&repo, "target/forced.txt", "v2\n");
    let forced_ev = recv_matching(&rx, Duration::from_secs(3), |ev| {
        ev.worktree_changed
            && (ev.touched_paths.iter().any(|p| p == "target/forced.txt")
                || ev.rescan
                || ev.paths_overflow)
    })
    .expect("强制跟踪的 target/forced.txt 修改必须触发事件");
    assert!(forced_ev.worktree_changed);

    // 5. 为 cache_dir/ 重新建立忽略缓存，再修改 .gitignore 取消忽略并验证后续写入立即恢复送达。
    write_repo_file(&repo, ".gitignore", "cache_dir/\n");
    recv_matching(&rx, Duration::from_secs(3), |ev| ev.worktree_changed)
        .expect("修改 .gitignore 应触发事件");
    fs::create_dir_all(repo.join("cache_dir")).expect("创建 cache_dir");
    drain_events(&rx, Duration::from_millis(120));
    for i in 0..6 {
        write_repo_file(&repo, &format!("cache_dir/tmp-{i}.bin"), "ignored\n");
    }
    recv_matching(&rx, Duration::from_secs(3), |ev| ev.worktree_changed)
        .expect("cache_dir/ 首次写入应触发探测");
    std::thread::sleep(Duration::from_millis(350));
    drain_events(&rx, Duration::from_millis(150));

    write_repo_file(&repo, ".gitignore", "");
    recv_matching(&rx, Duration::from_secs(3), |ev| ev.worktree_changed)
        .expect("清空 .gitignore 应触发事件并失效忽略缓存");
    drain_events(&rx, Duration::from_millis(120));
    write_repo_file(&repo, "cache_dir/now_visible.txt", "visible\n");
    let unignored_ev = recv_matching(&rx, Duration::from_secs(3), |ev| {
        ev.worktree_changed
            && (ev.touched_paths.iter().any(|p| p == "cache_dir/now_visible.txt")
                || ev.rescan
                || ev.paths_overflow)
    })
    .expect("修改 .gitignore 取消忽略后，原被缓存目录的新写入必须立即触发事件");
    assert!(unignored_ev.worktree_changed);
    watcher.stop();
}

#[test]
fn global_excludes_directory_is_not_cached() {
    let sandbox = TestSandbox::new();
    let repo = make_repo(&sandbox, "watch-global-excludes");
    sandbox.commit_file(&repo, "README.md", "hi\n", "初始提交");
    let global_excludes = sandbox.path("global-ignore");
    fs::write(&global_excludes, "ext_cache/\n").expect("写全局忽略文件");
    let cfg = sandbox.git(
        &repo,
        &[
            "config",
            "core.excludesFile",
            global_excludes.to_str().unwrap(),
        ],
    );
    assert!(cfg.status.success());
    fs::create_dir_all(repo.join("ext_cache")).expect("创建目录");

    let service = WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli())
        .expect("创建服务");
    let wt = service.open_folder(&repo).expect("打开仓库");

    let (tx, rx) = mpsc::channel();
    let watcher = service
        .watch_worktree_with_config(&wt, WatchMode::Active, fast_watch_config(), move |ev| {
            let _ = tx.send(ev);
        })
        .expect("启动监听");

    std::thread::sleep(Duration::from_millis(80));
    drain_events(&rx, Duration::from_millis(50));

    // 高频写 ext_cache/ 触发探测，但规则来自仓库外 global_excludes，保守不缓存。
    for i in 0..5 {
        write_repo_file(&repo, &format!("ext_cache/f-{i}.tmp"), "x\n");
    }
    recv_matching(&rx, Duration::from_secs(3), |ev| ev.worktree_changed)
        .expect("ext_cache/ 初始写入应触发工作区事件");
    std::thread::sleep(Duration::from_millis(250));
    drain_events(&rx, Duration::from_millis(120));

    // 修改外部 global_excludes 取消忽略后，再写 ext_cache 仍能正常触发事件。
    fs::write(&global_excludes, "").expect("清空全局忽略");
    write_repo_file(&repo, "ext_cache/visible.txt", "now visible\n");
    let ev = recv_matching(&rx, Duration::from_secs(3), |ev| ev.worktree_changed)
        .expect("受外部全局 excludes 影响的目录不应被缓存，后续修改必须收到事件");
    assert!(ev.worktree_changed);

    watcher.stop();
}

#[test]
fn watches_linked_worktree_shared_info_exclude_and_reftable_refs() {
    let sandbox = TestSandbox::new();
    let main_repo = sandbox.path("reftable-main");
    fs::create_dir_all(&main_repo).expect("创建目录");
    // 优先使用 reftable 格式初始化，若当前 Git 版本不支持则回退普通格式以继续验证 info/exclude
    let init_reftable = sandbox.git(
        &main_repo,
        &["init", "--ref-format=reftable", "-b", "main"],
    );
    let is_reftable = init_reftable.status.success();
    if !is_reftable {
        sandbox.init_repo(&main_repo);
    } else {
        sandbox.git_ok(&main_repo, &["config", "user.name", "YuG Test"]);
        sandbox.git_ok(&main_repo, &["config", "user.email", "test@yug.local"]);
    }
    sandbox.commit_file(&main_repo, "README.md", "hello\n", "初始提交");

    let linked_dir = sandbox.path("reftable-linked");
    sandbox.git_ok(
        &main_repo,
        &[
            "worktree",
            "add",
            "-b",
            "linked-branch",
            linked_dir.to_str().unwrap(),
        ],
    );

    let service = WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli())
        .expect("创建服务");
    let wt = service.open_folder(&linked_dir).expect("打开关联工作树");

    let (tx, rx) = mpsc::channel();
    let watcher = service
        .watch_worktree_with_config(&wt, WatchMode::Active, fast_watch_config(), move |ev| {
            let _ = tx.send(ev);
        })
        .expect("启动监听");

    std::thread::sleep(Duration::from_millis(80));
    drain_events(&rx, Duration::from_millis(50));

    // 1. 修改主仓库共享的 .git/info/exclude，关联工作树监听必须收到 git_state_changed
    let exclude_path = main_repo.join(".git").join("info").join("exclude");
    fs::create_dir_all(exclude_path.parent().unwrap()).expect("确保 info 目录存在");
    fs::write(&exclude_path, "*.local-exclude\n").expect("写入 info/exclude");
    let exclude_ev = recv_matching(&rx, Duration::from_secs(3), |ev| {
        ev.git_state_changed || ev.rescan
    })
    .expect("关联工作树应感知共享 .git/info/exclude 修改");
    assert!(exclude_ev.git_state_changed || exclude_ev.rescan);

    // 2. 在 reftable 仓库中创建新分支与标签，关联工作树监听必须收到 git_refs_changed
    if is_reftable {
        drain_events(&rx, Duration::from_millis(120));
        sandbox.git_ok(&main_repo, &["branch", "reftable-branch"]);
        let ref_ev = recv_matching(&rx, Duration::from_secs(3), |ev| {
            ev.git_refs_changed || ev.rescan
        })
        .expect("reftable 仓库分支更新应触发关联工作树引用事件");
        assert!(ref_ev.git_refs_changed || ref_ev.rescan);
    }

    watcher.stop();
}

#[test]
fn watched_history_cache_invalidates_on_external_nested_ref_update_and_after_stop() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("watch-history-refs-repo");
    sandbox.init_repo(&repo);
    let c1 = sandbox.commit_file(&repo, "a.txt", "1\n", "c1");
    let c2 = sandbox.commit_file(&repo, "a.txt", "2\n", "c2");
    // 预先创建一个嵌套目录标签，确保嵌套分支/标签更新不改变顶层 refs/tags mtime，
    // 从而真实覆盖监听器驱动的 refs_epoch 失效链路。
    sandbox.git_ok(&repo, &["tag", "release/v1", &c1]);

    let service = WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli())
        .expect("创建服务");
    let wt = service.open_folder(&repo).expect("打开仓库");

    let (tx, rx) = mpsc::channel();
    let watcher = service
        .watch_worktree_with_config(&wt, WatchMode::Active, fast_watch_config(), move |ev| {
            let _ = tx.send(ev);
        })
        .expect("启动监听");
    std::thread::sleep(Duration::from_millis(80));
    drain_events(&rx, Duration::from_millis(50));

    // 在健康监听期间填充 refs 缓存。
    let detail1 = service
        .commit_detail(&wt, &c1, None)
        .expect("initial commit detail");
    assert_eq!(detail1.commit.tags, vec!["release/v1".to_owned()]);

    // 外部更新嵌套标签指向 c2：监听事件到达后 HistoryCache 纪元推进并立即失效。
    sandbox.git_ok(&repo, &["tag", "-f", "release/v1", &c2]);
    let ref_ev = recv_matching(&rx, Duration::from_secs(3), |ev| {
        ev.git_refs_changed || ev.rescan
    })
    .expect("嵌套标签更新应触发 git_refs_changed");
    assert!(ref_ev.git_refs_changed || ref_ev.rescan);

    let detail2 = service
        .commit_detail(&wt, &c2, None)
        .expect("commit detail after watched ref update");
    assert_eq!(detail2.commit.tags, vec!["release/v1".to_owned()]);

    // 停止监听后自动回退完整指纹校验，外部标签更新依然立即生效。
    watcher.stop();
    sandbox.git_ok(&repo, &["tag", "release/v2", &c1]);
    let detail3 = service
        .commit_detail(&wt, &c1, None)
        .expect("commit detail after watcher stop");
    assert_eq!(detail3.commit.tags, vec!["release/v2".to_owned()]);
}
