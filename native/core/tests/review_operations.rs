mod common;

use std::fs;
use common::TestSandbox;
use yug_git_core::{DiffComparison, DiffContent, ErrorKind, WorkspaceService};

fn service(sandbox: &TestSandbox) -> WorkspaceService {
    let dir = sandbox.path("appdata");
    fs::create_dir_all(&dir).unwrap();
    WorkspaceService::with_git(dir.join("settings.json"), sandbox.git_cli()).unwrap()
}

#[test]
fn discard_one_hunk_preserves_other_hunk_and_staged_changes() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    let baseline: Vec<String> = (1..=30).map(|n| format!("line {n}")).collect();
    let content = |lines: &[String]| format!("{}\n", lines.join("\n"));
    sandbox.commit_file(&repo, "file.txt", &content(&baseline), "base");
    sandbox.commit_file(&repo, "other.txt", "base\n", "other");
    fs::write(repo.join("other.txt"), "staged\n").unwrap();
    sandbox.git_ok(&repo, &["add", "--", "other.txt"]);
    let mut changed = baseline.clone();
    changed[2] = "changed first".into();
    changed[25] = "changed second".into();
    fs::write(repo.join("file.txt"), content(&changed)).unwrap();
    let mut service = service(&sandbox);
    let worktree = service.open_folder(&repo).unwrap();
    let head = sandbox.git_ok(&repo, &["rev-parse", "HEAD"]);
    let head = head.trim();
    let diff = service.file_diff_for_preview(&worktree, "file.txt", DiffComparison::HeadToWorktree, false, false).unwrap();
    let DiffContent::Text { patch, truncated: false } = diff.content else { panic!("expected full patch") };
    assert_eq!(patch.lines().filter(|l| l.starts_with("@@ ")).count(), 2);
    let index = sandbox.git_ok(&repo, &["ls-files", "--stage"]);
    service.discard_hunk(&worktree, "file.txt", "main", head, &patch, 0, false).unwrap();
    changed[2] = baseline[2].clone();
    assert_eq!(fs::read_to_string(repo.join("file.txt")).unwrap(), content(&changed));
    assert_eq!(sandbox.git_ok(&repo, &["ls-files", "--stage"]), index);
    let err = service.discard_hunk(&worktree, "file.txt", "main", head, &patch, 1, false).unwrap_err();
    assert_eq!(err.kind(), ErrorKind::VersionChanged);
    assert_eq!(fs::read_to_string(repo.join("file.txt")).unwrap(), content(&changed));
}

#[test]
fn revert_creates_new_commit_and_rejects_dirty_worktree() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "file.txt", "base\n", "base");
    sandbox.commit_file(&repo, "file.txt", "changed\n", "change");
    let head = sandbox.git_ok(&repo, &["rev-parse", "HEAD"]);
    let head = head.trim();
    let mut service = service(&sandbox);
    let worktree = service.open_folder(&repo).unwrap();
    fs::write(repo.join("untracked.txt"), "do not lose\n").unwrap();
    assert!(service.revert_commit(&worktree, "main", head, head).is_err());
    assert_eq!(fs::read_to_string(repo.join("untracked.txt")).unwrap(), "do not lose\n");
    fs::remove_file(repo.join("untracked.txt")).unwrap();
    service.revert_commit(&worktree, "main", head, head).unwrap();
    assert_eq!(sandbox.git_ok(&repo, &["rev-parse", "HEAD^"]).trim(), head);
    assert_eq!(fs::read_to_string(repo.join("file.txt")).unwrap(), "base\n");
}

#[test]
fn clone_rejects_unsafe_transport_and_existing_destination() {
    let sandbox = TestSandbox::new();
    let existing = sandbox.path("existing");
    fs::create_dir_all(&existing).unwrap();
    fs::write(existing.join("keep.txt"), "keep").unwrap();
    let service = service(&sandbox);
    assert!(service.clone_repository("https://example.invalid/repo.git", existing.to_str().unwrap()).is_err());
    assert!(service.clone_repository("ext::sh -c bad", sandbox.path("new").to_str().unwrap()).is_err());
    assert_eq!(fs::read_to_string(existing.join("keep.txt")).unwrap(), "keep");
    assert!(!sandbox.path("new").exists());
}
