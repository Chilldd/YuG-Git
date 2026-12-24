mod common;

use std::fs;

use common::TestSandbox;
use yug_git_core::{
    CommitFileAction, CommitPathAction, CommitRefresh, CommitRequest, CommitResult,
    CommitSelection, CommitVerification, FileState, HistoryRequest, HistoryScope, StatusCode,
    WorkspaceService, Worktree,
};

fn service(sandbox: &TestSandbox) -> WorkspaceService {
    let dir = sandbox.path("appdata");
    fs::create_dir_all(&dir).expect("create appdata directory");
    WorkspaceService::with_git(dir.join("settings.json"), sandbox.git_cli()).expect("load service")
}

fn preview(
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

fn commit(
    service: &WorkspaceService,
    worktree: &Worktree,
    preview: yug_git_core::CommitPreview,
) -> CommitResult {
    service
        .commit(worktree, CommitRequest::new(preview))
        .expect("commit selected files")
}

fn overview_statuses(overview: &yug_git_core::WorkspaceOverview) -> Vec<(String, FileState)> {
    overview
        .files
        .iter()
        .map(|file| (file.path.clone(), file.state.clone()))
        .collect()
}

#[test]
fn commits_only_selected_files_and_preserves_other_staged_changes() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "a.txt", "a1\n", "initial");
    sandbox.commit_file(&repo, "b.txt", "b1\n", "b");
    let old_head = sandbox.rev_parse_head(&repo).expect("initial head");

    fs::write(repo.join("a.txt"), "a2\n").expect("write staged a");
    sandbox.git_ok(&repo, &["add", "--", "a.txt"]);
    fs::write(repo.join("b.txt"), "b2\n").expect("write unstaged b");
    fs::write(repo.join("c.txt"), "c2\n").expect("write untracked c");

    let a_index_before = sandbox
        .index_stage_line(&repo, "a.txt")
        .expect("a staged entry");
    let a_blob_before = sandbox.index_blob(&repo, "a.txt").expect("a staged bytes");
    assert_eq!(a_blob_before, b"a2\n");

    let mut service = service(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let overview = service.overview(&worktree).expect("overview");
    assert_eq!(
        overview_statuses(&overview),
        vec![
            (
                "a.txt".to_owned(),
                FileState::Changed {
                    index: StatusCode::Modified,
                    worktree: StatusCode::Unchanged,
                }
            ),
            (
                "b.txt".to_owned(),
                FileState::Changed {
                    index: StatusCode::Unchanged,
                    worktree: StatusCode::Modified,
                }
            ),
            ("c.txt".to_owned(), FileState::Untracked),
        ]
    );

    let message = "提交 B 和 C\n\n保留 A 的暂存版本";
    let b_index_before = sandbox.index_stage_line(&repo, "b.txt");
    let preview = preview(&service, &worktree, message, &["b.txt", "c.txt"]);
    assert_eq!(&preview.worktree_id, worktree.id());
    assert_eq!(preview.branch, "main");
    assert_eq!(preview.head.as_deref(), Some(old_head.as_str()));
    assert_eq!(preview.message, message);
    assert_eq!(preview.files.len(), 2);
    let b_preview = &preview.files[0];
    assert_eq!(b_preview.path, "b.txt");
    assert_eq!(b_preview.action, CommitFileAction::Modified);
    assert_eq!(b_preview.paths.len(), 1);
    assert_eq!(b_preview.paths[0].action, CommitPathAction::Modified);
    assert!(b_preview.paths[0].staged.is_some());
    assert!(b_preview.paths[0].worktree.is_some());
    let c_preview = &preview.files[1];
    assert_eq!(c_preview.path, "c.txt");
    assert_eq!(c_preview.action, CommitFileAction::Added);
    assert!(c_preview.paths[0].staged.is_none());
    let c_preview_oid = c_preview.paths[0]
        .worktree
        .as_ref()
        .unwrap()
        .object_id
        .clone();
    let b_preview_oid = b_preview.paths[0]
        .worktree
        .as_ref()
        .unwrap()
        .object_id
        .clone();
    assert_eq!(
        sandbox.index_stage_line(&repo, "a.txt").as_deref(),
        Some(a_index_before.as_str())
    );
    assert_eq!(sandbox.index_stage_line(&repo, "b.txt"), b_index_before);
    assert_eq!(sandbox.index_stage_line(&repo, "c.txt"), None);

    let result = commit(&service, &worktree, preview);
    let commit_id = result.commit_id().to_owned();
    assert_eq!(result.committed.branch, "main");
    assert_eq!(result.committed.parent_ids, vec![old_head.clone()]);
    assert_eq!(result.committed.verification, CommitVerification::Matched);
    assert_ne!(result.commit_id(), old_head);
    assert_eq!(
        sandbox.rev_parse_head(&repo).as_deref(),
        Some(commit_id.as_str())
    );
    let refreshed = match result.refresh {
        CommitRefresh::Refreshed(overview) => overview,
        CommitRefresh::Failed(error) => panic!("refresh failed: {error}"),
    };
    assert_eq!(
        refreshed
            .files
            .iter()
            .map(|file| file.path.as_str())
            .collect::<Vec<_>>(),
        vec!["a.txt"]
    );
    assert_eq!(
        sandbox.index_stage_line(&repo, "a.txt"),
        Some(a_index_before)
    );
    assert_eq!(sandbox.index_blob(&repo, "a.txt"), Some(b"a2\n".to_vec()));
    assert_eq!(sandbox.index_blob(&repo, "b.txt"), Some(b"b2\n".to_vec()));
    assert_eq!(sandbox.index_blob(&repo, "c.txt"), Some(b"c2\n".to_vec()));
    assert_eq!(fs::read(repo.join("b.txt")).unwrap(), b"b2\n");
    assert_eq!(fs::read(repo.join("c.txt")).unwrap(), b"c2\n");
    let b_tree = sandbox.ls_tree_line(&repo, &commit_id, "b.txt").unwrap();
    assert_eq!(b_tree.split_whitespace().nth(2).unwrap(), b_preview_oid);
    let c_tree = sandbox.ls_tree_line(&repo, &commit_id, "c.txt").unwrap();
    assert_eq!(c_tree.split_whitespace().nth(2).unwrap(), c_preview_oid);
    // 直接用真实 Git 核对新提交树：只包含 B、C 的改动，A 仍是 HEAD 旧内容。
    let show_a = sandbox.git(&repo, &["cat-file", "blob", &format!("{commit_id}:a.txt")]);
    assert!(show_a.status.success());
    assert_eq!(show_a.stdout, b"a1\n");
    let show_b = sandbox.git(&repo, &["cat-file", "blob", &format!("{commit_id}:b.txt")]);
    assert_eq!(show_b.stdout, b"b2\n");
    let show_c = sandbox.git(&repo, &["cat-file", "blob", &format!("{commit_id}:c.txt")]);
    assert_eq!(show_c.stdout, b"c2\n");

    let detail = service
        .commit_detail(&worktree, &commit_id, None)
        .expect("commit detail");
    assert_eq!(detail.commit.message, message);
    assert_eq!(detail.commit.parent_ids, vec![old_head]);
    let mut changed: Vec<(String, yug_git_core::CommitFileStatus)> = detail
        .files
        .into_iter()
        .map(|file| (file.path, file.status))
        .collect();
    changed.sort_by(|left, right| left.0.cmp(&right.0));
    assert_eq!(
        changed,
        vec![
            ("b.txt".to_owned(), yug_git_core::CommitFileStatus::Modified),
            ("c.txt".to_owned(), yug_git_core::CommitFileStatus::Added),
        ]
    );
    let history = service
        .history(
            &worktree,
            HistoryRequest {
                start_commit: None,
                scope: HistoryScope::CurrentHead,
                query: None,
                offset: 0,
                limit: 10,
            },
        )
        .expect("history");
    assert_eq!(history.commits.len(), 3);
    assert_eq!(history.commits[0].message, message);
    assert_eq!(history.commits[0].id, commit_id);
}

#[test]
fn two_layer_file_is_rejected_while_other_file_can_be_committed() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "a.txt", "a1\n", "initial");
    sandbox.commit_file(&repo, "b.txt", "b1\n", "b");

    fs::write(repo.join("a.txt"), "a2 staged\n").expect("write staged a");
    sandbox.git_ok(&repo, &["add", "--", "a.txt"]);
    fs::write(repo.join("a.txt"), "a3 unstaged\n").expect("write unstaged a");
    fs::write(repo.join("b.txt"), "b2\n").expect("write b");

    let mut service = service(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let a_diff_head_index = service
        .file_diff(
            &worktree,
            "a.txt",
            yug_git_core::DiffComparison::HeadToIndex,
            false,
        )
        .expect("head to index diff");
    let a_diff_index_worktree = service
        .file_diff(
            &worktree,
            "a.txt",
            yug_git_core::DiffComparison::IndexToWorktree,
            false,
        )
        .expect("index to worktree diff");
    assert!(matches!(
        a_diff_head_index.content,
        yug_git_core::DiffContent::Text { ref patch, .. } if patch.contains("+a2 staged")
    ));
    assert!(matches!(
        a_diff_index_worktree.content,
        yug_git_core::DiffContent::Text { ref patch, .. } if patch.contains("+a3 unstaged")
    ));

    let error = service
        .preview_commit(
            &worktree,
            CommitSelection {
                message: "只提交 A".to_owned(),
                paths: vec!["a.txt".to_owned()],
                amend: false,
            },
        )
        .expect_err("two-layer file must be rejected");
    assert_eq!(error.kind(), yug_git_core::ErrorKind::InvalidRequest);
    assert!(error.reason().contains("暂存区和工作区都有变化"));

    let a_index_before = sandbox.index_stage_line(&repo, "a.txt");
    let a_blob_before = sandbox.index_blob(&repo, "a.txt");
    let preview = preview(&service, &worktree, "只提交 B", &["b.txt"]);
    let result = commit(&service, &worktree, preview);
    assert_eq!(result.committed.verification, CommitVerification::Matched);
    assert_eq!(sandbox.index_stage_line(&repo, "a.txt"), a_index_before);
    assert_eq!(sandbox.index_blob(&repo, "a.txt"), a_blob_before);
    assert_eq!(
        sandbox.index_blob(&repo, "a.txt"),
        Some(b"a2 staged\n".to_vec())
    );
    assert_eq!(fs::read(repo.join("a.txt")).unwrap(), b"a3 unstaged\n");
    assert_eq!(sandbox.index_blob(&repo, "b.txt"), Some(b"b2\n".to_vec()));

    // 工作区改回 HEAD 后，暂存版本仍是一层变化但工作区相对暂存仍是变化，继续拒绝。
    fs::write(repo.join("a.txt"), "a1\n").expect("revert a worktree to head");
    let overview = service.overview(&worktree).expect("overview after revert");
    let a_file = overview
        .files
        .iter()
        .find(|file| file.path == "a.txt")
        .unwrap();
    assert_eq!(
        a_file.state,
        FileState::Changed {
            index: StatusCode::Modified,
            worktree: StatusCode::Modified,
        }
    );
    assert!(!a_file.is_committable());
    let head_index = service
        .file_diff(
            &worktree,
            "a.txt",
            yug_git_core::DiffComparison::HeadToIndex,
            false,
        )
        .expect("head to index after revert");
    assert!(matches!(
        head_index.content,
        yug_git_core::DiffContent::Text { ref patch, .. } if patch.contains("+a2 staged")
    ));
    assert_eq!(
        sandbox.index_blob(&repo, "a.txt"),
        Some(b"a2 staged\n".to_vec())
    );
    assert_eq!(fs::read(repo.join("a.txt")).unwrap(), b"a1\n");
    let file = overview
        .files
        .iter()
        .find(|file| file.path == "a.txt")
        .unwrap();
    assert_eq!(
        file.eligibility.block_reason(),
        Some(yug_git_core::CommitBlockReason::TwoLayerChanges)
    );
}

#[test]
fn first_commit_supports_root_files_special_names_binary_and_multiline_message() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("empty-repo");
    sandbox.init_repo(&repo);
    fs::write(repo.join("root.txt"), "root\n").unwrap();
    fs::create_dir_all(repo.join("目录")).unwrap();
    fs::write(repo.join("目录/中文 [方括号] 空格.txt"), "中文内容\n").unwrap();
    fs::write(repo.join("-dash.txt"), "dash\n").unwrap();
    fs::write(repo.join("binary.bin"), [0u8, 1, 2, 255, 10]).unwrap();
    fs::write(repo.join("only-preview.txt"), "not selected\n").unwrap();

    let mut service = service(&sandbox);
    let worktree = service.open_folder(&repo).expect("open empty repo");
    let preview = preview(
        &service,
        &worktree,
        "首次提交\n\n包含中文与二进制",
        &[
            "root.txt",
            "目录/中文 [方括号] 空格.txt",
            "-dash.txt",
            "binary.bin",
        ],
    );
    assert!(preview.head.is_none());
    assert_eq!(preview.branch, "main");
    assert_eq!(preview.files.len(), 4);
    assert!(preview
        .files
        .iter()
        .all(|file| file.action == CommitFileAction::Added));
    let result = commit(&service, &worktree, preview);
    assert_eq!(result.committed.parent_ids, Vec::<String>::new());
    assert_eq!(result.committed.verification, CommitVerification::Matched);
    assert_eq!(
        sandbox.rev_parse_head(&repo).as_deref(),
        Some(result.commit_id())
    );
    let tree = sandbox.git_ok(
        &repo,
        &[
            "-c",
            "core.quotePath=false",
            "ls-tree",
            "-r",
            "--name-only",
            result.commit_id(),
        ],
    );
    let mut tree_paths: Vec<&str> = tree.lines().collect();
    tree_paths.sort_unstable();
    assert_eq!(
        tree_paths,
        vec![
            "-dash.txt",
            "binary.bin",
            "root.txt",
            "目录/中文 [方括号] 空格.txt"
        ]
    );
    assert_eq!(
        sandbox
            .ls_tree_line(&repo, result.commit_id(), "binary.bin")
            .unwrap()
            .split_whitespace()
            .nth(2)
            .unwrap(),
        sandbox
            .index_stage_line(&repo, "binary.bin")
            .unwrap()
            .split_whitespace()
            .nth(1)
            .unwrap()
    );
    let detail = service
        .commit_detail(&worktree, result.commit_id(), None)
        .expect("commit detail first");
    assert_eq!(detail.commit.message, "首次提交\n\n包含中文与二进制");
    assert_eq!(detail.base, yug_git_core::CommitBase::EmptyTree);
    assert_eq!(detail.files.len(), 4);
    let status_after = sandbox.status_porcelain(&repo);
    assert!(status_after.contains("? only-preview.txt"));
    assert!(!status_after.contains("root.txt"));
    assert_eq!(
        sandbox.index_blob(&repo, "-dash.txt"),
        Some(b"dash\n".to_vec())
    );
    assert_eq!(
        sandbox.index_blob(&repo, "binary.bin"),
        Some(vec![0u8, 1, 2, 255, 10])
    );
}

#[test]
fn rename_commits_both_endpoints_and_preserves_other_staged_changes() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(
        &repo,
        "old [名称].txt",
        "line1\nline2\nline3\nline4\n",
        "initial old",
    );
    sandbox.commit_file(&repo, "keep.txt", "keep1\n", "initial keep");
    sandbox.git_ok(&repo, &["mv", "--", "old [名称].txt", "新 名称.txt"]);
    fs::write(repo.join("keep.txt"), "keep2 staged\n").unwrap();
    sandbox.git_ok(&repo, &["add", "--", "keep.txt"]);
    let keep_index_before = sandbox.index_stage_line(&repo, "keep.txt");

    let mut service = service(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let overview = service.overview(&worktree).expect("overview");
    let rename = overview
        .files
        .iter()
        .find(|file| file.path == "新 名称.txt")
        .expect("rename status");
    assert_eq!(rename.original_path.as_deref(), Some("old [名称].txt"));
    assert!(rename.is_committable());

    let preview = preview(&service, &worktree, "只提交重命名", &["新 名称.txt"]);
    assert_eq!(preview.files.len(), 1);
    let rename_preview = &preview.files[0];
    assert_eq!(rename_preview.action, CommitFileAction::Renamed);
    assert_eq!(
        rename_preview.original_path.as_deref(),
        Some("old [名称].txt")
    );
    assert_eq!(rename_preview.paths.len(), 2);
    assert_eq!(rename_preview.paths[0].path, "old [名称].txt");
    assert_eq!(rename_preview.paths[0].action, CommitPathAction::Deleted);
    assert!(rename_preview.paths[0].staged.is_none());
    assert!(rename_preview.paths[0].worktree.is_none());
    assert_eq!(rename_preview.paths[1].path, "新 名称.txt");
    assert_eq!(rename_preview.paths[1].action, CommitPathAction::Added);
    assert!(rename_preview.paths[1].staged.is_some());
    assert!(rename_preview.paths[1].worktree.is_some());
    let new_oid = rename_preview.paths[1]
        .worktree
        .as_ref()
        .unwrap()
        .object_id
        .clone();

    let result = commit(&service, &worktree, preview);
    assert_eq!(result.committed.verification, CommitVerification::Matched);
    let commit_id = result.commit_id();
    assert!(sandbox
        .ls_tree_line(&repo, commit_id, "old [名称].txt")
        .is_none());
    let new_tree = sandbox
        .ls_tree_line(&repo, commit_id, "新 名称.txt")
        .expect("new path in tree");
    assert_eq!(new_tree.split_whitespace().nth(2).unwrap(), new_oid);
    assert!(sandbox.index_stage_line(&repo, "old [名称].txt").is_none());
    assert!(sandbox.index_stage_line(&repo, "新 名称.txt").is_some());
    assert_eq!(
        sandbox.index_stage_line(&repo, "keep.txt"),
        keep_index_before
    );
    assert_eq!(
        sandbox.index_blob(&repo, "keep.txt"),
        Some(b"keep2 staged\n".to_vec())
    );
    assert_eq!(
        sandbox
            .git(
                &repo,
                &["cat-file", "blob", &format!("{commit_id}:keep.txt")]
            )
            .stdout,
        b"keep1\n"
    );
    let detail = service
        .commit_detail(&worktree, commit_id, None)
        .expect("rename detail");
    assert_eq!(detail.files.len(), 1);
    assert_eq!(detail.files[0].path, "新 名称.txt");
    assert_eq!(
        detail.files[0].original_path.as_deref(),
        Some("old [名称].txt")
    );
    assert_eq!(
        detail.files[0].status,
        yug_git_core::CommitFileStatus::Renamed
    );
}

#[test]
fn commits_staged_and_worktree_deletions_without_touching_other_staged_file() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "staged-del.txt", "staged delete\n", "initial");
    sandbox.commit_file(&repo, "worktree-del.txt", "worktree delete\n", "second");
    sandbox.commit_file(&repo, "keep.txt", "keep1\n", "third");
    sandbox.git_ok(&repo, &["rm", "--", "staged-del.txt"]);
    fs::remove_file(repo.join("worktree-del.txt")).unwrap();
    fs::write(repo.join("keep.txt"), "keep2 staged\n").unwrap();
    sandbox.git_ok(&repo, &["add", "--", "keep.txt"]);
    let keep_index_before = sandbox.index_stage_line(&repo, "keep.txt");

    let mut service = service(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let preview = preview(
        &service,
        &worktree,
        "提交两个删除",
        &["staged-del.txt", "worktree-del.txt"],
    );
    assert_eq!(preview.files.len(), 2);
    for file in &preview.files {
        assert_eq!(file.action, CommitFileAction::Deleted);
        assert_eq!(file.paths.len(), 1);
        assert_eq!(file.paths[0].action, CommitPathAction::Deleted);
        assert!(file.paths[0].worktree.is_none());
    }
    assert!(preview.files[0].paths[0].staged.is_none());
    assert!(preview.files[1].paths[0].staged.is_some());

    let result = commit(&service, &worktree, preview);
    assert_eq!(result.committed.verification, CommitVerification::Matched);
    let commit_id = result.commit_id();
    assert!(sandbox
        .ls_tree_line(&repo, commit_id, "staged-del.txt")
        .is_none());
    assert!(sandbox
        .ls_tree_line(&repo, commit_id, "worktree-del.txt")
        .is_none());
    assert!(sandbox.index_stage_line(&repo, "staged-del.txt").is_none());
    assert!(sandbox
        .index_stage_line(&repo, "worktree-del.txt")
        .is_none());
    assert!(!repo.join("staged-del.txt").exists());
    assert!(!repo.join("worktree-del.txt").exists());
    assert_eq!(
        sandbox.index_stage_line(&repo, "keep.txt"),
        keep_index_before
    );
    assert_eq!(
        sandbox.index_blob(&repo, "keep.txt"),
        Some(b"keep2 staged\n".to_vec())
    );
}

#[test]
fn literal_pathspecs_select_exact_special_names_without_matching_other_files() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "a.txt", "a1\n", "initial a");
    sandbox.commit_file(&repo, "[a].txt", "bracket1\n", "initial bracket");
    sandbox.commit_file(&repo, "中文 空格.txt", "cn1\n", "initial cn");
    sandbox.commit_file(&repo, "-dash.txt", "dash1\n", "initial dash");

    fs::write(repo.join("a.txt"), "a2 staged\n").unwrap();
    sandbox.git_ok(&repo, &["add", "--", "a.txt"]);
    fs::write(repo.join("[a].txt"), "bracket2 selected\n").unwrap();
    fs::write(repo.join("中文 空格.txt"), "cn2 unselected\n").unwrap();
    fs::write(repo.join("-dash.txt"), "dash2 selected\n").unwrap();
    fs::write(repo.join("-新 文件.txt"), "new dash\n").unwrap();
    let a_index_before = sandbox.index_stage_line(&repo, "a.txt");

    let mut service = service(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let preview = preview(
        &service,
        &worktree,
        "字面路径选择",
        &["[a].txt", "-dash.txt", "-新 文件.txt"],
    );
    let result = commit(&service, &worktree, preview);
    assert_eq!(result.committed.verification, CommitVerification::Matched);
    let commit_id = result.commit_id();
    assert_eq!(
        sandbox
            .git(&repo, &["cat-file", "blob", &format!("{commit_id}:a.txt")])
            .stdout,
        b"a1\n"
    );
    assert_eq!(
        sandbox
            .git(
                &repo,
                &["cat-file", "blob", &format!("{commit_id}:[a].txt")]
            )
            .stdout,
        b"bracket2 selected\n"
    );
    assert_eq!(
        sandbox
            .git(
                &repo,
                &["cat-file", "blob", &format!("{commit_id}:-dash.txt")]
            )
            .stdout,
        b"dash2 selected\n"
    );
    assert_eq!(
        sandbox
            .git(
                &repo,
                &["cat-file", "blob", &format!("{commit_id}:-新 文件.txt")]
            )
            .stdout,
        b"new dash\n"
    );
    assert_eq!(
        sandbox
            .git(
                &repo,
                &["cat-file", "blob", &format!("{commit_id}:中文 空格.txt")]
            )
            .stdout,
        b"cn1\n"
    );
    assert_eq!(sandbox.index_stage_line(&repo, "a.txt"), a_index_before);
    assert_eq!(fs::read(repo.join("a.txt")).unwrap(), b"a2 staged\n");
    assert_eq!(
        fs::read(repo.join("中文 空格.txt")).unwrap(),
        b"cn2 unselected\n"
    );
    let status = sandbox.status_porcelain(&repo);
    assert!(status.contains("1 M. N...") && status.contains("a.txt"));
    assert!(status.contains("中文 空格.txt"));
    assert!(!status.contains("[a].txt"));
    assert!(!status.contains("-新 文件.txt"));
}

#[test]
fn line_endings_and_filters_are_verified_through_git_content_digests() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    // 受信任的用户级全局过滤器仍正常参与摘要与提交核验；仓库本地过滤器则由执行器安全策略禁用。
    sandbox.git_ok(
        &repo,
        &["config", "--global", "filter.upper.clean", "tr a-z A-Z"],
    );
    sandbox.git_ok(&repo, &["config", "--global", "filter.upper.smudge", "cat"]);
    fs::write(
        repo.join(".gitattributes"),
        "*.txt text eol=lf\n*.up filter=upper\n",
    )
    .unwrap();
    fs::write(repo.join("crlf.txt"), "line1\nline2\n").unwrap();
    fs::write(repo.join("filter.up"), "abc\n").unwrap();
    sandbox.git_ok(
        &repo,
        &["add", "--", ".gitattributes", "crlf.txt", "filter.up"],
    );
    sandbox.git_ok(&repo, &["commit", "-m", "initial"]);

    fs::write(repo.join("crlf.txt"), b"line1\r\nline2 changed\r\n").unwrap();
    fs::write(repo.join("filter.up"), "xyz\n").unwrap();

    let mut service = service(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let preview = preview(
        &service,
        &worktree,
        "换行与过滤器",
        &["crlf.txt", "filter.up"],
    );
    for file in &preview.files {
        let worktree_preview = file.paths[0].worktree.as_ref().expect("content snapshot");
        let git_hash = sandbox.git_ok(
            &repo,
            &[
                "hash-object",
                &format!("--path={}", file.path),
                "--",
                &file.path,
            ],
        );
        assert_eq!(worktree_preview.object_id, git_hash.trim());
    }
    let crlf_preview_oid = preview.files[0].paths[0]
        .worktree
        .as_ref()
        .unwrap()
        .object_id
        .clone();
    let filter_preview_oid = preview.files[1].paths[0]
        .worktree
        .as_ref()
        .unwrap()
        .object_id
        .clone();

    let result = commit(&service, &worktree, preview);
    assert_eq!(result.committed.verification, CommitVerification::Matched);
    let commit_id = result.commit_id();
    assert_eq!(
        sandbox
            .ls_tree_line(&repo, commit_id, "crlf.txt")
            .unwrap()
            .split_whitespace()
            .nth(2)
            .unwrap(),
        crlf_preview_oid
    );
    assert_eq!(
        sandbox
            .ls_tree_line(&repo, commit_id, "filter.up")
            .unwrap()
            .split_whitespace()
            .nth(2)
            .unwrap(),
        filter_preview_oid
    );
    assert_eq!(
        sandbox
            .git(
                &repo,
                &["cat-file", "blob", &format!("{commit_id}:crlf.txt")]
            )
            .stdout,
        b"line1\nline2 changed\n"
    );
    assert_eq!(
        sandbox
            .git(
                &repo,
                &["cat-file", "blob", &format!("{commit_id}:filter.up")]
            )
            .stdout,
        b"XYZ\n"
    );
    assert_eq!(
        fs::read(repo.join("crlf.txt")).unwrap(),
        b"line1\r\nline2 changed\r\n"
    );
    assert_eq!(fs::read(repo.join("filter.up")).unwrap(), b"xyz\n");
    assert_eq!(
        sandbox
            .status_porcelain(&repo)
            .lines()
            .filter(|line| !line.starts_with('#'))
            .count(),
        0
    );
}

#[test]
fn linked_worktrees_keep_drafts_previews_and_commit_targets_isolated() {
    let sandbox = TestSandbox::new();
    let main_repo = sandbox.path("main-repo");
    sandbox.init_repo(&main_repo);
    sandbox.commit_file(&main_repo, "shared.txt", "shared1\n", "initial");
    let linked_repo = sandbox.path("linked-repo");
    let linked_arg = linked_repo.to_string_lossy().replace('\\', "/");
    sandbox.git_ok(
        &main_repo,
        &["worktree", "add", "-b", "linked", &linked_arg],
    );
    sandbox.assert_git_root_in_sandbox(&linked_repo);
    let main_head_before = sandbox.rev_parse_head(&main_repo).unwrap();

    fs::write(main_repo.join("shared.txt"), "main change\n").unwrap();
    fs::write(linked_repo.join("shared.txt"), "linked change\n").unwrap();
    fs::write(linked_repo.join("linked-new.txt"), "linked new\n").unwrap();

    let appdata = sandbox.path("appdata");
    fs::create_dir_all(&appdata).unwrap();
    let settings = appdata.join("settings.json");
    let mut service =
        WorkspaceService::with_git(&settings, sandbox.git_cli()).expect("load service");
    let main_tree = service.open_folder(&main_repo).expect("open main");
    let linked_tree = service.open_folder(&linked_repo).expect("open linked");
    assert_ne!(main_tree.id(), linked_tree.id());
    assert_ne!(main_tree.root(), linked_tree.root());

    service
        .save_draft(
            &main_tree,
            yug_git_core::CommitDraft {
                message: "主仓库草稿".to_owned(),
                selected_paths: vec!["shared.txt".to_owned()],
            },
        )
        .expect("save main draft");
    service
        .save_draft(
            &linked_tree,
            yug_git_core::CommitDraft {
                message: "关联工作树草稿".to_owned(),
                selected_paths: vec!["shared.txt".to_owned(), "linked-new.txt".to_owned()],
            },
        )
        .expect("save linked draft");
    assert_eq!(
        service.load_draft(&main_tree).unwrap().message,
        "主仓库草稿"
    );
    assert_eq!(
        service.load_draft(&linked_tree).unwrap().message,
        "关联工作树草稿"
    );
    service.set_pinned(main_tree.id(), true).expect("pin main");

    let main_preview = preview(&service, &main_tree, "提交主仓库", &["shared.txt"]);
    let linked_preview = preview(
        &service,
        &linked_tree,
        "提交关联工作树",
        &["shared.txt", "linked-new.txt"],
    );
    assert_eq!(main_preview.files.len(), 1);
    assert_eq!(linked_preview.files.len(), 2);
    assert_ne!(
        main_preview.files[0].paths[0]
            .worktree
            .as_ref()
            .unwrap()
            .object_id,
        linked_preview.files[0].paths[0]
            .worktree
            .as_ref()
            .unwrap()
            .object_id
    );

    let linked_result = commit(&service, &linked_tree, linked_preview);
    assert_eq!(
        linked_result.committed.verification,
        CommitVerification::Matched
    );
    assert_eq!(
        linked_result.committed.parent_ids,
        vec![main_head_before.clone()]
    );
    assert_eq!(
        sandbox.rev_parse_head(&main_repo),
        Some(main_head_before.clone())
    );
    assert_eq!(
        sandbox.git(&main_repo, &["show", ":shared.txt"]).stdout,
        b"shared1\n"
    );
    assert_eq!(
        fs::read(main_repo.join("shared.txt")).unwrap(),
        b"main change\n"
    );
    assert_eq!(
        sandbox.git(&linked_repo, &["show", ":shared.txt"]).stdout,
        b"linked change\n"
    );

    let main_result = commit(&service, &main_tree, main_preview);
    assert_eq!(
        main_result.committed.verification,
        CommitVerification::Matched
    );
    assert_eq!(main_result.committed.parent_ids, vec![main_head_before]);
    assert_eq!(
        sandbox.git(&main_repo, &["show", "HEAD:shared.txt"]).stdout,
        b"main change\n"
    );
    assert_eq!(
        sandbox
            .git(&linked_repo, &["show", "HEAD:shared.txt"])
            .stdout,
        b"linked change\n"
    );
    assert_eq!(
        sandbox
            .git(&linked_repo, &["show", "HEAD:linked-new.txt"])
            .stdout,
        b"linked new\n"
    );
    assert_eq!(
        service.load_draft(&main_tree).unwrap().message,
        "主仓库草稿"
    );
    assert_eq!(
        service.load_draft(&linked_tree).unwrap().message,
        "关联工作树草稿"
    );

    drop(service);
    let reopened =
        WorkspaceService::with_git(&settings, sandbox.git_cli()).expect("reload service");
    let repositories = reopened.repositories();
    assert_eq!(repositories.len(), 2);
    let first = repositories.first().unwrap();
    assert_eq!(first.id, *main_tree.id());
    assert!(first.pinned);
    assert_eq!(
        reopened.load_draft(&main_tree).unwrap().message,
        "主仓库草稿"
    );
    assert_eq!(
        reopened.load_draft(&linked_tree).unwrap().message,
        "关联工作树草稿"
    );
}

#[test]
fn commits_staged_new_file_and_staged_modification_only() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "tracked.txt", "tracked1\n", "initial");
    fs::write(repo.join("tracked.txt"), "tracked2 staged\n").unwrap();
    fs::write(repo.join("staged-new.txt"), "staged new content\n").unwrap();
    sandbox.git_ok(&repo, &["add", "--", "tracked.txt", "staged-new.txt"]);
    let tracked_entry_before = sandbox.index_stage_line(&repo, "tracked.txt");
    let new_entry_before = sandbox.index_stage_line(&repo, "staged-new.txt");

    let mut service = service(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let preview = preview(
        &service,
        &worktree,
        "暂存区新增与修改",
        &["tracked.txt", "staged-new.txt"],
    );
    assert_eq!(preview.files[0].action, CommitFileAction::Modified);
    assert_eq!(preview.files[1].action, CommitFileAction::Added);
    assert!(preview.files[0].paths[0].staged.is_some());
    assert!(preview.files[1].paths[0].staged.is_some());
    let result = commit(&service, &worktree, preview);
    assert_eq!(result.committed.verification, CommitVerification::Matched);
    let commit_id = result.commit_id();
    assert_eq!(
        sandbox
            .git(
                &repo,
                &["cat-file", "blob", &format!("{commit_id}:tracked.txt")]
            )
            .stdout,
        b"tracked2 staged\n"
    );
    assert_eq!(
        sandbox
            .git(
                &repo,
                &["cat-file", "blob", &format!("{commit_id}:staged-new.txt")]
            )
            .stdout,
        b"staged new content\n"
    );
    assert_eq!(
        sandbox.index_stage_line(&repo, "tracked.txt"),
        tracked_entry_before
    );
    assert_eq!(
        sandbox.index_stage_line(&repo, "staged-new.txt"),
        new_entry_before
    );
    assert_eq!(
        sandbox
            .status_porcelain(&repo)
            .lines()
            .filter(|line| !line.starts_with('#'))
            .count(),
        0
    );
}

#[test]
fn multi_file_commit_subprocess_count_does_not_scale_linearly_with_file_count() {
    #[derive(Debug, Clone, Copy)]
    struct SpawnCounts {
        preview_total: usize,
        commit_total: usize,
        commit_hash_object: usize,
        commit_ls_files: usize,
    }

    fn count_spawns(log: &str) -> (usize, usize, usize) {
        let mut total = 0usize;
        let mut hash_object = 0usize;
        let mut ls_files = 0usize;
        for line in log.lines() {
            if line.trim().is_empty() {
                continue;
            }
            total += 1;
            let mut tokens = line.split_whitespace();
            let mut subcmd = "";
            while let Some(token) = tokens.next() {
                if token == "-c" || token == "-C" {
                    let _ = tokens.next();
                    continue;
                }
                if !token.starts_with('-') {
                    subcmd = token;
                    break;
                }
            }
            match subcmd {
                "hash-object" => hash_object += 1,
                "ls-files" => ls_files += 1,
                _ => {}
            }
        }
        (total, hash_object, ls_files)
    }

    fn run_counting_commit(modified_count: usize, untracked_count: usize) -> SpawnCounts {
        let sandbox = TestSandbox::new();
        let repo = sandbox.path("repo");
        sandbox.init_repo(&repo);

        let mut selected = Vec::with_capacity(modified_count + untracked_count);
        for index in 0..modified_count {
            let relative = format!("tracked/file_{index:02}.txt");
            let full = repo.join(&relative);
            fs::create_dir_all(full.parent().expect("parent")).unwrap();
            fs::write(&full, format!("initial {index}\n")).unwrap();
            selected.push(relative);
        }
        sandbox.git_ok(&repo, &["add", "."]);
        sandbox.git_ok(&repo, &["commit", "-m", "initial"]);

        for index in 0..modified_count {
            let relative = format!("tracked/file_{index:02}.txt");
            fs::write(repo.join(&relative), format!("modified {index}\n")).unwrap();
        }
        for index in 0..untracked_count {
            let relative = format!("untracked/new_{index:02}.txt");
            let full = repo.join(&relative);
            fs::create_dir_all(full.parent().expect("parent")).unwrap();
            fs::write(&full, format!("untracked {index}\n")).unwrap();
            selected.push(relative);
        }

        let log_file = sandbox.path("git-spawns.log");
        let wrapper = if cfg!(windows) {
            let path = sandbox.path("git-wrapper.cmd");
            let lock_dir = sandbox.path("git-spawns.lock");
            let script = format!(
                "@echo off\r\n:acquire\r\nmkdir \"{}\" 2>nul\r\nif errorlevel 1 goto acquire\r\necho %*>>\"{}\"\r\nrmdir \"{}\"\r\ngit %*\r\n",
                lock_dir.display(),
                log_file.display(),
                lock_dir.display()
            );
            fs::write(&path, script).unwrap();
            path
        } else {
            let path = sandbox.path("git-wrapper.sh");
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

        let appdata = sandbox.path("appdata");
        fs::create_dir_all(&appdata).unwrap();
        let service = WorkspaceService::with_git(
            appdata.join("settings.json"),
            sandbox.git_cli_with_program(&wrapper),
        )
        .expect("load service");
        let worktree = service.open_folder(&repo).expect("open repo");
        fs::write(&log_file, b"").unwrap();

        let commit_preview = service
            .preview_commit(
                &worktree,
                CommitSelection {
                    message: "batch commit spawn regression".to_owned(),
                    paths: selected,
                    amend: false,
                },
            )
            .expect("preview commit");
        let preview_log = fs::read_to_string(&log_file).expect("read preview spawn log");
        let (preview_total, _, _) = count_spawns(&preview_log);

        fs::write(&log_file, b"").unwrap();
        let result = service
            .commit(&worktree, CommitRequest::new(commit_preview))
            .expect("commit selected files");
        assert_eq!(result.committed.verification, CommitVerification::Matched);

        let commit_log = fs::read_to_string(&log_file).expect("read commit spawn log");
        let (commit_total, commit_hash_object, commit_ls_files) = count_spawns(&commit_log);
        SpawnCounts {
            preview_total,
            commit_total,
            commit_hash_object,
            commit_ls_files,
        }
    }

    let small = run_counting_commit(1, 1);
    let large = run_counting_commit(30, 20);

    assert!(
        large.commit_total <= 15,
        "expected <= 15 git spawns in commit phase for 50-file commit with untracked files, got {}",
        large.commit_total
    );
    assert!(
        large.preview_total + large.commit_total <= 25,
        "expected <= 25 total git spawns (preview={} + commit={})",
        large.preview_total,
        large.commit_total
    );
    assert!(
        large.preview_total + large.commit_total <= 15,
        "expected <= 15 total git spawns for preview + commit, got {} (preview={} + commit={})",
        large.preview_total + large.commit_total,
        large.preview_total,
        large.commit_total
    );
    assert!(
        large.commit_hash_object <= 1,
        "expected <= 1 git hash-object spawn in commit phase, got {}",
        large.commit_hash_object
    );
    assert!(
        large.commit_ls_files <= 3,
        "expected <= 3 git ls-files spawns in commit phase, got {}",
        large.commit_ls_files
    );
    assert_eq!(
        large.preview_total, small.preview_total,
        "preview git spawn count must not scale with file count (small={}, large={})",
        small.preview_total, large.preview_total
    );
    assert_eq!(
        large.commit_total, small.commit_total,
        "commit git spawn count must not scale with file count (small={}, large={})",
        small.commit_total, large.commit_total
    );
}

#[test]
fn failed_commit_rolls_back_multiple_untracked_intents_in_single_update_index() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo-rollback-batch");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "base.txt", "base\n", "initial");

    let hooks_dir = sandbox.path("hooks-batch-rollback");
    fs::create_dir_all(&hooks_dir).unwrap();
    sandbox.git_ok(
        &repo,
        &[
            "config",
            "--global",
            "core.hooksPath",
            &hooks_dir.to_string_lossy().replace('\\', "/"),
        ],
    );
    sandbox.install_hook(
        &hooks_dir,
        "pre-commit",
        "#!/bin/sh\nprintf 'hook modified\\n' > untracked/new_00.txt\nexit 1\n",
    );

    const UNTRACKED_COUNT: usize = 20;
    let mut selected = Vec::with_capacity(UNTRACKED_COUNT);
    for index in 0..UNTRACKED_COUNT {
        let relative = format!("untracked/new_{index:02}.txt");
        let full = repo.join(&relative);
        fs::create_dir_all(full.parent().expect("parent")).unwrap();
        fs::write(&full, format!("untracked {index}\n")).unwrap();
        selected.push(relative);
    }

    let log_file = sandbox.path("rollback-spawns.log");
    let wrapper = if cfg!(windows) {
        let path = sandbox.path("git-rollback-wrapper.cmd");
        let script = format!(
            "@echo off\r\necho %*>>\"{}\"\r\ngit %*\r\n",
            log_file.display()
        );
        fs::write(&path, script).unwrap();
        path
    } else {
        let path = sandbox.path("git-rollback-wrapper.sh");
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

    let appdata = sandbox.path("appdata");
    fs::create_dir_all(&appdata).unwrap();
    let service = WorkspaceService::with_git(
        appdata.join("settings.json"),
        sandbox.git_cli_with_program(&wrapper),
    )
    .expect("load service");
    let worktree = service.open_folder(&repo).expect("open repo");
    let commit_preview = service
        .preview_commit(
            &worktree,
            CommitSelection {
                message: "batch rollback test".to_owned(),
                paths: selected.clone(),
                amend: false,
            },
        )
        .expect("preview commit");

    fs::write(&log_file, b"").unwrap();
    let error = service
        .commit(&worktree, CommitRequest::new(commit_preview))
        .expect_err("pre-commit hook failure must reject commit");
    assert_eq!(error.kind(), yug_git_core::ErrorKind::GitCommandFailed);
    // 被 hook 改写的文件保留在暂存区并上报，未改写的 19 个未跟踪文件应全部批量撤回。
    assert_eq!(error.affected_paths(), ["untracked/new_00.txt"]);
    assert!(
        sandbox
            .index_stage_line(&repo, "untracked/new_00.txt")
            .is_some(),
        "modified untracked file must keep its intent entry"
    );
    for relative in &selected[1..] {
        assert_eq!(
            sandbox.index_stage_line(&repo, relative),
            None,
            "unmodified untracked file {relative} must be removed from index"
        );
    }

    let log = fs::read_to_string(&log_file).expect("read rollback spawn log");
    let force_remove_calls = log
        .lines()
        .filter(|line| line.contains("update-index") && line.contains("--force-remove"))
        .count();
    assert_eq!(
        force_remove_calls, 1,
        "expected single batched `git update-index --force-remove` call for 19 files, got {force_remove_calls}"
    );
}

fn collect_object_entries(objects_dir: &std::path::Path) -> Vec<String> {
    fn walk(base: &std::path::Path, dir: &std::path::Path, out: &mut Vec<String>) {
        if let Ok(entries) = fs::read_dir(dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    walk(base, &path, out);
                } else if let Ok(rel) = path.strip_prefix(base) {
                    out.push(rel.to_string_lossy().replace('\\', "/"));
                }
            }
        }
    }
    let mut out = Vec::new();
    walk(objects_dir, objects_dir, &mut out);
    out.sort();
    out
}

#[test]
fn crlf_tracked_files_preview_commit_and_verify_match_under_autocrlf() {
    for autocrlf in ["true", "input"] {
        let sandbox = TestSandbox::new();
        let repo = sandbox.path(&format!("repo-{autocrlf}"));
        sandbox.init_repo(&repo);

        // 先在 core.autocrlf=false 下提交 CRLF 跟踪文件与 LF 跟踪文件。
        fs::write(repo.join("crlf-tracked.txt"), b"line1\r\nline2\r\n").unwrap();
        fs::write(repo.join("lf-tracked.txt"), b"lf1\nlf2\n").unwrap();
        sandbox.git_ok(&repo, &["add", "--", "crlf-tracked.txt", "lf-tracked.txt"]);
        sandbox.git_ok(&repo, &["commit", "-m", "initial crlf and lf"]);

        // 切换到标准换行符配置（true / input）。
        sandbox.git_ok(&repo, &["config", "core.autocrlf", autocrlf]);
        fs::write(repo.join("crlf-tracked.txt"), b"line1\r\nline2 updated\r\n").unwrap();
        fs::write(repo.join("lf-tracked.txt"), b"lf1\r\nlf2 updated\r\n").unwrap();
        fs::write(repo.join("untracked-crlf.txt"), b"new1\r\nnew2\r\n").unwrap();

        let index_before = fs::read(repo.join(".git/index")).expect("read real index before");
        let objects_before = collect_object_entries(&repo.join(".git/objects"));

        let service = service(&sandbox);
        let worktree = service.open_folder(&repo).expect("open repo");
        let commit_preview = preview(
            &service,
            &worktree,
            &format!("autocrlf={autocrlf} 提交 CRLF 跟踪文件"),
            &["crlf-tracked.txt", "lf-tracked.txt", "untracked-crlf.txt"],
        );

        // 预览阶段绝不修改真实 .git/index 或 .git/objects。
        assert_eq!(
            fs::read(repo.join(".git/index")).expect("read real index after preview"),
            index_before,
            "preview_commit must not modify .git/index (autocrlf={autocrlf})"
        );
        assert_eq!(
            collect_object_entries(&repo.join(".git/objects")),
            objects_before,
            "preview_commit must not write to .git/objects (autocrlf={autocrlf})"
        );

        let result = commit(&service, &worktree, commit_preview);
        assert_eq!(
            result.committed.verification,
            CommitVerification::Matched,
            "expected CommitVerification::Matched under core.autocrlf={autocrlf}"
        );

        let commit_id = result.commit_id();
        // 已跟踪 CRLF 文件遵循 `git commit --only` 的 CRLF 保留规则。
        assert_eq!(
            sandbox
                .git(
                    &repo,
                    &["cat-file", "blob", &format!("{commit_id}:crlf-tracked.txt")]
                )
                .stdout,
            b"line1\r\nline2 updated\r\n"
        );
        // 原为 LF 的已跟踪文件与未跟踪新文件归一化为 LF。
        assert_eq!(
            sandbox
                .git(
                    &repo,
                    &["cat-file", "blob", &format!("{commit_id}:lf-tracked.txt")]
                )
                .stdout,
            b"lf1\nlf2 updated\n"
        );
        assert_eq!(
            sandbox
                .git(
                    &repo,
                    &[
                        "cat-file",
                        "blob",
                        &format!("{commit_id}:untracked-crlf.txt")
                    ]
                )
                .stdout,
            b"new1\nnew2\n"
        );
    }
}

#[test]
fn crlf_tracked_file_works_in_linked_worktree_under_autocrlf() {
    let sandbox = TestSandbox::new();
    let main_repo = sandbox.path("main-crlf");
    sandbox.init_repo(&main_repo);
    fs::write(main_repo.join("crlf.txt"), b"first\r\nsecond\r\n").unwrap();
    sandbox.git_ok(&main_repo, &["add", "--", "crlf.txt"]);
    sandbox.git_ok(&main_repo, &["commit", "-m", "initial crlf"]);

    let linked_repo = sandbox.path("linked-crlf");
    let linked_arg = linked_repo.to_string_lossy().replace('\\', "/");
    sandbox.git_ok(
        &main_repo,
        &["worktree", "add", "-b", "crlf-branch", &linked_arg],
    );
    sandbox.git_ok(&linked_repo, &["config", "core.autocrlf", "true"]);
    fs::write(linked_repo.join("crlf.txt"), b"first\r\nsecond edited\r\n").unwrap();

    let service = service(&sandbox);
    let worktree = service.open_folder(&linked_repo).expect("open linked repo");
    let commit_preview = preview(&service, &worktree, "linked crlf commit", &["crlf.txt"]);
    let result = commit(&service, &worktree, commit_preview);
    assert_eq!(result.committed.verification, CommitVerification::Matched);
    assert_eq!(
        sandbox
            .git(
                &linked_repo,
                &[
                    "cat-file",
                    "blob",
                    &format!("{}:crlf.txt", result.commit_id())
                ]
            )
            .stdout,
        b"first\r\nsecond edited\r\n"
    );
}

#[cfg(unix)]
#[test]
fn commit_verification_respects_core_filemode_and_owner_execute_bit() {
    use std::os::unix::fs::PermissionsExt;

    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo-filemode");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "base.txt", "base\n", "initial");

    // 1. core.filemode=false 时即使文件具有可执行位，也应按 100644 提交并通过核验。
    sandbox.git_ok(&repo, &["config", "core.filemode", "false"]);
    let exec_ignored = repo.join("exec_ignored.sh");
    fs::write(&exec_ignored, b"#!/bin/sh\necho hi\n").unwrap();
    fs::set_permissions(&exec_ignored, fs::Permissions::from_mode(0o755)).unwrap();

    let service = service(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let preview_ignored = preview(
        &service,
        &worktree,
        "core.filemode=false 提交可执行文件",
        &["exec_ignored.sh"],
    );
    assert_eq!(
        preview_ignored.files[0].paths[0]
            .worktree
            .as_ref()
            .unwrap()
            .mode,
        "100644"
    );
    let result_ignored = commit(&service, &worktree, preview_ignored);
    assert_eq!(
        result_ignored.committed.verification,
        CommitVerification::Matched
    );

    // 2. core.filemode=true 时 0641（仅 other 可执行）应按 100644 提交并通过核验。
    sandbox.git_ok(&repo, &["config", "core.filemode", "true"]);
    let other_exec = repo.join("other_exec.txt");
    fs::write(&other_exec, b"data\n").unwrap();
    fs::set_permissions(&other_exec, fs::Permissions::from_mode(0o641)).unwrap();

    let preview_other = preview(
        &service,
        &worktree,
        "core.filemode=true 提交 0641 文件",
        &["other_exec.txt"],
    );
    assert_eq!(
        preview_other.files[0].paths[0]
            .worktree
            .as_ref()
            .unwrap()
            .mode,
        "100644"
    );
    let result_other = commit(&service, &worktree, preview_other);
    assert_eq!(
        result_other.committed.verification,
        CommitVerification::Matched
    );
}

#[test]
fn large_commit_over_600_files_succeeds_without_exceeding_command_line_limits() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("large-repo");
    sandbox.init_repo(&repo);

    // 1 个未选中的已暂存文件，确保大批量提交仍严格遵守 `--only` 语义。
    sandbox.commit_file(&repo, "keep-staged.txt", "keep1\n", "initial keep");

    const TRACKED_COUNT: usize = 320;
    const UNTRACKED_COUNT: usize = 320;

    let mut tracked_paths = Vec::with_capacity(TRACKED_COUNT);
    for i in 0..TRACKED_COUNT {
        let rel = format!(
            "deep/nested/segment_{:02}/long_tracked_directory_name/tracked_file_item_{i:04}.txt",
            i % 16
        );
        let full = repo.join(&rel);
        fs::create_dir_all(full.parent().expect("parent")).unwrap();
        fs::write(&full, format!("initial tracked {i}\n")).unwrap();
        tracked_paths.push(rel);
    }
    sandbox.git_ok(&repo, &["add", "deep"]);
    sandbox.git_ok(&repo, &["commit", "-m", "initial 320 tracked files"]);

    // 修改全部 320 个已跟踪文件，并新增 320 个未跟踪文件（总路径字节数超过 50 KiB，远超 Windows 32,767 字符上限）。
    let mut selected = Vec::with_capacity(TRACKED_COUNT + UNTRACKED_COUNT);
    for (i, rel) in tracked_paths.iter().enumerate() {
        fs::write(repo.join(rel), format!("modified tracked {i}\n")).unwrap();
        selected.push(rel.clone());
    }
    for i in 0..UNTRACKED_COUNT {
        let rel = format!(
            "extra/nested/segment_{:02}/long_untracked_directory_name/untracked_file_item_{i:04}.txt",
            i % 16
        );
        let full = repo.join(&rel);
        fs::create_dir_all(full.parent().expect("parent")).unwrap();
        fs::write(&full, format!("new untracked {i}\n")).unwrap();
        selected.push(rel);
    }
    let total_path_bytes: usize = selected.iter().map(|path| path.len() + 1).sum();
    assert!(
        total_path_bytes > 48 * 1024,
        "expected total pathspec bytes > 48 KiB to exceed Windows 32 KiB limit, got {total_path_bytes}"
    );

    fs::write(repo.join("keep-staged.txt"), "keep2 staged\n").unwrap();
    sandbox.git_ok(&repo, &["add", "--", "keep-staged.txt"]);
    let keep_index_before = sandbox.index_stage_line(&repo, "keep-staged.txt");

    let service = service(&sandbox);
    let worktree = service.open_folder(&repo).expect("open large repo");
    let commit_preview = service
        .preview_commit(
            &worktree,
            CommitSelection {
                message: "大批量提交 640 个文件".to_owned(),
                paths: selected.clone(),
                amend: false,
            },
        )
        .expect("preview 640-file commit");
    assert_eq!(commit_preview.files.len(), TRACKED_COUNT + UNTRACKED_COUNT);

    let result = commit(&service, &worktree, commit_preview);
    assert_eq!(result.committed.verification, CommitVerification::Matched);

    let commit_id = result.commit_id();
    let tree_output = sandbox.git_ok(&repo, &["ls-tree", "-r", "--name-only", commit_id]);
    let tree_files: std::collections::HashSet<&str> = tree_output.lines().collect();
    assert_eq!(tree_files.len(), TRACKED_COUNT + UNTRACKED_COUNT + 1);
    for path in &selected {
        assert!(
            tree_files.contains(path.as_str()),
            "committed tree missing {path}"
        );
    }
    // 未选中的已暂存文件保持原暂存状态，提交树中仍是旧内容。
    assert_eq!(
        sandbox.index_stage_line(&repo, "keep-staged.txt"),
        keep_index_before
    );
    assert_eq!(
        sandbox
            .git(
                &repo,
                &["cat-file", "blob", &format!("{commit_id}:keep-staged.txt")]
            )
            .stdout,
        b"keep1\n"
    );
}

#[test]
fn tracked_crlf_files_respect_gitattributes_text_auto_and_explicit_rules_under_autocrlf_false() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo-attr-crlf");
    sandbox.init_repo(&repo);
    sandbox.git_ok(&repo, &["config", "core.autocrlf", "false"]);

    // 先在未启用 text=auto 时将 auto-crlf.txt 以 CRLF 写入 HEAD，确保索引旧 blob 含 CRLF。
    fs::write(repo.join("auto-crlf.txt"), b"a1\r\na2\r\n").unwrap();
    fs::write(repo.join("plain-crlf.txt"), b"p1\r\np2\r\n").unwrap();
    fs::write(repo.join("force-lf.txt"), b"f1\nf2\n").unwrap();
    fs::write(repo.join("bin.dat"), b"b1\r\nb2\r\n").unwrap();
    fs::write(repo.join("lf-only.txt"), b"l1\nl2\n").unwrap();
    sandbox.git_ok(
        &repo,
        &[
            "add",
            "--",
            "auto-crlf.txt",
            "plain-crlf.txt",
            "force-lf.txt",
            "bin.dat",
            "lf-only.txt",
        ],
    );
    sandbox.git_ok(&repo, &["commit", "-m", "initial blobs before attributes"]);

    fs::write(
        repo.join(".gitattributes"),
        "auto-crlf.txt text=auto\nforce-lf.txt text eol=lf\nbin.dat -text\n",
    )
    .unwrap();
    sandbox.git_ok(&repo, &["add", "--", ".gitattributes"]);
    sandbox.git_ok(&repo, &["commit", "-m", "enable gitattributes"]);

    // 分别修改各类已跟踪文件，涵盖 text=auto、无属性 CRLF、显式 text eol=lf、-text 与纯 LF。
    fs::write(repo.join("auto-crlf.txt"), b"a1\r\na2 updated\r\n").unwrap();
    fs::write(repo.join("plain-crlf.txt"), b"p1\r\np2 updated\r\n").unwrap();
    fs::write(repo.join("force-lf.txt"), b"f1\r\nf2 updated\r\n").unwrap();
    fs::write(repo.join("bin.dat"), b"b1\r\nb2 updated\r\n").unwrap();
    fs::write(repo.join("lf-only.txt"), b"l1\nl2 updated\n").unwrap();

    let service = service(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let commit_preview = preview(
        &service,
        &worktree,
        "覆盖 gitattributes 与 autocrlf=false 的分流哈希",
        &[
            "auto-crlf.txt",
            "plain-crlf.txt",
            "force-lf.txt",
            "bin.dat",
            "lf-only.txt",
        ],
    );
    let result = commit(&service, &worktree, commit_preview);
    assert_eq!(result.committed.verification, CommitVerification::Matched);

    let commit_id = result.commit_id();
    assert_eq!(
        sandbox
            .git(
                &repo,
                &["cat-file", "blob", &format!("{commit_id}:auto-crlf.txt")]
            )
            .stdout,
        b"a1\r\na2 updated\r\n"
    );
    assert_eq!(
        sandbox
            .git(
                &repo,
                &["cat-file", "blob", &format!("{commit_id}:plain-crlf.txt")]
            )
            .stdout,
        b"p1\r\np2 updated\r\n"
    );
    assert_eq!(
        sandbox
            .git(
                &repo,
                &["cat-file", "blob", &format!("{commit_id}:force-lf.txt")]
            )
            .stdout,
        b"f1\nf2 updated\n"
    );
    assert_eq!(
        sandbox
            .git(&repo, &["cat-file", "blob", &format!("{commit_id}:bin.dat")])
            .stdout,
        b"b1\r\nb2 updated\r\n"
    );
    assert_eq!(
        sandbox
            .git(
                &repo,
                &["cat-file", "blob", &format!("{commit_id}:lf-only.txt")]
            )
            .stdout,
        b"l1\nl2 updated\n"
    );
}

#[test]
fn core_filemode_false_preserves_staged_exec_mode_for_chmod_and_rename() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("repo-filemode-false");
    sandbox.init_repo(&repo);
    sandbox.git_ok(&repo, &["config", "core.filemode", "false"]);
    sandbox.commit_file(&repo, "tool.sh", "#!/bin/sh\necho v1\n", "init tool");
    sandbox.commit_file(&repo, "other.txt", "base\n", "init other");

    // 场景 1：仅通过索引修改可执行权限（100644 -> 100755），同时存在未选中的其他暂存改动。
    sandbox.git_ok(&repo, &["update-index", "--chmod=+x", "tool.sh"]);
    fs::write(repo.join("other.txt"), "staged untouched\n").unwrap();
    sandbox.git_ok(&repo, &["add", "other.txt"]);

    let mut svc = service(&sandbox);
    let worktree = svc.open_folder(&repo).expect("open repo");
    let chmod_preview = preview(&svc, &worktree, "设为可执行", &["tool.sh"]);
    let chmod_result = svc
        .commit(&worktree, CommitRequest::new(chmod_preview))
        .expect("chmod-only commit should succeed under core.filemode=false");
    assert_eq!(chmod_result.committed.verification, CommitVerification::Matched);

    let mode_line = sandbox.git_ok(&repo, &["ls-tree", "HEAD", "--", "tool.sh"]);
    assert!(
        mode_line.starts_with("100755 "),
        "committed tool.sh must have 100755 mode, got: {mode_line}"
    );
    // 未选中的 other.txt 仍保留在暂存区且未被提交。
    assert_eq!(
        sandbox.git_ok(&repo, &["show", "HEAD:other.txt"]).trim(),
        "base"
    );
    assert_eq!(
        sandbox.git_ok(&repo, &["diff", "--cached", "--name-only"]).trim(),
        "other.txt"
    );

    // 场景 2：重命名 100755 可执行脚本（tool.sh -> run.sh），保留 100755 且不卷入 other.txt。
    sandbox.git_ok(&repo, &["mv", "tool.sh", "run.sh"]);
    let rename_preview = preview(&svc, &worktree, "重命名可执行脚本", &["run.sh"]);
    let rename_result = svc
        .commit(&worktree, CommitRequest::new(rename_preview))
        .expect("rename of executable script should succeed under core.filemode=false");
    assert_eq!(rename_result.committed.verification, CommitVerification::Matched);

    let renamed_mode_line = sandbox.git_ok(&repo, &["ls-tree", "HEAD", "--", "run.sh"]);
    assert!(
        renamed_mode_line.starts_with("100755 "),
        "renamed run.sh must keep 100755 mode, got: {renamed_mode_line}"
    );
    assert_eq!(
        sandbox.git_ok(&repo, &["diff", "--cached", "--name-only"]).trim(),
        "other.txt"
    );
}
