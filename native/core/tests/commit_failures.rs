mod common;

use std::fs;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use common::TestSandbox;
use yug_git_core::{
    CommitDraft, CommitRefresh, CommitRequest, CommitSelection, CommitVerification, ErrorKind,
    WorkspaceService, Worktree,
};

fn service(sandbox: &TestSandbox) -> WorkspaceService {
    let dir = sandbox.path("appdata");
    fs::create_dir_all(&dir).expect("create appdata directory");
    WorkspaceService::with_git(dir.join("settings.json"), sandbox.git_cli()).expect("load service")
}

fn make_preview(
    service: &WorkspaceService,
    worktree: &Worktree,
    message: &str,
    paths: &[&str],
) -> yug_git_core::CommitPreview {
    service
        .preview_commit(
            worktree,
            CommitSelection {
                message: message.to_owned(),
                paths: paths.iter().map(|path| (*path).to_owned()).collect(),
                amend: false,
            },
        )
        .expect("preview commit")
}

fn hook_path(sandbox: &TestSandbox, relative: &str) -> String {
    let path = sandbox.path(relative);
    let parent = path.parent().expect("hook parent");
    fs::create_dir_all(parent).expect("create hooks directory");
    sandbox.assert_within_sandbox(parent);
    path.to_string_lossy().replace('\\', "/")
}

fn set_hooks(repo: &TestSandbox, repo_path: &std::path::Path, relative: &str) -> String {
    let path = hook_path(repo, relative);
    repo.git_ok(repo_path, &["config", "--global", "core.hooksPath", &path]);
    path
}

fn save_draft(service: &mut WorkspaceService, worktree: &Worktree, message: &str, paths: &[&str]) {
    service
        .save_draft(
            worktree,
            CommitDraft {
                message: message.to_owned(),
                selected_paths: paths.iter().map(|path| (*path).to_owned()).collect(),
            },
        )
        .expect("save draft");
}

#[test]
fn stale_preview_detects_external_worktree_and_index_changes_with_affected_paths() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "a.txt", "a1\n", "initial a");
    sandbox.commit_file(&repo, "b.txt", "b1\n", "initial b");
    fs::write(repo.join("a.txt"), "a2\n").unwrap();
    fs::write(repo.join("b.txt"), "b2\n").unwrap();

    let mut service = service(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let old_head = sandbox.rev_parse_head(&repo).unwrap();
    let preview = make_preview(&service, &worktree, "外部修改", &["a.txt", "b.txt"]);
    fs::write(repo.join("a.txt"), "a2 external edit\n").unwrap();
    let error = service
        .commit(&worktree, CommitRequest::new(preview))
        .expect_err("external worktree edit must stale preview");
    assert_eq!(error.kind(), ErrorKind::VersionChanged);
    assert_eq!(error.affected_paths(), ["a.txt"]);
    assert!(error.reason().contains("a.txt"));
    assert_eq!(sandbox.rev_parse_head(&repo), Some(old_head.clone()));
    assert_eq!(sandbox.index_blob(&repo, "a.txt"), Some(b"a1\n".to_vec()));
    assert_eq!(fs::read(repo.join("a.txt")).unwrap(), b"a2 external edit\n");

    let preview = make_preview(&service, &worktree, "外部暂存", &["b.txt"]);
    fs::write(repo.join("b.txt"), "b2 external staged\n").unwrap();
    sandbox.git_ok(&repo, &["add", "--", "b.txt"]);
    let error = service
        .commit(&worktree, CommitRequest::new(preview))
        .expect_err("external index change must stale preview");
    assert_eq!(error.kind(), ErrorKind::VersionChanged);
    assert_eq!(error.affected_paths(), ["b.txt"]);
    assert_eq!(sandbox.rev_parse_head(&repo), Some(old_head));
    assert_eq!(
        sandbox.index_blob(&repo, "b.txt"),
        Some(b"b2 external staged\n".to_vec())
    );
    assert_eq!(sandbox.index_blob(&repo, "a.txt"), Some(b"a1\n".to_vec()));
}

#[test]
fn stale_preview_detects_branch_switch_new_head_and_conflict_operation() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "file.txt", "v1\n", "initial");
    fs::write(repo.join("file.txt"), "v2\n").unwrap();
    let mut service = service(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let preview = make_preview(&service, &worktree, "切换分支前预览", &["file.txt"]);
    sandbox.git_ok(&repo, &["checkout", "-b", "other"]);
    let error = service
        .commit(&worktree, CommitRequest::new(preview))
        .expect_err("branch switch must stale preview");
    assert_eq!(error.kind(), ErrorKind::VersionChanged);
    assert_eq!(error.affected_paths(), ["file.txt"]);
    assert!(error.reason().contains("分支或 HEAD 已变化"));
    assert_eq!(
        sandbox
            .git_ok(&repo, &["symbolic-ref", "--short", "HEAD"])
            .trim(),
        "other"
    );
    assert_eq!(fs::read(repo.join("file.txt")).unwrap(), b"v2\n");

    let repo_head = sandbox.path("repo-head");
    sandbox.init_repo(&repo_head);
    sandbox.commit_file(&repo_head, "file.txt", "v1\n", "initial");
    fs::write(repo_head.join("file.txt"), "v2\n").unwrap();
    let head_tree = service.open_folder(&repo_head).expect("open head repo");
    let preview = make_preview(&service, &head_tree, "HEAD 变化前预览", &["file.txt"]);
    fs::write(repo_head.join("else.txt"), "else\n").unwrap();
    sandbox.git_ok(&repo_head, &["add", "--", "else.txt"]);
    sandbox.git_ok(&repo_head, &["commit", "-m", "external head move"]);
    let moved_head = sandbox.rev_parse_head(&repo_head).unwrap();
    let error = service
        .commit(&head_tree, CommitRequest::new(preview))
        .expect_err("external commit must stale preview");
    assert_eq!(error.kind(), ErrorKind::VersionChanged);
    assert_eq!(error.affected_paths(), ["file.txt"]);
    assert_eq!(sandbox.rev_parse_head(&repo_head), Some(moved_head));
    assert_eq!(fs::read(repo_head.join("file.txt")).unwrap(), b"v2\n");

    let repo_conflict = sandbox.path("repo-conflict");
    sandbox.init_repo(&repo_conflict);
    sandbox.commit_file(&repo_conflict, "conflict.txt", "base\n", "initial");
    sandbox.commit_file(&repo_conflict, "target.txt", "target\n", "second");
    let base = sandbox.rev_parse_head(&repo_conflict).unwrap();
    sandbox.git_ok(&repo_conflict, &["checkout", "-b", "feature", &base]);
    fs::write(repo_conflict.join("conflict.txt"), "feature\n").unwrap();
    sandbox.git_ok(&repo_conflict, &["add", "--", "conflict.txt"]);
    sandbox.git_ok(&repo_conflict, &["commit", "-m", "feature"]);
    sandbox.git_ok(&repo_conflict, &["checkout", "main"]);
    fs::write(repo_conflict.join("conflict.txt"), "main\n").unwrap();
    sandbox.git_ok(&repo_conflict, &["add", "--", "conflict.txt"]);
    sandbox.git_ok(&repo_conflict, &["commit", "-m", "main"]);
    fs::write(repo_conflict.join("target.txt"), "target2\n").unwrap();
    let conflict_tree = service
        .open_folder(&repo_conflict)
        .expect("open conflict repo");
    let main_head = sandbox.rev_parse_head(&repo_conflict).unwrap();
    let preview = make_preview(&service, &conflict_tree, "冲突前预览", &["target.txt"]);
    let merge = sandbox.git(&repo_conflict, &["merge", "feature"]);
    assert!(!merge.status.success());
    let error = service
        .commit(&conflict_tree, CommitRequest::new(preview))
        .expect_err("merge conflict must stale preview");
    assert_eq!(error.kind(), ErrorKind::VersionChanged);
    assert_eq!(error.affected_paths(), ["target.txt"]);
    assert!(error.reason().contains("只读"));
    assert_eq!(sandbox.rev_parse_head(&repo_conflict), Some(main_head));
    assert_eq!(
        fs::read(repo_conflict.join("target.txt")).unwrap(),
        b"target2\n"
    );
    assert!(sandbox.status_porcelain(&repo_conflict).contains("u UU"));
}

#[test]
fn git_lock_blocks_commit_and_is_never_deleted() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "file.txt", "v1\n", "initial");
    fs::write(repo.join("file.txt"), "v2\n").unwrap();
    let mut service = service(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let preview = make_preview(&service, &worktree, "锁测试", &["file.txt"]);
    let old_head = sandbox.rev_parse_head(&repo).unwrap();
    let lock_path = repo.join(".git").join("index.lock");
    fs::write(&lock_path, b"external lock").unwrap();
    let error = service
        .commit(&worktree, CommitRequest::new(preview))
        .expect_err("git lock must reject commit");
    assert_eq!(error.kind(), ErrorKind::GitLocked);
    assert_eq!(fs::read(&lock_path).unwrap(), b"external lock");
    assert_eq!(sandbox.rev_parse_head(&repo), Some(old_head));
    assert_eq!(
        sandbox.index_blob(&repo, "file.txt"),
        Some(b"v1\n".to_vec())
    );
    assert_eq!(fs::read(repo.join("file.txt")).unwrap(), b"v2\n");
}

#[test]
fn hook_failure_returns_generic_error_and_handles_intent_registration_safely() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "base.txt", "base\n", "initial");
    let hooks = set_hooks(&sandbox, &repo, "hooks-reject");
    sandbox.install_hook(
        std::path::Path::new(&hooks),
        "pre-commit",
        "#!/bin/sh\nexit 1\n",
    );
    fs::write(repo.join("new.txt"), "new content\n").unwrap();

    let mut service = service(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    save_draft(&mut service, &worktree, "钩子拒绝草稿", &["new.txt"]);
    let old_head = sandbox.rev_parse_head(&repo).unwrap();
    let preview = make_preview(&service, &worktree, "钩子拒绝", &["new.txt"]);
    let error = service
        .commit(&worktree, CommitRequest::new(preview))
        .expect_err("hook failure must fail commit");
    assert_eq!(error.kind(), ErrorKind::GitCommandFailed);
    assert!(error.reason().contains("Git 提交命令失败"));
    assert_eq!(error.diagnostics(), None);
    assert!(error.affected_paths().is_empty());
    assert_eq!(sandbox.rev_parse_head(&repo), Some(old_head));
    assert_eq!(sandbox.index_stage_line(&repo, "new.txt"), None);
    assert_eq!(fs::read(repo.join("new.txt")).unwrap(), b"new content\n");
    assert_eq!(
        service.load_draft(&worktree).unwrap().message,
        "钩子拒绝草稿"
    );

    let repo_modified = sandbox.path("repo-modified");
    sandbox.init_repo(&repo_modified);
    sandbox.commit_file(&repo_modified, "base.txt", "base\n", "initial");
    let hooks = set_hooks(&sandbox, &repo_modified, "hooks-modify");
    sandbox.install_hook(
        std::path::Path::new(&hooks),
        "pre-commit",
        "#!/bin/sh\nprintf 'hook changed\\n' > new.txt\nprintf 'hook rejected by policy\\n' >&2\nexit 1\n",
    );
    fs::write(repo_modified.join("new.txt"), "new content\n").unwrap();
    let modified_tree = service
        .open_folder(&repo_modified)
        .expect("open modified repo");
    let modified_head = sandbox.rev_parse_head(&repo_modified).unwrap();
    let preview = make_preview(&service, &modified_tree, "钩子改写", &["new.txt"]);
    let error = service
        .commit(&modified_tree, CommitRequest::new(preview))
        .expect_err("hook failure must fail commit");
    assert_eq!(error.kind(), ErrorKind::GitCommandFailed);
    assert!(error
        .diagnostics()
        .is_some_and(|text| text.contains("hook rejected by policy")));
    assert!(!error.reason().contains("钩子拒绝"));
    assert_eq!(error.affected_paths(), ["new.txt"]);
    assert_eq!(sandbox.rev_parse_head(&repo_modified), Some(modified_head));
    assert!(sandbox
        .index_stage_line(&repo_modified, "new.txt")
        .is_some());
    assert_eq!(
        sandbox.index_blob(&repo_modified, "new.txt"),
        Some(Vec::new())
    );
    assert_eq!(
        fs::read(repo_modified.join("new.txt")).unwrap(),
        b"hook changed\n"
    );
}

#[test]
fn missing_identity_and_signing_failure_preserve_configuration_and_no_commit() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "base.txt", "base\n", "initial");
    sandbox.git_ok(&repo, &["config", "--unset", "user.name"]);
    sandbox.git_ok(&repo, &["config", "--unset", "user.email"]);
    fs::write(repo.join("new.txt"), "new\n").unwrap();

    let mut service = service(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    save_draft(&mut service, &worktree, "缺身份草稿", &["new.txt"]);
    let old_head = sandbox.rev_parse_head(&repo).unwrap();
    let preview = make_preview(&service, &worktree, "缺身份", &["new.txt"]);
    let error = service
        .commit(&worktree, CommitRequest::new(preview))
        .expect_err("missing identity must fail commit");
    assert_eq!(error.kind(), ErrorKind::MissingIdentity);
    assert_eq!(sandbox.rev_parse_head(&repo), Some(old_head));
    assert_eq!(sandbox.index_stage_line(&repo, "new.txt"), None);
    assert_eq!(fs::read(repo.join("new.txt")).unwrap(), b"new\n");
    assert_eq!(service.load_draft(&worktree).unwrap().message, "缺身份草稿");

    let repo_signed = sandbox.path("repo-signed");
    sandbox.init_repo(&repo_signed);
    sandbox.commit_file(&repo_signed, "base.txt", "base\n", "initial");
    let fake_gpg = sandbox.path("fake-gpg");
    let (program, script) = if cfg!(windows) {
        (
            sandbox.path("fake-gpg.cmd"),
            "@echo off\r\nexit /b 1\r\n".to_owned(),
        )
    } else {
        (fake_gpg.clone(), "#!/bin/sh\nexit 1\n".to_owned())
    };
    sandbox.assert_within_sandbox(&sandbox.path("appdata"));
    fs::write(&program, script).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut permissions = fs::metadata(&program).unwrap().permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&program, permissions).unwrap();
    }
    let program_arg = program.to_string_lossy().replace('\\', "/");
    sandbox.git_ok(&repo_signed, &["config", "commit.gpgsign", "true"]);
    sandbox.git_ok(&repo_signed, &["config", "gpg.program", &program_arg]);
    fs::write(repo_signed.join("new.txt"), "signed new\n").unwrap();
    let signed_tree = service.open_folder(&repo_signed).expect("open signed repo");
    let signed_head = sandbox.rev_parse_head(&repo_signed).unwrap();
    let preview = make_preview(&service, &signed_tree, "签名失败", &["new.txt"]);
    let error = service
        .commit(&signed_tree, CommitRequest::new(preview))
        .expect_err("signing failure must fail commit");
    assert_eq!(error.kind(), ErrorKind::GitCommandFailed);
    assert!(error.diagnostics().is_some_and(|text| !text.is_empty()));
    assert_eq!(sandbox.rev_parse_head(&repo_signed), Some(signed_head));
    assert_eq!(sandbox.index_stage_line(&repo_signed, "new.txt"), None);
    assert_eq!(
        fs::read(repo_signed.join("new.txt")).unwrap(),
        b"signed new\n"
    );
    assert_eq!(
        sandbox
            .git_ok(
                &repo_signed,
                &["config", "--bool", "--get", "commit.gpgsign"]
            )
            .trim(),
        "true"
    );
    assert_eq!(
        sandbox
            .git_ok(&repo_signed, &["config", "--get", "gpg.program"])
            .trim()
            .replace('\\', "/"),
        program_arg
    );
}

#[test]
fn committed_commit_survives_refresh_failure_and_unknown_result_is_not_success() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "base.txt", "base\n", "initial");
    let hooks = set_hooks(&sandbox, &repo, "hooks-refresh");
    sandbox.install_hook(
        std::path::Path::new(&hooks),
        "post-commit",
        "#!/bin/sh\nprintf broken > .git/index\n",
    );
    fs::write(repo.join("base.txt"), "base2\n").unwrap();
    let mut service = service(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    save_draft(&mut service, &worktree, "刷新失败草稿", &["base.txt"]);
    let old_head = sandbox.rev_parse_head(&repo).unwrap();
    let preview = make_preview(&service, &worktree, "提交后刷新失败", &["base.txt"]);
    let result = service
        .commit(&worktree, CommitRequest::new(preview))
        .expect("commit itself succeeds");
    assert_eq!(result.committed.verification, CommitVerification::Matched);
    assert_eq!(result.committed.parent_ids, vec![old_head]);
    let commit_id = result.commit_id().to_owned();
    assert_eq!(sandbox.rev_parse_head(&repo), Some(commit_id.clone()));
    assert!(matches!(result.refresh, CommitRefresh::Failed(_)));
    assert_eq!(
        sandbox
            .git(
                &repo,
                &["cat-file", "blob", &format!("{commit_id}:base.txt")]
            )
            .stdout,
        b"base2\n"
    );
    assert_eq!(
        fs::read(repo.join(".git").join("index")).unwrap(),
        b"broken"
    );
    assert_eq!(
        sandbox.git_ok(&repo, &["log", "-1", "--format=%s"]).trim(),
        "提交后刷新失败"
    );
    assert_eq!(
        service.load_draft(&worktree).unwrap().message,
        "刷新失败草稿"
    );

    let repo_unknown = sandbox.path("repo-unknown");
    sandbox.init_repo(&repo_unknown);
    sandbox.commit_file(&repo_unknown, "base.txt", "base\n", "initial");
    let hooks = set_hooks(&sandbox, &repo_unknown, "hooks-move-head");
    sandbox.install_hook(
        std::path::Path::new(&hooks),
        "pre-commit",
        "#!/bin/sh\nnew=$(git commit-tree 'HEAD^{tree}' -p HEAD -m 'hook moved head') || exit 1\ngit update-ref refs/heads/main \"$new\" || exit 1\n: > .git/packed-refs.lock\nexit 1\n",
    );
    fs::write(repo_unknown.join("new.txt"), "unknown content\n").unwrap();
    let unknown_tree = service
        .open_folder(&repo_unknown)
        .expect("open unknown repo");
    let old_head = sandbox.rev_parse_head(&repo_unknown).unwrap();
    let preview = make_preview(&service, &unknown_tree, "无法确定的提交", &["new.txt"]);
    let error = service
        .commit(&unknown_tree, CommitRequest::new(preview))
        .expect_err("moved head after failure must be unknown");
    assert_eq!(error.kind(), ErrorKind::CommitResultUnknown);
    assert_eq!(error.affected_paths(), ["new.txt"]);
    assert!(error.reason().contains("原目标分支 main"));
    assert!(error.reason().contains(&old_head));
    assert!(repo_unknown.join(".git").join("packed-refs.lock").exists());
    let current_head = sandbox.rev_parse_head(&repo_unknown).unwrap();
    assert_ne!(current_head, old_head);
    assert_eq!(
        sandbox
            .git_ok(&repo_unknown, &["log", "-1", "--format=%s"])
            .trim(),
        "hook moved head"
    );
    assert!(!sandbox
        .git_ok(&repo_unknown, &["log", "--format=%s"])
        .contains("无法确定的提交"));
    assert!(sandbox.index_stage_line(&repo_unknown, "new.txt").is_some());
    assert_eq!(
        sandbox.index_blob(&repo_unknown, "new.txt"),
        Some(Vec::new())
    );
    assert_eq!(
        fs::read(repo_unknown.join("new.txt")).unwrap(),
        b"unknown content\n"
    );
}

#[test]
fn concurrent_commit_on_same_worktree_is_rejected_while_first_runs() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "file.txt", "v1\n", "initial");
    let hooks = set_hooks(&sandbox, &repo, "hooks-wait");
    sandbox.install_hook(
        std::path::Path::new(&hooks),
        "pre-commit",
        "#!/bin/sh\n: > .git/hook-marker\nn=0\nwhile [ ! -f .git/hook-release ] && [ \"$n\" -lt 300 ]; do sleep 0.05; n=$((n+1)); done\nexit 0\n",
    );
    fs::write(repo.join("file.txt"), "v2\n").unwrap();

    let mut service = service(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let preview = make_preview(&service, &worktree, "并发提交", &["file.txt"]);
    let old_head = sandbox.rev_parse_head(&repo).unwrap();
    let mut second_service = self::service(&sandbox);
    let second_worktree = second_service
        .open_folder(&repo)
        .expect("open repo from another service instance");
    assert_eq!(second_worktree.root(), worktree.root());
    let service = Arc::new(service);
    let first_service = Arc::clone(&service);
    let first_tree = worktree.clone();
    let first_request = CommitRequest::new(preview.clone());
    let handle = thread::spawn(move || first_service.commit(&first_tree, first_request));

    let marker = repo.join(".git").join("hook-marker");
    let deadline = Instant::now() + Duration::from_secs(15);
    while !marker.exists() {
        assert!(
            Instant::now() < deadline,
            "pre-commit hook did not start in time"
        );
        thread::sleep(Duration::from_millis(25));
    }
    let second_error = second_service
        .commit(&second_worktree, CommitRequest::new(preview))
        .expect_err("concurrent commit from another service instance must be rejected");
    assert_eq!(second_error.kind(), ErrorKind::CommitInProgress);
    assert_eq!(sandbox.rev_parse_head(&repo), Some(old_head.clone()));
    fs::write(repo.join(".git").join("hook-release"), b"release").unwrap();
    let result = handle
        .join()
        .expect("first commit thread must not panic")
        .expect("first commit must succeed");
    assert_eq!(result.committed.verification, CommitVerification::Matched);
    assert_eq!(result.committed.parent_ids, vec![old_head]);
    assert_eq!(
        sandbox
            .git(
                &repo,
                &[
                    "cat-file",
                    "blob",
                    &format!("{}:file.txt", result.commit_id())
                ]
            )
            .stdout,
        b"v2\n"
    );
}

#[test]
fn post_commit_extra_commit_returns_unknown_and_preserves_history() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "file.txt", "v1\n", "initial");
    let hooks = set_hooks(&sandbox, &repo, "hooks-rewrite");
    sandbox.install_hook(
        std::path::Path::new(&hooks),
        "post-commit",
        "#!/bin/sh\nif [ -z \"$YUG_HOOK_EXTRA\" ]; then\n  export YUG_HOOK_EXTRA=1\n  printf 'hook rewrite\\n' > file.txt\n  git add -- file.txt\n  git commit --no-verify -m 'hook extra commit' >/dev/null 2>&1\nfi\nexit 0\n",
    );
    fs::write(repo.join("file.txt"), "v2 previewed\n").unwrap();
    let mut service = service(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let old_head = sandbox.rev_parse_head(&repo).unwrap();
    let preview = make_preview(&service, &worktree, "钩子改写内容", &["file.txt"]);
    let error = service
        .commit(&worktree, CommitRequest::new(preview))
        .expect_err("post-commit extra commit must not be returned as this commit");
    assert_eq!(error.kind(), ErrorKind::CommitResultUnknown);
    assert_eq!(error.target(), format!("main@{old_head}"));
    assert!(error.reason().contains("原目标分支 main"));
    assert!(error.reason().contains(&old_head));
    assert!(error.reason().contains("无法确认该提交由本次操作创建"));
    assert_eq!(error.affected_paths(), ["file.txt"]);
    let current_head = sandbox
        .rev_parse_head(&repo)
        .expect("hook extra commit exists");
    assert_ne!(current_head, old_head);
    let history = sandbox.git_ok(&repo, &["log", "--format=%s"]);
    let messages: Vec<&str> = history.lines().collect();
    assert_eq!(messages.len(), 3);
    assert!(messages.contains(&"钩子改写内容"));
    assert!(messages.contains(&"hook extra commit"));
    assert!(messages.contains(&"initial"));
    assert_eq!(
        sandbox
            .git(
                &repo,
                &["cat-file", "blob", &format!("{current_head}:file.txt")]
            )
            .stdout,
        b"hook rewrite\n"
    );
    assert_eq!(
        sandbox
            .git(
                &repo,
                &["cat-file", "blob", &format!("{current_head}^:file.txt")]
            )
            .stdout,
        b"v2 previewed\n"
    );
    assert_eq!(fs::read(repo.join("file.txt")).unwrap(), b"hook rewrite\n");
}

#[test]
fn post_commit_branch_switch_returns_unknown_and_preserves_history() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "file.txt", "v1\n", "initial");
    let hooks = set_hooks(&sandbox, &repo, "hooks-switch-branch");
    sandbox.install_hook(
        std::path::Path::new(&hooks),
        "post-commit",
        "#!/bin/sh\ngit checkout -b hook-branch >/dev/null 2>&1 || exit 1\n",
    );
    fs::write(repo.join("file.txt"), "v2 previewed\n").unwrap();
    let mut service = service(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let old_head = sandbox.rev_parse_head(&repo).unwrap();
    let preview = make_preview(&service, &worktree, "钩子切换分支", &["file.txt"]);
    let error = service
        .commit(&worktree, CommitRequest::new(preview))
        .expect_err("post-commit branch switch must not be confirmed as this commit");
    assert_eq!(error.kind(), ErrorKind::CommitResultUnknown);
    assert_eq!(error.target(), format!("main@{old_head}"));
    assert!(error.reason().contains("原目标分支 main"));
    assert!(error.reason().contains(&old_head));
    assert!(error.reason().contains("hook-branch"));
    assert_eq!(error.affected_paths(), ["file.txt"]);
    assert_eq!(
        sandbox
            .git_ok(&repo, &["symbolic-ref", "--short", "HEAD"])
            .trim(),
        "hook-branch"
    );
    let new_head = sandbox.rev_parse_head(&repo).expect("commit exists");
    assert_ne!(new_head, old_head);
    assert_eq!(
        sandbox.git_ok(&repo, &["rev-parse", "main"]).trim(),
        new_head
    );
    let history = sandbox.git_ok(&repo, &["log", "--format=%s", "main"]);
    let messages: Vec<&str> = history.lines().collect();
    assert_eq!(messages.len(), 2);
    assert!(messages.contains(&"钩子切换分支"));
    assert!(messages.contains(&"initial"));
    assert_eq!(fs::read(repo.join("file.txt")).unwrap(), b"v2 previewed\n");
}

#[test]
fn pre_commit_content_change_reports_mismatch_with_confirmed_attribution() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "file.txt", "v1\n", "initial");
    let hooks = set_hooks(&sandbox, &repo, "hooks-pre-commit-content");
    sandbox.install_hook(
        std::path::Path::new(&hooks),
        "pre-commit",
        "#!/bin/sh\nprintf 'hook rewrite\\n' > file.txt\ngit add -- file.txt\nexit 0\n",
    );
    fs::write(repo.join("file.txt"), "v2 previewed\n").unwrap();
    let mut service = service(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let old_head = sandbox.rev_parse_head(&repo).unwrap();
    let preview = make_preview(&service, &worktree, "钩子改写实际内容", &["file.txt"]);
    let expected_oid = preview.files[0].paths[0]
        .worktree
        .as_ref()
        .unwrap()
        .object_id
        .clone();
    let result = service
        .commit(&worktree, CommitRequest::new(preview))
        .expect("commit with changed tree is created");
    let commit_id = result.commit_id().to_owned();
    assert_eq!(result.committed.branch, "main");
    assert_eq!(result.committed.parent_ids, vec![old_head.clone()]);
    let actual_oid = sandbox
        .git_ok(&repo, &["rev-parse", &format!("{commit_id}:file.txt")])
        .trim()
        .to_owned();
    match &result.committed.verification {
        CommitVerification::Mismatched(mismatch) => {
            assert_eq!(mismatch.expected_branch, "main");
            assert_eq!(mismatch.actual_branch.as_deref(), Some("main"));
            assert_eq!(mismatch.expected_parents, vec![old_head]);
            assert_eq!(mismatch.actual_parents, mismatch.expected_parents);
            assert_eq!(mismatch.differences.len(), 1);
            let difference = &mismatch.differences[0];
            assert_eq!(difference.path, "file.txt");
            assert_eq!(
                difference.expected.as_ref().unwrap().object_id,
                expected_oid
            );
            assert_eq!(difference.actual.as_ref().unwrap().object_id, actual_oid);
        }
        other => panic!("expected verification mismatch, got {other:?}"),
    }
    assert_eq!(sandbox.rev_parse_head(&repo), Some(commit_id.clone()));
    assert_eq!(
        sandbox
            .git(
                &repo,
                &["cat-file", "blob", &format!("{commit_id}:file.txt")]
            )
            .stdout,
        b"hook rewrite\n"
    );
    let history = sandbox.git_ok(&repo, &["log", "--format=%s"]);
    let messages: Vec<&str> = history.lines().collect();
    assert_eq!(messages.len(), 2);
    assert!(messages.contains(&"钩子改写实际内容"));
    assert!(messages.contains(&"initial"));
    assert_eq!(fs::read(repo.join("file.txt")).unwrap(), b"hook rewrite\n");
}

#[test]
fn initial_root_commit_verification_matches_and_detects_hook_mismatch() {
    let sandbox = TestSandbox::new();
    let repo_ok = sandbox.path("repo-root-ok");
    sandbox.init_repo(&repo_ok);
    fs::write(repo_ok.join("first.txt"), "root content\n").unwrap();

    let mut service = service(&sandbox);
    let wt_ok = service.open_folder(&repo_ok).expect("open unborn repo");
    let preview = make_preview(&service, &wt_ok, "首次提交", &["first.txt"]);
    assert_eq!(preview.head, None);
    assert!(preview.expected_parents.is_empty());

    let result = service
        .commit(&wt_ok, CommitRequest::new(preview))
        .expect("initial commit succeeds");
    assert_eq!(result.committed.verification, CommitVerification::Matched);
    assert!(result.committed.parent_ids.is_empty());

    let repo_hook = sandbox.path("repo-root-hook");
    sandbox.init_repo(&repo_hook);
    let hooks = set_hooks(&sandbox, &repo_hook, "hooks-root-mismatch");
    sandbox.install_hook(
        std::path::Path::new(&hooks),
        "pre-commit",
        "#!/bin/sh\nprintf 'hook root rewrite\\n' > first.txt\ngit add -- first.txt\nexit 0\n",
    );
    fs::write(repo_hook.join("first.txt"), "previewed root\n").unwrap();

    let wt_hook = service
        .open_folder(&repo_hook)
        .expect("open unborn hook repo");
    let preview = make_preview(&service, &wt_hook, "首次提交被钩子改写", &["first.txt"]);
    assert_eq!(preview.head, None);
    let expected_snapshot = preview.files[0].paths[0].worktree.clone().unwrap();

    let result = service
        .commit(&wt_hook, CommitRequest::new(preview))
        .expect("initial commit with hook rewrite succeeds");
    let commit_id = result.commit_id().to_owned();
    let actual_oid = sandbox
        .git_ok(
            &repo_hook,
            &["rev-parse", &format!("{commit_id}:first.txt")],
        )
        .trim()
        .to_owned();
    match &result.committed.verification {
        CommitVerification::Mismatched(mismatch) => {
            assert_eq!(mismatch.expected_branch, "main");
            assert_eq!(mismatch.actual_branch.as_deref(), Some("main"));
            assert!(mismatch.expected_parents.is_empty());
            assert!(mismatch.actual_parents.is_empty());
            assert_eq!(mismatch.differences.len(), 1);
            let diff = &mismatch.differences[0];
            assert_eq!(diff.path, "first.txt");
            assert_eq!(diff.expected.as_ref(), Some(&expected_snapshot));
            assert_eq!(
                diff.actual,
                Some(yug_git_core::FileEntrySnapshot {
                    mode: "100644".to_owned(),
                    object_id: actual_oid,
                })
            );
        }
        other => panic!("expected verification mismatch on root commit, got {other:?}"),
    }
}

#[test]
fn pre_commit_hook_edits_unselected_and_reverts_selected_files_in_sorted_order() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo-hook-sorted");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "a-unselected.txt", "a-base\n", "add a");
    sandbox.commit_file(&repo, "m-reverted.txt", "m-base\n", "add m");
    sandbox.commit_file(&repo, "z-selected.txt", "z-base\n", "add z");

    let base_a_oid = sandbox
        .git_ok(&repo, &["rev-parse", "HEAD:a-unselected.txt"])
        .trim()
        .to_owned();
    let base_m_oid = sandbox
        .git_ok(&repo, &["rev-parse", "HEAD:m-reverted.txt"])
        .trim()
        .to_owned();

    let hooks = set_hooks(&sandbox, &repo, "hooks-sorted-mismatch");
    sandbox.install_hook(
        std::path::Path::new(&hooks),
        "pre-commit",
        "#!/bin/sh\n\
         printf 'a-hook\\n' > a-unselected.txt\n\
         git add -- a-unselected.txt\n\
         printf 'b-hook-extra\\n' > b-extra.txt\n\
         git add -- b-extra.txt\n\
         printf 'm-base\\n' > m-reverted.txt\n\
         git add -- m-reverted.txt\n\
         printf 'z-hook\\n' > z-selected.txt\n\
         git add -- z-selected.txt\n\
         exit 0\n",
    );

    fs::write(repo.join("m-reverted.txt"), "m-previewed\n").unwrap();
    fs::write(repo.join("z-selected.txt"), "z-previewed\n").unwrap();

    let mut service = service(&sandbox);
    let wt = service.open_folder(&repo).expect("open repo");
    let preview = make_preview(
        &service,
        &wt,
        "多路径钩子差异",
        &["z-selected.txt", "m-reverted.txt"],
    );
    let expected_z = preview
        .files
        .iter()
        .flat_map(|f| f.paths.iter())
        .find(|p| p.path == "z-selected.txt")
        .unwrap()
        .worktree
        .clone()
        .unwrap();
    let expected_m = preview
        .files
        .iter()
        .flat_map(|f| f.paths.iter())
        .find(|p| p.path == "m-reverted.txt")
        .unwrap()
        .worktree
        .clone()
        .unwrap();

    let result = service
        .commit(&wt, CommitRequest::new(preview))
        .expect("commit with hook modifications succeeds");
    let commit_id = result.commit_id().to_owned();

    let actual_a_oid = sandbox
        .git_ok(
            &repo,
            &["rev-parse", &format!("{commit_id}:a-unselected.txt")],
        )
        .trim()
        .to_owned();
    let actual_b_oid = sandbox
        .git_ok(&repo, &["rev-parse", &format!("{commit_id}:b-extra.txt")])
        .trim()
        .to_owned();
    let actual_z_oid = sandbox
        .git_ok(
            &repo,
            &["rev-parse", &format!("{commit_id}:z-selected.txt")],
        )
        .trim()
        .to_owned();

    match &result.committed.verification {
        CommitVerification::Mismatched(mismatch) => {
            let paths: Vec<&str> = mismatch
                .differences
                .iter()
                .map(|diff| diff.path.as_str())
                .collect();
            assert_eq!(
                paths,
                vec![
                    "a-unselected.txt",
                    "b-extra.txt",
                    "m-reverted.txt",
                    "z-selected.txt",
                ]
            );

            assert_eq!(
                mismatch.differences[0].expected,
                Some(yug_git_core::FileEntrySnapshot {
                    mode: "100644".to_owned(),
                    object_id: base_a_oid,
                })
            );
            assert_eq!(
                mismatch.differences[0].actual,
                Some(yug_git_core::FileEntrySnapshot {
                    mode: "100644".to_owned(),
                    object_id: actual_a_oid,
                })
            );

            assert_eq!(mismatch.differences[1].expected, None);
            assert_eq!(
                mismatch.differences[1].actual,
                Some(yug_git_core::FileEntrySnapshot {
                    mode: "100644".to_owned(),
                    object_id: actual_b_oid,
                })
            );

            assert_eq!(mismatch.differences[2].expected, Some(expected_m));
            assert_eq!(
                mismatch.differences[2].actual,
                Some(yug_git_core::FileEntrySnapshot {
                    mode: "100644".to_owned(),
                    object_id: base_m_oid,
                })
            );

            assert_eq!(mismatch.differences[3].expected, Some(expected_z));
            assert_eq!(
                mismatch.differences[3].actual,
                Some(yug_git_core::FileEntrySnapshot {
                    mode: "100644".to_owned(),
                    object_id: actual_z_oid,
                })
            );
        }
        other => panic!("expected verification mismatch, got {other:?}"),
    }
}

#[cfg(unix)]
#[test]
fn file_mode_change_verification_matches_and_detects_hook_mode_changes() {
    use std::os::unix::fs::PermissionsExt;

    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo-mode");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "script.sh", "#!/bin/sh\necho hi\n", "add script");
    sandbox.commit_file(&repo, "keep.sh", "#!/bin/sh\necho keep\n", "add keep");
    sandbox.commit_file(&repo, "note.txt", "v1\n", "add note");

    let script_oid = sandbox
        .git_ok(&repo, &["rev-parse", "HEAD:script.sh"])
        .trim()
        .to_owned();
    let keep_oid = sandbox
        .git_ok(&repo, &["rev-parse", "HEAD:keep.sh"])
        .trim()
        .to_owned();

    // 1) Pure mode change 100644 -> 100755 matches verification
    let mut perms = fs::metadata(repo.join("script.sh")).unwrap().permissions();
    perms.set_mode(0o755);
    fs::set_permissions(repo.join("script.sh"), perms).unwrap();

    let mut service = service(&sandbox);
    let wt = service.open_folder(&repo).expect("open repo");
    let preview = make_preview(&service, &wt, "设置可执行权限", &["script.sh"]);
    let result = service
        .commit(&wt, CommitRequest::new(preview))
        .expect("mode change commit succeeds");
    assert_eq!(result.committed.verification, CommitVerification::Matched);
    assert!(sandbox
        .ls_tree_line(&repo, "HEAD", "script.sh")
        .unwrap()
        .starts_with("100755 blob "));

    // 2) Hook reverts selected script.sh mode back to 100755 and flips unselected keep.sh to 100755
    let hooks = set_hooks(&sandbox, &repo, "hooks-mode");
    sandbox.install_hook(
        std::path::Path::new(&hooks),
        "pre-commit",
        "#!/bin/sh\nchmod +x script.sh keep.sh\ngit add -- script.sh keep.sh\nexit 0\n",
    );
    let mut perms = fs::metadata(repo.join("script.sh")).unwrap().permissions();
    perms.set_mode(0o644);
    fs::set_permissions(repo.join("script.sh"), perms).unwrap();
    fs::write(repo.join("note.txt"), "v2\n").unwrap();

    let preview = make_preview(&service, &wt, "移除可执行权限", &["script.sh", "note.txt"]);
    let result = service
        .commit(&wt, CommitRequest::new(preview))
        .expect("commit with hook mode changes succeeds");
    match &result.committed.verification {
        CommitVerification::Mismatched(mismatch) => {
            let paths: Vec<&str> = mismatch
                .differences
                .iter()
                .map(|diff| diff.path.as_str())
                .collect();
            assert_eq!(paths, vec!["keep.sh", "script.sh"]);

            assert_eq!(
                mismatch.differences[0].expected,
                Some(yug_git_core::FileEntrySnapshot {
                    mode: "100644".to_owned(),
                    object_id: keep_oid.clone(),
                })
            );
            assert_eq!(
                mismatch.differences[0].actual,
                Some(yug_git_core::FileEntrySnapshot {
                    mode: "100755".to_owned(),
                    object_id: keep_oid,
                })
            );

            assert_eq!(
                mismatch.differences[1].expected,
                Some(yug_git_core::FileEntrySnapshot {
                    mode: "100644".to_owned(),
                    object_id: script_oid.clone(),
                })
            );
            assert_eq!(
                mismatch.differences[1].actual,
                Some(yug_git_core::FileEntrySnapshot {
                    mode: "100755".to_owned(),
                    object_id: script_oid,
                })
            );
        }
        other => panic!("expected mode verification mismatch, got {other:?}"),
    }
}
