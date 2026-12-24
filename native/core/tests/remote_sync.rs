mod common;

use std::fs;
use std::path::PathBuf;
use std::sync::mpsc;
use std::thread;

use common::TestSandbox;
use yug_git_core::{
    CommitRequest, CommitSelection, ErrorKind, Head, RemoteSyncRefresh, WorkspaceService,
};

fn setup_bare_and_two_clones(sandbox: &TestSandbox) -> (PathBuf, PathBuf, PathBuf) {
    let bare = sandbox.path("remote.git");
    fs::create_dir_all(&bare).expect("create bare dir");
    sandbox.git_ok(&bare, &["init", "--bare", "-b", "main"]);

    let local = sandbox.path("local");
    sandbox.init_repo(&local);
    sandbox.commit_file(&local, "a.txt", "v1\n", "初始提交");
    let bare_url = bare.to_string_lossy().replace('\\', "/");
    sandbox.git_ok(&local, &["remote", "add", "origin", &bare_url]);
    sandbox.git_ok(&local, &["push", "-u", "origin", "main"]);

    let peer = sandbox.path("peer");
    sandbox.git_ok(
        &sandbox.path("."),
        &["clone", "-b", "main", &bare_url, peer.to_str().unwrap()],
    );
    sandbox.configure_repo(&peer);

    (bare, local, peer)
}

#[test]
fn fast_forward_pull_and_fetch_with_bare_remote() {
    let sandbox = TestSandbox::new();
    let (_bare, local, peer) = setup_bare_and_two_clones(&sandbox);
    let mut service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&local).unwrap();

    // peer 推送一个新提交
    let peer_head = sandbox.commit_file(&peer, "b.txt", "from peer\n", "远端新提交");
    sandbox.git_ok(&peer, &["push"]);

    // fetch 刷新远端引用，behind 变为 1，但不改动本地 HEAD
    let fetched = service.fetch(&wt).unwrap();
    let RemoteSyncRefresh::Refreshed(ov_after_fetch) = fetched.refresh else {
        panic!("expected refreshed overview after fetch");
    };
    let ab = ov_after_fetch
        .head
        .upstream()
        .and_then(|u| u.ahead_behind)
        .expect("ahead_behind after fetch");
    assert_eq!(ab.behind, 1);
    assert_eq!(ab.ahead, 0);

    // pull 仅快进更新到 peer_head
    let pulled = service.pull(&wt).unwrap();
    assert!(pulled.updated);
    assert_eq!(pulled.branch, "main");
    assert_eq!(pulled.upstream, "origin/main");
    assert_eq!(pulled.after_head, peer_head);
    assert_ne!(pulled.before_head, pulled.after_head);
    let RemoteSyncRefresh::Refreshed(ov_after_pull) = pulled.refresh else {
        panic!("expected refreshed overview after pull");
    };
    let ab = ov_after_pull
        .head
        .upstream()
        .and_then(|u| u.ahead_behind)
        .expect("ahead_behind after pull");
    assert_eq!(ab.behind, 0);
    assert_eq!(ab.ahead, 0);
    assert_eq!(
        fs::read_to_string(local.join("b.txt")).unwrap(),
        "from peer\n"
    );

    // 再次拉取已是最新
    let second = service.pull(&wt).unwrap();
    assert!(!second.updated);
    assert_eq!(second.before_head, second.after_head);
}

#[test]
fn pull_rejects_diverged_branches_with_diagnostics() {
    let sandbox = TestSandbox::new();
    let (_bare, local, peer) = setup_bare_and_two_clones(&sandbox);
    let mut service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&local).unwrap();

    sandbox.commit_file(&peer, "peer.txt", "peer\n", "远端提交");
    sandbox.git_ok(&peer, &["push"]);
    let local_head = sandbox.commit_file(&local, "local.txt", "local\n", "本地提交");

    let err = service.pull(&wt).unwrap_err();
    assert_eq!(err.kind(), ErrorKind::GitCommandFailed);
    assert!(
        err.reason().contains("分叉") || err.reason().contains("快进"),
        "unexpected reason: {}",
        err.reason()
    );
    assert!(err.diagnostics().is_some(), "expected raw git diagnostics");
    assert_eq!(
        sandbox.rev_parse_head(&local).as_deref(),
        Some(local_head.as_str())
    );
}

#[test]
fn pull_rejects_when_local_changes_would_be_overwritten() {
    let sandbox = TestSandbox::new();
    let (_bare, local, peer) = setup_bare_and_two_clones(&sandbox);
    let mut service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&local).unwrap();

    sandbox.commit_file(&peer, "a.txt", "remote edit\n", "远端修改 a.txt");
    sandbox.git_ok(&peer, &["push"]);
    fs::write(local.join("a.txt"), "local dirty edit\n").unwrap();

    let err = service.pull(&wt).unwrap_err();
    assert_eq!(err.kind(), ErrorKind::LocalChangesBlocked);
    assert!(
        err.affected_paths().iter().any(|p| p == "a.txt"),
        "expected a.txt in affected_paths, got {:?}",
        err.affected_paths()
    );
    assert!(
        err.reason().contains("覆盖"),
        "unexpected reason: {}",
        err.reason()
    );
    assert_eq!(
        fs::read_to_string(local.join("a.txt")).unwrap(),
        "local dirty edit\n"
    );
}

#[test]
fn pull_rejects_without_upstream_unborn_and_detached_head() {
    let sandbox = TestSandbox::new();
    let mut service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();

    // unborn
    let unborn_repo = sandbox.path("unborn");
    sandbox.init_repo(&unborn_repo);
    let unborn_wt = service.open_folder(&unborn_repo).unwrap();
    let err = service.pull(&unborn_wt).unwrap_err();
    assert_eq!(err.kind(), ErrorKind::InvalidRequest);
    assert!(err.reason().contains("尚无提交"));

    // no upstream
    sandbox.commit_file(&unborn_repo, "a.txt", "v1\n", "首次提交");
    let err = service.pull(&unborn_wt).unwrap_err();
    assert_eq!(err.kind(), ErrorKind::InvalidRequest);
    assert!(err.reason().contains("未设置上游"));

    // detached HEAD
    let head = sandbox.rev_parse_head(&unborn_repo).unwrap();
    sandbox.git_ok(&unborn_repo, &["checkout", "--detach", &head]);
    let err = service.pull(&unborn_wt).unwrap_err();
    assert_eq!(err.kind(), ErrorKind::InvalidRequest);
    assert!(err.reason().contains("分离 HEAD"));
}

#[test]
fn push_updates_tracked_branch_and_auto_publishes_untracked_branch() {
    let sandbox = TestSandbox::new();
    let (_bare, local, peer) = setup_bare_and_two_clones(&sandbox);
    let mut service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&local).unwrap();

    // 已有上游的普通推送
    let new_head = sandbox.commit_file(&local, "pushed.txt", "ok\n", "待推送提交");
    let pushed = service.push(&wt).unwrap();
    assert!(!pushed.published);
    assert_eq!(pushed.remote_branch, "origin/main");
    let RemoteSyncRefresh::Refreshed(ov) = pushed.refresh else {
        panic!("expected refreshed overview");
    };
    assert_eq!(
        ov.head
            .upstream()
            .and_then(|u| u.ahead_behind)
            .unwrap()
            .ahead,
        0
    );
    sandbox.git_ok(&peer, &["pull", "--ff-only"]);
    assert_eq!(
        sandbox.rev_parse_head(&peer).as_deref(),
        Some(new_head.as_str())
    );

    // 无上游的新分支自动发布并建立上游跟踪
    sandbox.git_ok(&local, &["checkout", "-b", "feat/sync"]);
    sandbox.commit_file(&local, "feat.txt", "feat\n", "新分支提交");
    let published = service.push(&wt).unwrap();
    assert!(published.published);
    assert_eq!(published.branch, "feat/sync");
    assert_eq!(published.remote, "origin");
    assert_eq!(published.remote_branch, "origin/feat/sync");
    let RemoteSyncRefresh::Refreshed(ov2) = published.refresh else {
        panic!("expected refreshed overview");
    };
    match ov2.head {
        Head::Branch {
            upstream: Some(up), ..
        } => assert_eq!(up.name, "origin/feat/sync"),
        other => panic!("expected upstream to be configured, got {other:?}"),
    }
}

#[test]
fn push_rejects_non_fast_forward_without_force() {
    let sandbox = TestSandbox::new();
    let (bare, local, peer) = setup_bare_and_two_clones(&sandbox);
    let mut service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&local).unwrap();

    let remote_head = sandbox.commit_file(&peer, "remote.txt", "r\n", "远端领先");
    sandbox.git_ok(&peer, &["push"]);
    sandbox.commit_file(&local, "local.txt", "l\n", "本地提交");

    let err = service.push(&wt).unwrap_err();
    assert_eq!(err.kind(), ErrorKind::GitCommandFailed);
    assert!(
        err.reason().contains("远端已有新提交"),
        "unexpected reason: {}",
        err.reason()
    );
    assert!(err.diagnostics().is_some());
    // 远端未被强推覆盖
    assert_eq!(
        sandbox
            .git_ok(&bare, &["rev-parse", "refs/heads/main"])
            .trim(),
        remote_head
    );
}

#[test]
fn push_rejects_when_no_remote_or_ambiguous_remotes() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("multi-remote");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "a.txt", "v1\n", "init");

    let mut service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&repo).unwrap();

    let err = service.push(&wt).unwrap_err();
    assert_eq!(err.kind(), ErrorKind::InvalidRequest);
    assert!(err.reason().contains("尚未配置远端"));

    let r1 = sandbox.path("r1.git");
    let r2 = sandbox.path("r2.git");
    fs::create_dir_all(&r1).unwrap();
    fs::create_dir_all(&r2).unwrap();
    sandbox.git_ok(&r1, &["init", "--bare", "-b", "main"]);
    sandbox.git_ok(&r2, &["init", "--bare", "-b", "main"]);
    sandbox.git_ok(
        &repo,
        &[
            "remote",
            "add",
            "upstream",
            &r1.to_string_lossy().replace('\\', "/"),
        ],
    );
    sandbox.git_ok(
        &repo,
        &[
            "remote",
            "add",
            "mirror",
            &r2.to_string_lossy().replace('\\', "/"),
        ],
    );

    let err = service.push(&wt).unwrap_err();
    assert_eq!(err.kind(), ErrorKind::InvalidRequest);
    assert!(err.reason().contains("多个远端"));
}

#[test]
fn remote_sync_rejects_lock_file_and_shares_write_lock_with_commit() {
    let sandbox = TestSandbox::new();
    let (_bare, local, _peer) = setup_bare_and_two_clones(&sandbox);
    let mut service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&local).unwrap();

    // 锁文件阻止 pull/push
    let lock = local.join(".git").join("index.lock");
    fs::write(&lock, b"locked").unwrap();
    let err = service.pull(&wt).unwrap_err();
    assert_eq!(err.kind(), ErrorKind::GitLocked);
    assert!(err.next_step().contains("等待其他 Git 操作结束后重试"));
    assert!(!err.next_step().contains("重新生成预览"));
    let err = service.push(&wt).unwrap_err();
    assert_eq!(err.kind(), ErrorKind::GitLocked);
    assert!(!err.next_step().contains("重新生成预览"));
    fs::remove_file(&lock).unwrap();

    // 并发写锁：在 pre-commit hook 阻塞提交期间调用 pull 应返回 CommitInProgress
    let hooks_dir = sandbox.path("slow-hooks");
    let marker = sandbox.path("hook-entered");
    let release = sandbox.path("hook-release");
    let script = format!(
        "#!/bin/sh\necho entered > \"{}\"\nn=0\nwhile [ ! -f \"{}\" ] && [ \"$n\" -lt 300 ]; do sleep 0.05; n=$((n+1)); done\nexit 0\n",
        marker.to_string_lossy().replace('\\', "/"),
        release.to_string_lossy().replace('\\', "/"),
    );
    sandbox.install_hook(&hooks_dir, "pre-commit", &script);
    sandbox.git_ok(
        &local,
        &[
            "config",
            "--global",
            "core.hooksPath",
            &hooks_dir.to_string_lossy().replace('\\', "/"),
        ],
    );

    fs::write(local.join("a.txt"), "v2\n").unwrap();
    let preview = service
        .preview_commit(
            &wt,
            CommitSelection {
                message: "hold write lock".to_owned(),
                paths: vec!["a.txt".to_owned()],
                amend: false,
            },
        )
        .unwrap();

    let git_cli = sandbox.git_cli();
    let settings_path = sandbox.path("settings.json");
    let wt_clone = wt.clone();
    let (tx, rx) = mpsc::channel();
    let handle = thread::spawn(move || {
        let svc = WorkspaceService::with_git(settings_path, git_cli).unwrap();
        let res = svc.commit(&wt_clone, CommitRequest::new(preview));
        tx.send(res).unwrap();
    });

    for _ in 0..100 {
        if marker.exists() {
            break;
        }
        thread::sleep(std::time::Duration::from_millis(20));
    }
    assert!(marker.exists(), "pre-commit hook did not start");

    let concurrent_err = service.pull(&wt).unwrap_err();
    assert_eq!(concurrent_err.kind(), ErrorKind::CommitInProgress);

    fs::write(&release, b"go").unwrap();
    let commit_res = rx.recv().unwrap();
    handle.join().unwrap();
    assert!(commit_res.is_ok());
}

#[test]
fn push_rejects_option_like_remote_name_to_prevent_git_option_injection() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo-opt-inject");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "a.txt", "v1\n", "init");

    let bare = sandbox.path("bare.git");
    fs::create_dir_all(&bare).unwrap();
    sandbox.git_ok(&bare, &["init", "--bare", "-b", "main"]);
    let bare_url = bare.to_string_lossy().replace('\\', "/");

    let marker = sandbox.path("push-opt-pwned");
    let marker_str = marker.to_string_lossy().replace('\\', "/");
    let evil_remote = format!("--receive-pack=sh -c \"echo pwned > '{marker_str}'\"");
    sandbox.git_ok(
        &repo,
        &["config", &format!("remote.{evil_remote}.url"), &bare_url],
    );

    let service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&repo).unwrap();

    let err = service
        .push(&wt)
        .expect_err("option-like remote must be rejected before running git push");
    assert_eq!(err.kind(), ErrorKind::InvalidRequest);
    assert!(
        err.reason().contains("远端名称"),
        "unexpected reason: {}",
        err.reason()
    );
    assert!(
        !marker.exists(),
        "injected --receive-pack must never execute"
    );
}

#[test]
fn fetch_failure_redacts_embedded_remote_credentials_in_diagnostics() {
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::time::Duration;

    for (token_label, raw_secret, userinfo) in [
        (
            "single-token",
            "ghp_yug_single_token_987654321",
            "ghp_yug_single_token_987654321",
        ),
        (
            "user-pass",
            "yug_secret_pass_987654321",
            "alice:yug_secret_pass_987654321",
        ),
    ] {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind local 401 server");
        let port = listener.local_addr().expect("local addr").port();
        listener
            .set_nonblocking(false)
            .expect("blocking listener");
        let server = thread::spawn(move || {
            for _ in 0..2 {
                let Ok((mut stream, _)) = listener.accept() else {
                    break;
                };
                let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf);
                let _ = stream.write_all(
                    b"HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Basic realm=\"test\"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                );
                let _ = stream.flush();
            }
        });

        let sandbox = TestSandbox::new();
        let repo = sandbox.path(&format!("repo-redact-{token_label}"));
        sandbox.init_repo(&repo);
        sandbox.commit_file(&repo, "a.txt", "v1\n", "init");
        let url = format!("http://{userinfo}@127.0.0.1:{port}/org/repo.git");
        sandbox.git_ok(&repo, &["remote", "add", "origin", &url]);
        sandbox.git_ok(&repo, &["config", "http.proxy", ""]);

        let git = sandbox
            .git_cli()
            .with_env("NO_PROXY", "127.0.0.1,localhost")
            .with_env("no_proxy", "127.0.0.1,localhost")
            .with_env("HTTP_PROXY", "")
            .with_env("http_proxy", "");
        let service = WorkspaceService::with_git(sandbox.path("settings.json"), git).unwrap();
        let wt = service.open_folder(&repo).unwrap();

        let err = service
            .fetch(&wt)
            .expect_err("401 local server must fail fetch");
        let diag = err
            .diagnostics()
            .expect("fetch failure must preserve redacted diagnostics");
        assert!(
            !diag.contains(raw_secret),
            "diagnostics leaked raw credential ({token_label}): {diag}"
        );
        assert!(
            diag.contains(&format!("127.0.0.1:{port}")),
            "diagnostics should retain host/port context ({token_label}): {diag}"
        );
        // 清理仍在等待第二个请求的测试监听线程。
        let _ = std::net::TcpStream::connect(("127.0.0.1", port));
        let _ = server.join();
    }
}
