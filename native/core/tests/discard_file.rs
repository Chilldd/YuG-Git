mod common;

use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use common::TestSandbox;
use yug_git_core::{
    CommitRequest, CommitSelection, DiscardRefresh, ErrorKind, WorkspaceOverview, WorkspaceService,
};

fn service(sandbox: &TestSandbox) -> WorkspaceService {
    WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli())
        .expect("create workspace service")
}

fn unwrap_overview(refresh: DiscardRefresh) -> WorkspaceOverview {
    match refresh {
        DiscardRefresh::Refreshed(overview) => overview,
        DiscardRefresh::Failed(error) => panic!("expected refreshed overview, got {error}"),
    }
}

fn set_hooks(sandbox: &TestSandbox, repo: &Path, dir_name: &str) -> String {
    let hooks_dir = sandbox.path(dir_name);
    fs::create_dir_all(&hooks_dir).expect("create hooks dir");
    let hooks = hooks_dir.to_string_lossy().replace('\\', "/");
    sandbox.git_ok(repo, &["config", "--global", "core.hooksPath", &hooks]);
    hooks
}

#[test]
fn discard_tracked_modifications_and_deletions() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "wt.txt", "base-wt\n", "c1");
    sandbox.commit_file(&repo, "staged.txt", "base-staged\n", "c2");
    sandbox.commit_file(&repo, "both.txt", "base-both\n", "c3");
    sandbox.commit_file(&repo, "del-wt.txt", "base-del-wt\n", "c4");
    sandbox.commit_file(&repo, "del-staged.txt", "base-del-staged\n", "c5");
    sandbox.commit_file(&repo, "keep.txt", "keep-v1\n", "c6");

    // 1. 仅工作区修改
    fs::write(repo.join("wt.txt"), "dirty-wt\n").unwrap();
    // 2. 仅暂存区修改
    fs::write(repo.join("staged.txt"), "staged-only\n").unwrap();
    sandbox.git_ok(&repo, &["add", "--", "staged.txt"]);
    // 3. 暂存区与工作区并存修改
    fs::write(repo.join("both.txt"), "staged-both\n").unwrap();
    sandbox.git_ok(&repo, &["add", "--", "both.txt"]);
    fs::write(repo.join("both.txt"), "worktree-both\n").unwrap();
    // 4. 工作区删除
    fs::remove_file(repo.join("del-wt.txt")).unwrap();
    // 5. 暂存区删除
    sandbox.git_ok(&repo, &["rm", "--", "del-staged.txt"]);
    // 无关修改保留
    fs::write(repo.join("keep.txt"), "keep-v2\n").unwrap();

    let mut svc = service(&sandbox);
    let tree = svc.open_folder(&repo).expect("open repo");

    for path in [
        "wt.txt",
        "staged.txt",
        "both.txt",
        "del-wt.txt",
        "del-staged.txt",
    ] {
        let res = svc.discard_file(&tree, path).expect("discard tracked file");
        assert_eq!(res.path, path);
        let ov = unwrap_overview(res.refresh);
        assert!(ov.files.iter().all(|f| f.path != path));
    }

    assert_eq!(
        fs::read_to_string(repo.join("wt.txt")).unwrap(),
        "base-wt\n"
    );
    assert_eq!(
        fs::read_to_string(repo.join("staged.txt")).unwrap(),
        "base-staged\n"
    );
    assert_eq!(
        fs::read_to_string(repo.join("both.txt")).unwrap(),
        "base-both\n"
    );
    assert_eq!(
        fs::read_to_string(repo.join("del-wt.txt")).unwrap(),
        "base-del-wt\n"
    );
    assert_eq!(
        fs::read_to_string(repo.join("del-staged.txt")).unwrap(),
        "base-del-staged\n"
    );
    assert_eq!(
        fs::read_to_string(repo.join("keep.txt")).unwrap(),
        "keep-v2\n"
    );

    let ov = svc.overview(&tree).expect("overview");
    assert_eq!(ov.files.len(), 1);
    assert_eq!(ov.files[0].path, "keep.txt");
}

#[test]
fn discard_untracked_and_staged_new_files() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "base.txt", "base\n", "init");

    fs::write(repo.join("untracked.txt"), "new\n").unwrap();
    fs::write(repo.join("staged-new.txt"), "staged\n").unwrap();
    sandbox.git_ok(&repo, &["add", "--", "staged-new.txt"]);
    fs::write(repo.join("staged-mod.txt"), "v1\n").unwrap();
    sandbox.git_ok(&repo, &["add", "--", "staged-mod.txt"]);
    fs::write(repo.join("staged-mod.txt"), "v2\n").unwrap();
    fs::write(repo.join("staged-del.txt"), "gone\n").unwrap();
    sandbox.git_ok(&repo, &["add", "--", "staged-del.txt"]);
    fs::remove_file(repo.join("staged-del.txt")).unwrap();

    let mut svc = service(&sandbox);
    let tree = svc.open_folder(&repo).expect("open repo");

    for path in [
        "untracked.txt",
        "staged-new.txt",
        "staged-mod.txt",
        "staged-del.txt",
    ] {
        let res = svc.discard_file(&tree, path).expect("discard new file");
        assert_eq!(res.path, path);
        assert!(!repo.join(path).exists());
        assert_eq!(sandbox.index_stage_line(&repo, path), None);
    }

    let ov = svc.overview(&tree).expect("overview");
    assert!(ov.is_clean());
}

#[test]
fn discard_new_files_on_unborn_branch() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);

    fs::write(repo.join("untracked.txt"), "hello\n").unwrap();
    fs::write(repo.join("staged.txt"), "world\n").unwrap();
    sandbox.git_ok(&repo, &["add", "--", "staged.txt"]);

    let mut svc = service(&sandbox);
    let tree = svc.open_folder(&repo).expect("open repo");

    let res1 = svc
        .discard_file(&tree, "untracked.txt")
        .expect("discard untracked");
    let ov1 = unwrap_overview(res1.refresh);
    assert_eq!(ov1.files.len(), 1);
    assert_eq!(ov1.files[0].path, "staged.txt");
    assert!(!repo.join("untracked.txt").exists());

    let res2 = svc
        .discard_file(&tree, "staged.txt")
        .expect("discard staged");
    let ov2 = unwrap_overview(res2.refresh);
    assert!(ov2.is_clean());
    assert!(!repo.join("staged.txt").exists());
    assert_eq!(sandbox.index_stage_line(&repo, "staged.txt"), None);
}

#[test]
fn discard_renamed_file_restores_original_and_removes_new_path() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "old.txt", "original-content\n", "init");
    sandbox.commit_file(&repo, "other.txt", "untouched\n", "other");

    sandbox.git_ok(&repo, &["mv", "old.txt", "new.txt"]);
    fs::write(repo.join("new.txt"), "original-content\nextra\n").unwrap();

    let mut svc = service(&sandbox);
    let tree = svc.open_folder(&repo).expect("open repo");
    let before = svc.overview(&tree).expect("overview before");
    let renamed = before
        .files
        .iter()
        .find(|f| f.path == "new.txt")
        .expect("renamed entry");
    assert_eq!(renamed.original_path.as_deref(), Some("old.txt"));

    let res = svc.discard_file(&tree, "new.txt").expect("discard renamed");
    let ov = unwrap_overview(res.refresh);
    assert!(ov.is_clean());
    assert!(!repo.join("new.txt").exists());
    assert_eq!(
        fs::read_to_string(repo.join("old.txt")).unwrap(),
        "original-content\n"
    );
    assert_eq!(
        fs::read_to_string(repo.join("other.txt")).unwrap(),
        "untouched\n"
    );
}

#[test]
fn discard_handles_chinese_spaces_and_brackets_in_path() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    let tracked = "文档 目录/说明 [1].txt";
    let untracked = "新 目录/草稿 [2].txt";
    sandbox.commit_file(&repo, tracked, "原始内容\n", "init");

    fs::write(repo.join(tracked), "修改后内容\n").unwrap();
    fs::create_dir_all(repo.join("新 目录")).unwrap();
    fs::write(repo.join(untracked), "临时文件\n").unwrap();

    let mut svc = service(&sandbox);
    let tree = svc.open_folder(&repo).expect("open repo");

    svc.discard_file(&tree, tracked)
        .expect("discard tracked unicode");
    assert_eq!(
        fs::read_to_string(repo.join(tracked)).unwrap(),
        "原始内容\n"
    );

    let res = svc
        .discard_file(&tree, untracked)
        .expect("discard untracked unicode");
    assert!(!repo.join(untracked).exists());
    assert!(unwrap_overview(res.refresh).is_clean());
}

#[test]
fn discard_rejects_conflicts_and_ongoing_operations() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "conflict.txt", "base\n", "base");
    sandbox.commit_file(&repo, "clean.txt", "ok\n", "clean");

    sandbox.git_ok(&repo, &["checkout", "-b", "feature"]);
    sandbox.commit_file(&repo, "conflict.txt", "feature\n", "feature edit");
    sandbox.git_ok(&repo, &["checkout", "main"]);
    sandbox.commit_file(&repo, "conflict.txt", "main\n", "main edit");

    let merge = sandbox.git(&repo, &["merge", "feature"]);
    assert!(!merge.status.success(), "expected merge conflict");
    fs::write(repo.join("clean.txt"), "modified-during-merge\n").unwrap();

    let mut svc = service(&sandbox);
    let tree = svc.open_folder(&repo).expect("open repo");

    let err_conflict = svc
        .discard_file(&tree, "conflict.txt")
        .expect_err("conflict file must be rejected");
    assert_eq!(err_conflict.kind(), ErrorKind::InvalidRequest);
    assert!(err_conflict.reason().contains("合并"));

    let err_other = svc
        .discard_file(&tree, "clean.txt")
        .expect_err("discard during ongoing merge must be rejected");
    assert_eq!(err_other.kind(), ErrorKind::InvalidRequest);
}

#[test]
fn discard_rejects_invalid_paths_missing_files_directories_and_lock() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "tracked.txt", "v1\n", "init");

    // 嵌套仓库会被 Git 报告为未跟踪目录 "nested/"
    let nested = repo.join("nested");
    sandbox.init_repo(&nested);
    sandbox.commit_file(&nested, "inner.txt", "hi\n", "inner");

    let mut svc = service(&sandbox);
    let tree = svc.open_folder(&repo).expect("open repo");

    for bad in [
        "",
        "../outside.txt",
        "a/../tracked.txt",
        "/tracked.txt",
        "tracked.txt",
        "missing.txt",
        "nested/",
    ] {
        let err = svc
            .discard_file(&tree, bad)
            .expect_err(&format!("path {bad:?} must be rejected"));
        assert_eq!(err.kind(), ErrorKind::InvalidRequest);
    }

    // 锁文件阻止撤销，且不会删除锁文件
    fs::write(repo.join("tracked.txt"), "v2\n").unwrap();
    let lock = repo.join(".git").join("index.lock");
    fs::write(&lock, b"locked").unwrap();
    let lock_err = svc
        .discard_file(&tree, "tracked.txt")
        .expect_err("index.lock must block discard");
    assert_eq!(lock_err.kind(), ErrorKind::GitLocked);
    assert!(lock.exists(), "discard must never delete git lock files");
    fs::remove_file(&lock).unwrap();
}

#[test]
fn concurrent_discard_is_rejected_while_commit_holds_write_lock() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "a.txt", "a1\n", "init a");
    sandbox.commit_file(&repo, "b.txt", "b1\n", "init b");

    let hooks = set_hooks(&sandbox, &repo, "hooks-discard-lock");
    sandbox.install_hook(
        Path::new(&hooks),
        "pre-commit",
        "#!/bin/sh\n: > .git/hook-marker\nn=0\nwhile [ ! -f .git/hook-release ] && [ \"$n\" -lt 300 ]; do sleep 0.05; n=$((n+1)); done\nexit 0\n",
    );
    fs::write(repo.join("a.txt"), "a2\n").unwrap();
    fs::write(repo.join("b.txt"), "b2\n").unwrap();

    let mut svc1 = service(&sandbox);
    let tree1 = svc1.open_folder(&repo).expect("open repo");
    let preview = svc1
        .preview_commit(
            &tree1,
            CommitSelection {
                message: "hold lock".to_owned(),
                paths: vec!["a.txt".to_owned()],
                amend: false,
            },
        )
        .expect("preview commit");

    let mut svc2 = service(&sandbox);
    let tree2 = svc2.open_folder(&repo).expect("open second");

    let svc1 = Arc::new(svc1);
    let commit_svc = Arc::clone(&svc1);
    let commit_tree = tree1.clone();
    let handle =
        thread::spawn(move || commit_svc.commit(&commit_tree, CommitRequest::new(preview)));

    let marker = repo.join(".git").join("hook-marker");
    let deadline = Instant::now() + Duration::from_secs(15);
    while !marker.exists() {
        assert!(Instant::now() < deadline, "pre-commit hook did not start");
        thread::sleep(Duration::from_millis(25));
    }

    let err = svc2
        .discard_file(&tree2, "b.txt")
        .expect_err("concurrent discard must be rejected");
    assert_eq!(err.kind(), ErrorKind::CommitInProgress);
    assert_eq!(fs::read_to_string(repo.join("b.txt")).unwrap(), "b2\n");

    fs::write(repo.join(".git").join("hook-release"), b"release").unwrap();
    handle
        .join()
        .expect("commit thread should not panic")
        .expect("commit should succeed");

    // 锁释放后可正常撤销
    svc2.discard_file(&tree2, "b.txt")
        .expect("discard after lock release");
    assert_eq!(fs::read_to_string(repo.join("b.txt")).unwrap(), "b1\n");
}

#[test]
fn discard_renamed_file_rejects_when_original_path_has_independent_changes() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "old.txt", "original-content\n", "init");

    sandbox.git_ok(&repo, &["mv", "old.txt", "new.txt"]);
    fs::write(repo.join("old.txt"), "brand-new-replacement\n").unwrap();

    let mut svc = service(&sandbox);
    let tree = svc.open_folder(&repo).expect("open repo");
    let err = svc
        .discard_file(&tree, "new.txt")
        .expect_err("rename discard must reject when original path has independent changes");
    assert_eq!(err.kind(), ErrorKind::InvalidRequest);
    assert_eq!(
        fs::read_to_string(repo.join("old.txt")).unwrap(),
        "brand-new-replacement\n"
    );
    assert!(repo.join("new.txt").exists());
}

#[test]
fn discard_rejects_tracked_file_replaced_by_directory_with_untracked_content() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "target", "tracked\n", "init");

    fs::remove_file(repo.join("target")).unwrap();
    fs::create_dir(repo.join("target")).unwrap();
    fs::write(repo.join("target/keep.txt"), "untracked-keep\n").unwrap();

    let svc = service(&sandbox);
    let tree = svc.open_folder(&repo).expect("open repo");
    let err = svc
        .discard_file(&tree, "target")
        .expect_err("tracked file replaced by directory must be rejected");
    assert_eq!(err.kind(), ErrorKind::InvalidRequest);
    assert!(repo.join("target").is_dir());
    assert_eq!(
        fs::read_to_string(repo.join("target/keep.txt")).unwrap(),
        "untracked-keep\n"
    );
    assert!(sandbox.index_stage_line(&repo, "target").is_some());
}

#[test]
fn discard_rejects_tracked_directory_replaced_by_untracked_file() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "nested/inner.txt", "tracked\n", "init");

    fs::remove_dir_all(repo.join("nested")).unwrap();
    fs::write(repo.join("nested"), "untracked-keep\n").unwrap();

    let svc = service(&sandbox);
    let tree = svc.open_folder(&repo).expect("open repo");
    let err = svc
        .discard_file(&tree, "nested/inner.txt")
        .expect_err("tracked directory replaced by file must be rejected");
    assert_eq!(err.kind(), ErrorKind::InvalidRequest);
    assert_eq!(
        fs::read_to_string(repo.join("nested")).unwrap(),
        "untracked-keep\n"
    );
    assert!(sandbox
        .index_stage_line(&repo, "nested/inner.txt")
        .is_some());
}

#[test]
fn discard_rejects_staged_rename_with_untracked_content_in_replacement_directory() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "old", "base\n", "init");

    sandbox.git_ok(&repo, &["mv", "old", "new.txt"]);
    fs::create_dir(repo.join("old")).unwrap();
    fs::write(repo.join("old/nested.txt"), "untracked-keep\n").unwrap();

    let svc = service(&sandbox);
    let tree = svc.open_folder(&repo).expect("open repo");
    let before = svc.overview(&tree).expect("overview before");
    let renamed = before
        .files
        .iter()
        .find(|f| f.path == "new.txt")
        .expect("renamed entry");
    assert_eq!(renamed.original_path.as_deref(), Some("old"));

    let err = svc
        .discard_file(&tree, "new.txt")
        .expect_err("rename discard must reject nested untracked content");
    assert_eq!(err.kind(), ErrorKind::InvalidRequest);
    assert_eq!(
        fs::read_to_string(repo.join("old/nested.txt")).unwrap(),
        "untracked-keep\n"
    );
    assert_eq!(fs::read_to_string(repo.join("new.txt")).unwrap(), "base\n");
    assert!(sandbox.index_stage_line(&repo, "new.txt").is_some());
}

#[test]
fn discard_and_preview_commit_succeed_when_file_replaces_tracked_directory() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "nested/inner.txt", "tracked\n", "init");

    fs::remove_dir_all(repo.join("nested")).unwrap();
    fs::write(repo.join("nested"), "replacement file\n").unwrap();

    let svc = service(&sandbox);
    let tree = svc.open_folder(&repo).expect("open repo");

    let preview = svc
        .preview_commit(
            &tree,
            CommitSelection {
                message: "预览目录替换为文件".to_owned(),
                paths: vec!["nested".to_owned()],
                amend: false,
            },
        )
        .expect("preview_commit must succeed when regular file replaces tracked directory");
    assert_eq!(preview.files.len(), 1);
    assert_eq!(preview.files[0].path, "nested");

    svc.discard_file(&tree, "nested")
        .expect("discard_file must succeed when regular file replaces tracked directory");
    assert!(!repo.join("nested").exists());
}

#[test]
fn discard_single_file_reuses_worktree_context_and_uses_single_path_status() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo-spawn-check");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "target.txt", "v1\n", "init");
    fs::write(repo.join("target.txt"), "v2\n").unwrap();

    let log_file = sandbox.path("discard-spawns.log");
    let wrapper = if cfg!(windows) {
        let path = sandbox.path("git-discard-wrapper.cmd");
        let script = format!(
            "@echo off\r\n:retry\r\n(echo %*)>>\"{}\" 2>nul || goto retry\r\ngit %*\r\n",
            log_file.display()
        );
        fs::write(&path, script).unwrap();
        path
    } else {
        let path = sandbox.path("git-discard-wrapper.sh");
        let script = format!(
            "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"{}\"\nexec git \"$@\"\n",
            log_file.display()
        );
        fs::write(&path, script).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut perms = fs::metadata(&path).unwrap().permissions();
            perms.set_mode(0o755);
            fs::set_permissions(&path, perms).unwrap();
        }
        path
    };

    let svc = WorkspaceService::with_git(
        sandbox.path("settings.json"),
        sandbox.git_cli_with_program(&wrapper),
    )
    .expect("create service");
    let tree = svc.open_folder(&repo).expect("open repo");

    // 清空 open_folder 阶段的记录，仅统计 discard_file 调用。
    fs::write(&log_file, b"").unwrap();

    let res = svc
        .discard_file(&tree, "target.txt")
        .expect("discard target");
    assert!(unwrap_overview(res.refresh).is_clean());

    let log_text = fs::read_to_string(&log_file).expect("read spawn log");
    let mut logged = Vec::new();
    let mut rev_parse_count = 0usize;
    let mut full_status_count = 0usize;
    let mut scoped_status_count = 0usize;
    for raw_line in log_text.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        if line.contains("rev-parse") {
            rev_parse_count += 1;
        }
        if line.contains("status") && line.contains("porcelain") {
            if line.contains("target.txt") {
                scoped_status_count += 1;
            } else {
                full_status_count += 1;
            }
        }
        logged.push(line.to_owned());
    }
    assert_eq!(
        rev_parse_count, 1,
        "discard_file must resolve worktree context once via rev-parse, logged={logged:?}"
    );
    assert_eq!(
        scoped_status_count, 1,
        "discard_file must query target path via single-path status, logged={logged:?}"
    );
    assert_eq!(
        full_status_count, 1,
        "discard_file must only run one full-worktree status (during post-discard overview refresh), logged={logged:?}"
    );
    assert!(
        logged.len() <= 6,
        "expected <= 6 total git spawns for tracked file discard, got {}: {logged:?}",
        logged.len()
    );
}

#[test]
fn discard_rejects_rename_source_path_when_not_present_in_worktree() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo-rename-source");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "old.txt", "content\n", "init");
    sandbox.git_ok(&repo, &["mv", "old.txt", "new.txt"]);

    let svc = service(&sandbox);
    let tree = svc.open_folder(&repo).expect("open repo");
    let err = svc
        .discard_file(&tree, "old.txt")
        .expect_err("rename source should not be discardable directly");
    assert_eq!(err.kind(), ErrorKind::InvalidRequest);
}

#[test]
fn discard_split_staged_rename_source_when_rename_detection_disabled() {
    for (key, value) in [("diff.renames", "false"), ("status.renames", "false")] {
        let sandbox = TestSandbox::new();
        let repo = sandbox.path(&format!("repo-disabled-{key}"));
        sandbox.init_repo(&repo);
        sandbox.commit_file(&repo, "old.txt", "original content\nline2\n", "init");
        sandbox.git_ok(&repo, &["config", key, value]);
        sandbox.git_ok(&repo, &["mv", "old.txt", "new.txt"]);

        let svc = service(&sandbox);
        let tree = svc.open_folder(&repo).expect("open repo");
        let overview = svc.overview(&tree).expect("overview");
        assert_eq!(
            overview.files.len(),
            2,
            "unexpected overview for {key}={value}"
        );
        assert!(overview
            .files
            .iter()
            .all(|item| item.original_path.is_none()));

        let res = svc
            .discard_file(&tree, "old.txt")
            .expect("discard split staged deletion source");
        assert_eq!(res.path, "old.txt");
        let refreshed = unwrap_overview(res.refresh);
        assert_eq!(refreshed.files.len(), 1);
        assert_eq!(refreshed.files[0].path, "new.txt");
        assert_eq!(
            fs::read_to_string(repo.join("old.txt")).unwrap(),
            "original content\nline2\n"
        );
        assert!(
            repo.join("new.txt").exists(),
            "staged addition should remain"
        );
    }
}

#[test]
fn discard_untracked_file_at_staged_rename_source_preserves_staged_rename() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo-untracked-rename-source");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "old.txt", "original content\nline2\n", "init");
    sandbox.git_ok(&repo, &["mv", "old.txt", "new.txt"]);
    fs::write(repo.join("old.txt"), "brand new untracked\n").unwrap();

    let mut svc = service(&sandbox);
    let tree = svc.open_folder(&repo).expect("open repo");

    // 丢弃重命名目标前应因原路径存在未跟踪文件而被拒绝。
    let err = svc
        .discard_file(&tree, "new.txt")
        .expect_err("discarding rename target should be rejected while source has untracked file");
    assert_eq!(err.kind(), ErrorKind::InvalidRequest);

    // 丢弃原路径上的未跟踪文件后，仅删除该未跟踪文件，不还原 HEAD 中的旧文件，暂存重命名完好无损。
    svc.discard_file(&tree, "old.txt")
        .expect("discard untracked file at rename source");
    assert!(!repo.join("old.txt").exists(), "untracked file should be deleted");
    assert!(repo.join("new.txt").exists(), "renamed target should remain");

    let staged = sandbox.git_ok(&repo, &["diff", "--cached", "--name-status"]);
    assert!(
        staged.contains("R100\told.txt\tnew.txt"),
        "staged rename must stay intact, got: {staged}"
    );

    // 随后可以正常撤销重命名目标，恢复原文件。
    svc.discard_file(&tree, "new.txt")
        .expect("discard rename target after removing untracked source");
    assert!(repo.join("old.txt").exists());
    assert!(!repo.join("new.txt").exists());
    assert_eq!(
        fs::read_to_string(repo.join("old.txt")).unwrap(),
        "original content\nline2\n"
    );
}

#[test]
fn discard_staged_rename_replacing_committed_directory_with_file() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo-dir-to-file-rename");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "old/inner.txt", "original content\n", "init");

    // 将目录内已提交文件重命名为同名普通文件并暂存。
    let moved = repo.join("moved.tmp");
    fs::rename(repo.join("old/inner.txt"), &moved).unwrap();
    fs::remove_dir(repo.join("old")).unwrap();
    fs::rename(&moved, repo.join("old")).unwrap();
    sandbox.git_ok(&repo, &["add", "-A"]);

    let mut svc = service(&sandbox);
    let tree = svc.open_folder(&repo).expect("open repo");
    let before = svc.overview(&tree).expect("overview before");
    let renamed = before
        .files
        .iter()
        .find(|f| f.path == "old")
        .expect("renamed file entry");
    assert_eq!(renamed.original_path.as_deref(), Some("old/inner.txt"));

    let res = svc
        .discard_file(&tree, "old")
        .expect("discard staged rename from directory file to same-name file");
    let ov = unwrap_overview(res.refresh);
    assert!(ov.is_clean());
    assert!(repo.join("old").is_dir());
    assert_eq!(
        fs::read_to_string(repo.join("old/inner.txt")).unwrap(),
        "original content\n"
    );
    let staged = sandbox.git_ok(&repo, &["diff", "--cached", "--name-status"]);
    assert!(
        staged.trim().is_empty(),
        "index should be clean after discard, got: {staged}"
    );
}

#[test]
fn discard_rejects_deleted_tracked_file_when_same_name_dir_has_staged_only_child() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo-staged-only-child");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "foo", "original-file\n", "init");

    // 删除已跟踪文件 foo，在同名目录下暂存无关文件 foo/bar.txt 后删除工作区目录，使 foo/bar.txt 仅存于暂存区。
    fs::remove_file(repo.join("foo")).unwrap();
    fs::create_dir_all(repo.join("foo")).unwrap();
    fs::write(repo.join("foo/bar.txt"), "precious-staged-only\n").unwrap();
    sandbox.git_ok(&repo, &["add", "--", "foo/bar.txt"]);
    fs::remove_file(repo.join("foo/bar.txt")).unwrap();
    fs::remove_dir(repo.join("foo")).unwrap();

    let svc = service(&sandbox);
    let tree = svc.open_folder(&repo).expect("open repo");

    let err = svc
        .discard_file(&tree, "foo")
        .expect_err("discarding foo must be rejected when foo/bar.txt is staged in index");
    assert_eq!(err.kind(), ErrorKind::InvalidRequest);

    // foo/bar.txt 的暂存条目与对象内容必须完好保留，不得被静默清空。
    let stage_line = sandbox
        .index_stage_line(&repo, "foo/bar.txt")
        .expect("staged-only child must remain in index");
    assert!(stage_line.contains("foo/bar.txt"));
    let staged_blob = sandbox.git_ok(&repo, &["show", ":foo/bar.txt"]);
    assert_eq!(staged_blob, "precious-staged-only\n");
    assert!(
        !repo.join("foo").exists(),
        "foo must not be restored over conflicting index descendant"
    );
}

#[test]
fn discard_rejects_nested_file_when_ancestor_is_staged_only_file() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo-staged-only-ancestor");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "dir/child.txt", "original-child\n", "init");

    // 删除 dir/child.txt，暂存同名上级文件 dir 后删除工作区文件 dir，使 dir 仅存于暂存区。
    fs::remove_file(repo.join("dir/child.txt")).unwrap();
    fs::remove_dir(repo.join("dir")).unwrap();
    fs::write(repo.join("dir"), "precious-ancestor-staged\n").unwrap();
    sandbox.git_ok(&repo, &["add", "--", "dir"]);
    fs::remove_file(repo.join("dir")).unwrap();

    let svc = service(&sandbox);
    let tree = svc.open_folder(&repo).expect("open repo");

    let err = svc
        .discard_file(&tree, "dir/child.txt")
        .expect_err("discarding dir/child.txt must be rejected when ancestor dir is staged");
    assert_eq!(err.kind(), ErrorKind::InvalidRequest);

    let staged_blob = sandbox.git_ok(&repo, &["show", ":dir"]);
    assert_eq!(staged_blob, "precious-ancestor-staged\n");
}

#[test]
fn discard_rejects_unmerged_entry_without_merge_head_and_symlink_escape() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo-unmerged-no-head");
    sandbox.init_repo(&repo);
    let head_oid = sandbox.commit_file(&repo, "item.txt", "base\n", "init");
    let blob_oid = sandbox
        .git_ok(&repo, &["rev-parse", &format!("{head_oid}:item.txt")])
        .trim()
        .to_owned();

    // 不创建 MERGE_HEAD，直接在索引中写入 stage 1/2/3 未合并条目，撤销必须拒绝。
    sandbox.git_ok(&repo, &["rm", "--cached", "--", "item.txt"]);
    let index_info = format!(
        "100644 {blob_oid} 1\titem.txt\n100644 {blob_oid} 2\titem.txt\n100644 {blob_oid} 3\titem.txt\n"
    );
    let mut child = std::process::Command::new("git");
    child
        .current_dir(&repo)
        .args(["update-index", "--index-info"])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped());
    let mut proc = child.spawn().expect("spawn update-index");
    use std::io::Write;
    proc.stdin
        .take()
        .unwrap()
        .write_all(index_info.as_bytes())
        .unwrap();
    assert!(proc.wait().unwrap().success());
    assert!(!repo.join(".git/MERGE_HEAD").exists());

    let svc = service(&sandbox);
    let tree = svc.open_folder(&repo).expect("open repo");
    let err = svc
        .discard_file(&tree, "item.txt")
        .expect_err("unmerged entry without MERGE_HEAD must be rejected");
    assert_eq!(err.kind(), ErrorKind::InvalidRequest);

    // 符号链接逃逸校验：父目录指向仓库外目录时，撤销未跟踪文件必须拒绝且不得删除仓库外目标。
    let repo_sym = sandbox.path("repo-symlink-escape");
    sandbox.init_repo(&repo_sym);
    sandbox.commit_file(&repo_sym, "base.txt", "base\n", "init");
    let outside = sandbox.path("outside-dir");
    fs::create_dir_all(&outside).unwrap();
    let victim = outside.join("victim.txt");
    fs::write(&victim, "keep-me\n").unwrap();

    let link_dir = repo_sym.join("escape_dir");
    #[cfg(unix)]
    let link_ok = std::os::unix::fs::symlink(&outside, &link_dir).is_ok();
    #[cfg(windows)]
    let link_ok = std::os::windows::fs::symlink_dir(&outside, &link_dir).is_ok();
    if link_ok {
        let sym_tree = svc.open_folder(&repo_sym).expect("open sym repo");
        let sym_err = svc
            .discard_file(&sym_tree, "escape_dir/victim.txt")
            .expect_err("symlink escape discard must be rejected");
        assert_eq!(sym_err.kind(), ErrorKind::InvalidRequest);
        assert_eq!(fs::read_to_string(&victim).unwrap(), "keep-me\n");
    }
}
