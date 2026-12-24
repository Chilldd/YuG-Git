mod common;

use std::fs;

use common::TestSandbox;
use yug_git_core::{
    CommitBase, CommitDetail, CommitFileDiff, CommitFileStatus, CommitSummary, DiffContent,
    ErrorKind, HistoryPage, HistoryRequest, WorkspaceService, Worktree, DIFF_PREVIEW_LIMIT_BYTES,
};

fn service_and_settings(sandbox: &TestSandbox) -> WorkspaceService {
    let dir = sandbox.path("appdata");
    fs::create_dir_all(&dir).expect("create appdata directory");
    WorkspaceService::with_git(dir.join("settings.json"), sandbox.git_cli()).expect("load service")
}

fn first_page(service: &WorkspaceService, worktree: &Worktree, limit: usize) -> HistoryPage {
    service
        .history(
            worktree,
            HistoryRequest {
                start_commit: None,
                scope: yug_git_core::HistoryScope::CurrentHead,
                query: None,
                offset: 0,
                limit,
            },
        )
        .expect("read first history page")
}

fn next_page(
    service: &WorkspaceService,
    worktree: &Worktree,
    page: &HistoryPage,
    limit: usize,
) -> HistoryPage {
    service
        .history(
            worktree,
            HistoryRequest {
                start_commit: page.start_commit.clone(),
                scope: yug_git_core::HistoryScope::CurrentHead,
                query: None,
                offset: page.next_offset.expect("next offset"),
                limit,
            },
        )
        .expect("read next history page")
}

fn text_patch(diff: &CommitFileDiff) -> &str {
    match &diff.content {
        DiffContent::Text { patch, .. } => patch,
        other => panic!("expected text diff, got {other:?}"),
    }
}

fn head_id(sandbox: &TestSandbox, repo: &std::path::Path) -> String {
    sandbox
        .git_ok(repo, &["rev-parse", "HEAD"])
        .trim()
        .to_owned()
}

fn find_summary<'a>(commits: &'a [CommitSummary], id: &str) -> &'a CommitSummary {
    commits
        .iter()
        .find(|commit| commit.id == id)
        .unwrap_or_else(|| panic!("missing commit {id}"))
}

fn find_file<'a>(detail: &'a CommitDetail, path: &str) -> &'a yug_git_core::CommitFileChange {
    detail
        .files
        .iter()
        .find(|file| file.path == path)
        .unwrap_or_else(|| panic!("missing changed file {path}"))
}

#[test]
fn paginates_from_fixed_start_with_real_parents_refs_and_new_head_restart() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("历史 仓库");
    sandbox.init_repo(&repo);
    let c1 = sandbox.commit_file(&repo, "首次 中文.txt", "第一版\n", "首次提交");
    sandbox.git_ok(&repo, &["tag", "v0.1", &c1]);
    sandbox.git_ok(&repo, &["branch", "feature", &c1]);
    sandbox.git_ok(&repo, &["checkout", "-q", "feature"]);
    let c2 = sandbox.commit_file(&repo, "功能 文件.txt", "功能\n", "功能提交\n\n补充说明");
    sandbox.git_ok(&repo, &["tag", "-a", "发布-1", "-m", "发布说明", &c2]);
    sandbox.git_ok(&repo, &["checkout", "-q", "main"]);
    let c3 = sandbox.commit_file(&repo, "主 文件.txt", "主线\n", "主线提交");
    sandbox.git_ok(
        &repo,
        &["merge", "--no-ff", "-q", "feature", "-m", "合并功能分支"],
    );
    let merge = head_id(&sandbox, &repo);
    sandbox.git_ok(&repo, &["tag", "v1", &merge]);

    let mut service = service_and_settings(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let index_path = repo.join(".git").join("index");

    let page1 = first_page(&service, &worktree, 2);
    assert_eq!(page1.start_commit.as_deref(), Some(merge.as_str()));
    assert_eq!(page1.commits.len(), 2);
    assert_eq!(page1.commits[0].id, merge);
    assert_eq!(page1.commits[0].parent_ids, vec![c3.clone(), c2.clone()]);
    assert_eq!(page1.next_offset, Some(2));

    let mut pages = vec![page1.clone()];
    let mut page = page1;
    while let Some(offset) = page.next_offset {
        assert!(offset >= 2);
        page = next_page(&service, &worktree, &page, 2);
        assert_eq!(page.start_commit.as_deref(), Some(merge.as_str()));
        pages.push(page.clone());
    }
    let all_commits: Vec<CommitSummary> = pages
        .iter()
        .flat_map(|page| page.commits.iter().cloned())
        .collect();
    let expected_order: Vec<String> = sandbox
        .git_ok(&repo, &["rev-list", "--topo-order", "HEAD"])
        .lines()
        .map(str::to_owned)
        .collect();
    assert_eq!(all_commits.len(), 4);
    assert_eq!(
        all_commits
            .iter()
            .map(|commit| commit.id.clone())
            .collect::<Vec<_>>(),
        expected_order
    );
    assert!(all_commits.iter().all(|commit| commit.id.len() == 40));

    let merge_summary = find_summary(&all_commits, &merge);
    assert_eq!(merge_summary.parent_ids, vec![c3.clone(), c2.clone()]);
    assert_eq!(merge_summary.branches, vec!["main".to_owned()]);
    assert_eq!(merge_summary.tags, vec!["v1".to_owned()]);
    assert_eq!(merge_summary.author_name, "测试用户");
    assert_eq!(merge_summary.author_email, "test@example.com");
    assert!(merge_summary.author_time > 0);
    assert_eq!(merge_summary.message, "合并功能分支");

    let feature_summary = find_summary(&all_commits, &c2);
    assert_eq!(feature_summary.parent_ids, vec![c1.clone()]);
    assert_eq!(feature_summary.branches, vec!["feature".to_owned()]);
    assert_eq!(feature_summary.tags, vec!["发布-1".to_owned()]);
    assert_eq!(feature_summary.message, "功能提交\n\n补充说明");
    assert_eq!(
        find_summary(&all_commits, &c1).tags,
        vec!["v0.1".to_owned()]
    );
    assert!(find_summary(&all_commits, &c1).branches.is_empty());
    assert_eq!(find_summary(&all_commits, &c3).parent_ids, vec![c1.clone()]);

    let beyond = service
        .history(
            &worktree,
            HistoryRequest {
                start_commit: Some(merge.clone()),
                scope: yug_git_core::HistoryScope::CurrentHead,
                query: None,
                offset: 100,
                limit: 5,
            },
        )
        .expect("offset beyond history");
    assert_eq!(beyond.start_commit.as_deref(), Some(merge.as_str()));
    assert!(beyond.commits.is_empty());
    assert_eq!(beyond.next_offset, None);

    let c5 = sandbox.commit_file(&repo, "后续 提交.txt", "新提交\n", "新 HEAD 提交");
    let index_before = fs::read(&index_path).expect("read index before fixed-start queries");
    let old_continuation = service
        .history(
            &worktree,
            HistoryRequest {
                start_commit: Some(merge.clone()),
                scope: yug_git_core::HistoryScope::CurrentHead,
                query: None,
                offset: 2,
                limit: 10,
            },
        )
        .expect("continue fixed old start after new HEAD");
    assert_eq!(
        old_continuation.start_commit.as_deref(),
        Some(merge.as_str())
    );
    assert!(old_continuation
        .commits
        .iter()
        .all(|commit| commit.id != c5));
    let rest_expected: Vec<String> = expected_order[2..].to_vec();
    assert_eq!(
        old_continuation
            .commits
            .iter()
            .map(|commit| commit.id.clone())
            .collect::<Vec<_>>(),
        rest_expected
    );

    let restarted = first_page(&service, &worktree, 2);
    assert_eq!(restarted.start_commit.as_deref(), Some(c5.as_str()));
    assert_eq!(restarted.commits[0].id, c5);
    assert_eq!(restarted.commits[1].id, merge);
    assert_eq!(restarted.commits[0].parent_ids, vec![merge.clone()]);

    assert_eq!(
        fs::read(&index_path).expect("read index after history"),
        index_before
    );
    assert!(!repo.join(".git").join("index.lock").exists());
}

#[test]
fn unborn_repository_returns_empty_history_and_rejects_zero_limit() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("空历史仓库");
    sandbox.init_repo(&repo);
    let mut service = service_and_settings(&sandbox);
    let worktree = service.open_folder(&repo).expect("open empty repo");

    let empty = first_page(&service, &worktree, 10);
    assert_eq!(empty.start_commit, None);
    assert!(empty.commits.is_empty());
    assert_eq!(empty.next_offset, None);

    let zero_limit = service
        .history(
            &worktree,
            HistoryRequest {
                start_commit: None,
                scope: yug_git_core::HistoryScope::CurrentHead,
                query: None,
                offset: 0,
                limit: 0,
            },
        )
        .expect_err("zero limit rejected");
    assert_eq!(zero_limit.kind(), ErrorKind::InvalidRequest);

    let c1 = sandbox.commit_file(&repo, "首个.txt", "内容\n", "首个提交");
    let page = first_page(&service, &worktree, 10);
    assert_eq!(page.start_commit.as_deref(), Some(c1.as_str()));
    assert_eq!(page.commits.len(), 1);
    assert!(page.commits[0].parent_ids.is_empty());
    assert_eq!(page.commits[0].branches, vec!["main".to_owned()]);
    assert_eq!(page.next_offset, None);
}

#[test]
fn same_name_branch_and_tag_render_plain_names_in_history_and_detail() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("历史同名引用仓库");
    sandbox.init_repo(&repo);
    let c1 = sandbox.commit_file(&repo, "a.txt", "v1\n", "初始提交");
    sandbox.git_ok(&repo, &["branch", "release", &c1]);
    sandbox.git_ok(&repo, &["tag", "release", &c1]);

    let mut service = service_and_settings(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");

    let page = first_page(&service, &worktree, 10);
    let summary = find_summary(&page.commits, &c1);
    assert_eq!(
        summary.branches,
        vec!["main".to_owned(), "release".to_owned()]
    );
    assert_eq!(summary.tags, vec!["release".to_owned()]);
    assert!(summary
        .branches
        .iter()
        .all(|name| !name.starts_with("heads/")));
    assert!(summary.tags.iter().all(|name| !name.starts_with("tags/")));

    let detail = service
        .commit_detail(&worktree, &c1, None)
        .expect("commit detail");
    assert_eq!(
        detail.commit.branches,
        vec!["main".to_owned(), "release".to_owned()]
    );
    assert_eq!(detail.commit.tags, vec!["release".to_owned()]);
}

#[test]
fn validates_full_commit_ids_and_rejects_arbitrary_revisions_and_non_commit_objects() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("提交校验仓库");
    sandbox.init_repo(&repo);
    let c1 = sandbox.commit_file(&repo, "一.txt", "one\n", "第一次提交");
    let c2 = sandbox.commit_file(&repo, "二.txt", "two\n", "第二次提交");
    sandbox.git_ok(&repo, &["tag", "-a", "附注标签", "-m", "标签说明", &c2]);
    let tag_object = sandbox
        .git_ok(&repo, &["rev-parse", "refs/tags/附注标签"])
        .trim()
        .to_owned();
    assert_ne!(tag_object, c2);

    let mut service = service_and_settings(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");

    let short = c2[..7].to_owned();
    let mut invalid_ids = vec![
        String::new(),
        "HEAD".to_owned(),
        "HEAD~1".to_owned(),
        "main".to_owned(),
        "附注标签".to_owned(),
        short,
        format!("{c2}~1"),
        "not-a-commit".to_owned(),
        "z".repeat(40),
        "a".repeat(39),
        "0".repeat(40),
        tag_object.clone(),
    ];
    for invalid in invalid_ids.drain(..) {
        let history_error = service
            .history(
                &worktree,
                HistoryRequest {
                    start_commit: Some(invalid.clone()),
                    scope: yug_git_core::HistoryScope::CurrentHead,
                    query: None,
                    offset: 0,
                    limit: 5,
                },
            )
            .expect_err("invalid start commit rejected");
        assert_eq!(
            history_error.kind(),
            ErrorKind::InvalidRequest,
            "id={invalid}"
        );
        let detail_error = service
            .commit_detail(&worktree, &invalid, None)
            .expect_err("invalid detail commit rejected");
        assert_eq!(
            detail_error.kind(),
            ErrorKind::InvalidRequest,
            "id={invalid}"
        );
        let diff_error = service
            .commit_file_diff(&worktree, &invalid, None, "一.txt", false)
            .expect_err("invalid diff commit rejected");
        assert_eq!(diff_error.kind(), ErrorKind::InvalidRequest, "id={invalid}");
    }

    let upper = c2.to_ascii_uppercase();
    let normalized = service
        .history(
            &worktree,
            HistoryRequest {
                start_commit: Some(upper),
                scope: yug_git_core::HistoryScope::CurrentHead,
                query: None,
                offset: 0,
                limit: 1,
            },
        )
        .expect("uppercase full id normalized");
    assert_eq!(normalized.start_commit.as_deref(), Some(c2.as_str()));
    assert_eq!(normalized.commits[0].id, c2);

    let root_with_parent = service
        .commit_file_diff(&worktree, &c1, Some(&c2), "一.txt", false)
        .expect_err("root commit has no parent");
    assert_eq!(root_with_parent.kind(), ErrorKind::InvalidRequest);
    let wrong_parent = service
        .commit_file_diff(&worktree, &c2, Some(&c2), "二.txt", false)
        .expect_err("parent must belong to commit");
    assert_eq!(wrong_parent.kind(), ErrorKind::InvalidRequest);
    let revision_parent = service
        .commit_file_diff(&worktree, &c2, Some("HEAD~1"), "二.txt", false)
        .expect_err("parent revision rejected");
    assert_eq!(revision_parent.kind(), ErrorKind::InvalidRequest);
    let unknown_path = service
        .commit_file_diff(&worktree, &c2, None, "不存在.txt", false)
        .expect_err("path not changed rejected");
    assert_eq!(unknown_path.kind(), ErrorKind::InvalidRequest);
    let empty_path = service
        .commit_file_diff(&worktree, &c2, None, "", false)
        .expect_err("empty path rejected");
    assert_eq!(empty_path.kind(), ErrorKind::InvalidRequest);

    let valid_parent = service
        .commit_file_diff(&worktree, &c2, Some(&c1), "二.txt", false)
        .expect("explicit valid parent");
    assert_eq!(
        valid_parent.base,
        CommitBase::Parent {
            commit_id: c1.clone()
        }
    );
    assert!(text_patch(&valid_parent).contains("+two"));
}

#[test]
fn reads_commit_details_changed_files_and_diffs_for_initial_rename_and_merge() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("历史详情仓库");
    sandbox.init_repo(&repo);
    let c1 = sandbox.commit_file(
        &repo,
        "旧 名[1].txt",
        "rename unique line\nline two\n",
        "首次提交\n\n第一次说明",
    );
    sandbox.git_ok(&repo, &["tag", "v0.1"]);
    let c2 = sandbox.commit_file(&repo, "中文 目录/文件.txt", "中文 base\n", "添加中文路径");
    sandbox.git_ok(&repo, &["mv", "--", "旧 名[1].txt", "新 名[1].txt"]);
    sandbox.git_ok(&repo, &["commit", "-qm", "重命名中文文件"]);
    let rename_commit = head_id(&sandbox, &repo);
    sandbox.git_ok(&repo, &["branch", "feature", &rename_commit]);
    sandbox.git_ok(&repo, &["checkout", "-q", "feature"]);
    let feature_commit =
        sandbox.commit_file(&repo, "中文 目录/文件.txt", "功能 修改\n", "功能分支修改");
    sandbox.git_ok(&repo, &["checkout", "-q", "main"]);
    let main_commit = sandbox.commit_file(&repo, "-历史 选项.txt", "主分支新增\n", "主分支新增");
    sandbox.git_ok(
        &repo,
        &["merge", "--no-ff", "-q", "feature", "-m", "合并功能分支"],
    );
    let merge = head_id(&sandbox, &repo);

    let mut service = service_and_settings(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");

    let initial = service
        .commit_detail(&worktree, &c1, None)
        .expect("initial detail");
    assert_eq!(initial.commit.id, c1);
    assert!(initial.commit.parent_ids.is_empty());
    assert_eq!(initial.commit.tags, vec!["v0.1".to_owned()]);
    assert!(initial.commit.branches.is_empty());
    assert_eq!(initial.commit.message, "首次提交\n\n第一次说明");
    assert_eq!(initial.base, CommitBase::EmptyTree);
    assert_eq!(initial.files.len(), 1);
    let initial_file = find_file(&initial, "旧 名[1].txt");
    assert_eq!(initial_file.status, CommitFileStatus::Added);
    assert_eq!(initial_file.original_path, None);
    let initial_diff = service
        .commit_file_diff(&worktree, &c1, None, "旧 名[1].txt", false)
        .expect("initial diff");
    assert_eq!(initial_diff.base, CommitBase::EmptyTree);
    assert!(text_patch(&initial_diff).contains("+rename unique line"));

    let added = service
        .commit_detail(&worktree, &c2, None)
        .expect("add detail");
    assert_eq!(
        added.base,
        CommitBase::Parent {
            commit_id: c1.clone()
        }
    );
    assert_eq!(
        find_file(&added, "中文 目录/文件.txt").status,
        CommitFileStatus::Added
    );
    let added_diff = service
        .commit_file_diff(&worktree, &c2, None, "中文 目录/文件.txt", false)
        .expect("added diff");
    assert!(text_patch(&added_diff).contains("+中文 base"));

    let renamed = service
        .commit_detail(&worktree, &rename_commit, None)
        .expect("rename detail");
    assert_eq!(
        renamed.base,
        CommitBase::Parent {
            commit_id: c2.clone()
        }
    );
    assert_eq!(renamed.files.len(), 1);
    let renamed_file = find_file(&renamed, "新 名[1].txt");
    assert_eq!(renamed_file.status, CommitFileStatus::Renamed);
    assert_eq!(renamed_file.original_path.as_deref(), Some("旧 名[1].txt"));
    let rename_diff = service
        .commit_file_diff(&worktree, &rename_commit, None, "新 名[1].txt", false)
        .expect("rename diff");
    let rename_patch = text_patch(&rename_diff);
    assert!(rename_patch.contains("rename from 旧 名[1].txt"));
    assert!(rename_patch.contains("rename to 新 名[1].txt"));
    assert_eq!(
        service
            .commit_file_diff(&worktree, &rename_commit, None, "旧 名[1].txt", false)
            .expect_err("old path not in changed list")
            .kind(),
        ErrorKind::InvalidRequest
    );

    let feature_detail = service
        .commit_detail(&worktree, &feature_commit, None)
        .expect("feature detail");
    assert_eq!(
        feature_detail.base,
        CommitBase::Parent {
            commit_id: rename_commit.clone()
        }
    );
    assert_eq!(
        find_file(&feature_detail, "中文 目录/文件.txt").status,
        CommitFileStatus::Modified
    );

    let main_detail = service
        .commit_detail(&worktree, &main_commit, None)
        .expect("main detail");
    assert_eq!(main_detail.files.len(), 1);
    assert_eq!(
        find_file(&main_detail, "-历史 选项.txt").status,
        CommitFileStatus::Added
    );
    let option_diff = service
        .commit_file_diff(&worktree, &main_commit, None, "-历史 选项.txt", false)
        .expect("option-like path diff");
    assert!(text_patch(&option_diff).contains("+主分支新增"));

    let merge_detail = service
        .commit_detail(&worktree, &merge, None)
        .expect("merge detail");
    assert_eq!(
        merge_detail.commit.parent_ids,
        vec![main_commit.clone(), feature_commit.clone()]
    );
    assert_eq!(merge_detail.commit.branches, vec!["main".to_owned()]);
    assert_eq!(
        merge_detail.base,
        CommitBase::Parent {
            commit_id: main_commit.clone()
        }
    );
    assert_eq!(merge_detail.files.len(), 1);
    assert_eq!(
        find_file(&merge_detail, "中文 目录/文件.txt").status,
        CommitFileStatus::Modified
    );
    let merge_first_parent_diff = service
        .commit_file_diff(&worktree, &merge, None, "中文 目录/文件.txt", false)
        .expect("merge default first parent diff");
    assert_eq!(merge_first_parent_diff.base, merge_detail.base);
    let merge_patch = text_patch(&merge_first_parent_diff);
    assert!(merge_patch.contains("-中文 base"));
    assert!(merge_patch.contains("+功能 修改"));
    assert_eq!(
        service
            .commit_file_diff(
                &worktree,
                &merge,
                Some(&main_commit),
                "-历史 选项.txt",
                false
            )
            .expect_err("main-side file absent from first-parent diff")
            .kind(),
        ErrorKind::InvalidRequest
    );

    let second_parent_diff = service
        .commit_file_diff(
            &worktree,
            &merge,
            Some(&feature_commit),
            "-历史 选项.txt",
            false,
        )
        .expect("merge against second parent");
    assert_eq!(
        second_parent_diff.base,
        CommitBase::Parent {
            commit_id: feature_commit.clone()
        }
    );
    assert!(text_patch(&second_parent_diff).contains("+主分支新增"));
    assert_eq!(
        service
            .commit_file_diff(
                &worktree,
                &merge,
                Some(&feature_commit),
                "中文 目录/文件.txt",
                false
            )
            .expect_err("feature-side file absent from second-parent diff")
            .kind(),
        ErrorKind::InvalidRequest
    );

    let history_page = first_page(&service, &worktree, 20);
    let merge_summary = find_summary(&history_page.commits, &merge);
    assert_eq!(&merge_detail.commit, merge_summary);
}

#[test]
fn history_operations_reject_repository_whose_root_belongs_to_parent() {
    let sandbox = TestSandbox::new();
    let parent = sandbox.path("历史父仓库");
    sandbox.init_repo(&parent);
    sandbox.commit_file(&parent, "父.txt", "parent\n", "父提交");
    let nested = parent.join("历史子仓库");
    sandbox.init_repo(&nested);
    let child_commit = sandbox.commit_file(&nested, "子.txt", "child\n", "子提交");

    let mut service = service_and_settings(&sandbox);
    let nested_tree = service.open_folder(&nested).expect("open nested repo");
    service
        .history(
            &nested_tree,
            HistoryRequest {
                start_commit: None,
                scope: yug_git_core::HistoryScope::CurrentHead,
                query: None,
                offset: 0,
                limit: 5,
            },
        )
        .expect("warm history cache");
    service
        .commit_detail(&nested_tree, &child_commit, None)
        .expect("warm detail cache");
    service
        .commit_file_diff(&nested_tree, &child_commit, None, "子.txt", false)
        .expect("warm diff cache");
    fs::rename(nested.join(".git"), nested.join(".git-moved")).expect("move nested metadata");

    let history_error = service
        .history(
            &nested_tree,
            HistoryRequest {
                start_commit: None,
                scope: yug_git_core::HistoryScope::CurrentHead,
                query: None,
                offset: 0,
                limit: 5,
            },
        )
        .expect_err("history rejects changed root");
    assert_eq!(history_error.kind(), ErrorKind::RepositoryUnavailable);
    let detail_error = service
        .commit_detail(&nested_tree, &child_commit, None)
        .expect_err("detail rejects changed root");
    assert_eq!(detail_error.kind(), ErrorKind::RepositoryUnavailable);
    let diff_error = service
        .commit_file_diff(&nested_tree, &child_commit, None, "子.txt", false)
        .expect_err("diff rejects changed root");
    assert_eq!(diff_error.kind(), ErrorKind::RepositoryUnavailable);
}

#[test]
fn history_keeps_index_unchanged_for_renames_and_option_like_paths() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("只读历史差异仓库");
    sandbox.init_repo(&repo);
    let _c1 = sandbox.commit_file(&repo, "旧[文件].txt", "content\n", "初始");
    sandbox.git_ok(&repo, &["mv", "--", "旧[文件].txt", "新[文件].txt"]);
    sandbox.git_ok(&repo, &["commit", "-qm", "重命名"]);
    let rename_commit = head_id(&sandbox, &repo);

    let mut service = service_and_settings(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let index_path = repo.join(".git").join("index");
    let index_before = fs::read(&index_path).expect("read index");
    let detail = service
        .commit_detail(&worktree, &rename_commit, None)
        .expect("rename detail");
    assert_eq!(
        find_file(&detail, "新[文件].txt").status,
        CommitFileStatus::Renamed
    );
    let diff = service
        .commit_file_diff(&worktree, &rename_commit, None, "新[文件].txt", false)
        .expect("rename diff");
    assert!(text_patch(&diff).contains("rename from 旧[文件].txt"));
    assert_eq!(
        fs::read(&index_path).expect("read index after"),
        index_before
    );
    assert!(!repo.join(".git").join("index.lock").exists());
}

#[test]
fn commit_file_diff_does_not_leak_directory_named_like_original_path() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("历史重命名目录路径差异仓库");
    sandbox.init_repo(&repo);
    let _base = sandbox.commit_file(&repo, "旧[文件].txt", "rename content\n", "初始");

    sandbox.git_ok(&repo, &["mv", "--", "旧[文件].txt", "新[文件].txt"]);
    fs::create_dir_all(repo.join("旧[文件].txt")).expect("create reused directory");
    fs::write(
        repo.join("旧[文件].txt").join("无关.txt"),
        "ASCII_UNRELATED_SENTINEL\n",
    )
    .expect("write unrelated file");
    sandbox.git_ok(&repo, &["add", "-A"]);
    sandbox.git_ok(&repo, &["commit", "-qm", "重命名并复用原路径为目录"]);
    let ascii_commit = head_id(&sandbox, &repo);

    let service = service_and_settings(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");
    let ascii_diff = service
        .commit_file_diff(&worktree, &ascii_commit, None, "新[文件].txt", false)
        .expect("renamed file diff");
    let ascii_patch = text_patch(&ascii_diff);
    assert!(ascii_patch.contains("rename from 旧[文件].txt"));
    assert!(ascii_patch.contains("rename to 新[文件].txt"));
    assert!(!ascii_patch.contains("ASCII_UNRELATED_SENTINEL"));
    assert!(!ascii_patch.contains("无关.txt"));

    // 纯非 ASCII 路径没有可用的字符类锚点，验证其退回的字面量加目录排除规则。
    let _base = sandbox.commit_file(&repo, "纯中文原名", "中文内容\n", "纯中文初始");
    sandbox.git_ok(&repo, &["mv", "--", "纯中文原名", "纯中文新名"]);
    fs::create_dir_all(repo.join("纯中文原名")).expect("create non-ascii reused directory");
    fs::write(
        repo.join("纯中文原名").join("无关.txt"),
        "CJK_UNRELATED_SENTINEL\n",
    )
    .expect("write non-ascii unrelated file");
    sandbox.git_ok(&repo, &["add", "-A"]);
    sandbox.git_ok(&repo, &["commit", "-qm", "纯中文重命名并复用原路径"]);
    let cjk_commit = head_id(&sandbox, &repo);
    let cjk_diff = service
        .commit_file_diff(&worktree, &cjk_commit, None, "纯中文新名", false)
        .expect("non-ascii renamed file diff");
    let cjk_patch = text_patch(&cjk_diff);
    assert!(cjk_patch.contains("rename from 纯中文原名"));
    assert!(cjk_patch.contains("rename to 纯中文新名"));
    assert!(!cjk_patch.contains("CJK_UNRELATED_SENTINEL"));
    assert!(!cjk_patch.contains("无关.txt"));

    // 目录重命名为同名文件时，原目录中的其他文件也不能混入。
    fs::create_dir_all(repo.join("overlap")).expect("create overlap directory");
    fs::write(repo.join("overlap").join("child.txt"), "overlap content\n")
        .expect("write overlap child");
    fs::write(
        repo.join("overlap").join("sibling.txt"),
        "OVERLAP_SIBLING_SENTINEL\n",
    )
    .expect("write overlap sibling");
    sandbox.git_ok(&repo, &["add", "-A"]);
    sandbox.git_ok(&repo, &["commit", "-qm", "目录重命名前"]);
    fs::remove_dir_all(repo.join("overlap")).expect("remove overlap directory");
    fs::write(repo.join("overlap"), "overlap content\n").expect("write overlap file");
    sandbox.git_ok(&repo, &["add", "-A"]);
    sandbox.git_ok(&repo, &["commit", "-qm", "目录重命名为同名文件"]);
    let overlap_commit = head_id(&sandbox, &repo);
    let overlap_diff = service
        .commit_file_diff(&worktree, &overlap_commit, None, "overlap", false)
        .expect("overlap renamed file diff");
    let overlap_patch = text_patch(&overlap_diff);
    assert!(overlap_patch.contains("rename from overlap/child.txt"));
    assert!(overlap_patch.contains("rename to overlap"));
    assert!(!overlap_patch.contains("OVERLAP_SIBLING_SENTINEL"));
    assert!(!overlap_patch.contains("sibling.txt"));

    // 纯非 ASCII 目录重命名为同名文件时，原目录中的其他兄弟文件与子目录文件也不能混入。
    fs::create_dir_all(repo.join("中文").join("子目录")).expect("create non-ascii overlap dir");
    fs::write(repo.join("中文").join("child.txt"), "cjk overlap content\n")
        .expect("write non-ascii overlap child");
    fs::write(
        repo.join("中文").join("sibling.txt"),
        "CJK_OVERLAP_SIBLING_SENTINEL\n",
    )
    .expect("write non-ascii overlap sibling");
    fs::write(
        repo.join("中文").join("子目录").join("nested.txt"),
        "CJK_OVERLAP_NESTED_SENTINEL\n",
    )
    .expect("write non-ascii overlap nested sibling");
    fs::write(
        repo.join("中文").join("外移.txt"),
        "CJK_OVERLAP_MOVED_SENTINEL\n",
    )
    .expect("write non-ascii overlap moved sibling");
    sandbox.git_ok(&repo, &["add", "-A"]);
    sandbox.git_ok(&repo, &["commit", "-qm", "纯中文目录重命名前"]);
    fs::rename(repo.join("中文").join("外移.txt"), repo.join("外移后.txt"))
        .expect("move sibling out of non-ascii dir");
    fs::remove_dir_all(repo.join("中文")).expect("remove non-ascii overlap dir");
    fs::write(repo.join("中文"), "cjk overlap content\n").expect("write non-ascii overlap file");
    sandbox.git_ok(&repo, &["add", "-A"]);
    sandbox.git_ok(&repo, &["commit", "-qm", "纯中文目录重命名为同名文件"]);
    let cjk_overlap_commit = head_id(&sandbox, &repo);
    let cjk_overlap_diff = service
        .commit_file_diff(&worktree, &cjk_overlap_commit, None, "中文", false)
        .expect("non-ascii overlap renamed file diff");
    let cjk_overlap_patch = text_patch(&cjk_overlap_diff);
    assert!(cjk_overlap_patch.contains("rename from 中文/child.txt"));
    assert!(cjk_overlap_patch.contains("rename to 中文"));
    assert!(!cjk_overlap_patch.contains("CJK_OVERLAP_SIBLING_SENTINEL"));
    assert!(!cjk_overlap_patch.contains("sibling.txt"));
    assert!(!cjk_overlap_patch.contains("CJK_OVERLAP_NESTED_SENTINEL"));
    assert!(!cjk_overlap_patch.contains("nested.txt"));
    assert!(!cjk_overlap_patch.contains("CJK_OVERLAP_MOVED_SENTINEL"));
    assert!(!cjk_overlap_patch.contains("外移.txt"));

    // 反向场景：纯非 ASCII 文件重命名进同名新目录时，新目录中的兄弟文件也不能混入。
    fs::remove_file(repo.join("中文")).expect("remove non-ascii file");
    fs::create_dir_all(repo.join("中文")).expect("recreate non-ascii dir");
    fs::write(repo.join("中文").join("子文件"), "cjk overlap content\n")
        .expect("write non-ascii renamed child");
    fs::write(
        repo.join("中文").join("兄弟文件"),
        "CJK_REVERSE_SIBLING_SENTINEL\n",
    )
    .expect("write non-ascii reverse sibling");
    sandbox.git_ok(&repo, &["add", "-A"]);
    sandbox.git_ok(&repo, &["commit", "-qm", "纯中文文件重命名进同名目录"]);
    let cjk_reverse_commit = head_id(&sandbox, &repo);
    let cjk_reverse_diff = service
        .commit_file_diff(&worktree, &cjk_reverse_commit, None, "中文/子文件", false)
        .expect("non-ascii reverse renamed file diff");
    let cjk_reverse_patch = text_patch(&cjk_reverse_diff);
    assert!(cjk_reverse_patch.contains("rename from 中文"));
    assert!(cjk_reverse_patch.contains("rename to 中文/子文件"));
    assert!(!cjk_reverse_patch.contains("CJK_REVERSE_SIBLING_SENTINEL"));
    assert!(!cjk_reverse_patch.contains("兄弟文件"));
}

#[test]
fn truncates_large_commit_diffs_and_handles_boundaries_and_split_utf8() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("历史大文件截断");
    sandbox.init_repo(&repo);
    let _base = sandbox.commit_file(&repo, "big.txt", "a\n", "初始");

    let mut large = String::from("COMMIT_HEAD_SENTINEL\n");
    large.push_str(&"z".repeat(DIFF_PREVIEW_LIMIT_BYTES * 2));
    large.push_str("\nCOMMIT_TAIL_SENTINEL\n");
    let large_commit = sandbox.commit_file(&repo, "big.txt", &large, "大文件提交");

    let mut service = service_and_settings(&sandbox);
    let worktree = service.open_folder(&repo).expect("open repo");

    let large_diff = service
        .commit_file_diff(&worktree, &large_commit, None, "big.txt", false)
        .expect("large commit diff");
    match &large_diff.content {
        DiffContent::Text { patch, truncated } => {
            assert!(*truncated);
            assert_eq!(patch.len(), DIFF_PREVIEW_LIMIT_BYTES);
            assert!(patch.contains("COMMIT_HEAD_SENTINEL"));
            assert!(!patch.contains("COMMIT_TAIL_SENTINEL"));
        }
        other => panic!("expected truncated text diff, got {other:?}"),
    }

    // Measure exact diff header + hunk overhead for single-line commit diff.
    let probe_base = sandbox.commit_file(&repo, "exact.txt", "a\n", "基准");
    let probe_commit = sandbox.commit_file(&repo, "exact.txt", "x\n", "探测");
    let probe_diff = service
        .commit_file_diff(
            &worktree,
            &probe_commit,
            Some(&probe_base),
            "exact.txt",
            false,
        )
        .expect("probe commit diff");
    let overhead = text_patch(&probe_diff).len() - 1;

    // Exact DIFF_PREVIEW_LIMIT_BYTES commit diff.
    let exact_base = sandbox.commit_file(&repo, "exact.txt", "a\n", "复位1");
    let exact_commit = sandbox.commit_file(
        &repo,
        "exact.txt",
        &format!("{}\n", "x".repeat(DIFF_PREVIEW_LIMIT_BYTES - overhead)),
        "精确上限",
    );
    let exact_diff = service
        .commit_file_diff(
            &worktree,
            &exact_commit,
            Some(&exact_base),
            "exact.txt",
            false,
        )
        .expect("exact commit diff");
    match exact_diff.content {
        DiffContent::Text { patch, truncated } => {
            assert!(!truncated);
            assert_eq!(patch.len(), DIFF_PREVIEW_LIMIT_BYTES);
        }
        other => panic!("expected non-truncated text diff, got {other:?}"),
    }

    // DIFF_PREVIEW_LIMIT_BYTES + 1 commit diff.
    let plus_one_base = sandbox.commit_file(&repo, "exact.txt", "a\n", "复位2");
    let plus_one_commit = sandbox.commit_file(
        &repo,
        "exact.txt",
        &format!("{}\n", "x".repeat(DIFF_PREVIEW_LIMIT_BYTES - overhead + 1)),
        "超出1字节",
    );
    let plus_one_diff = service
        .commit_file_diff(
            &worktree,
            &plus_one_commit,
            Some(&plus_one_base),
            "exact.txt",
            false,
        )
        .expect("plus-one commit diff");
    match plus_one_diff.content {
        DiffContent::Text { patch, truncated } => {
            assert!(truncated);
            assert_eq!(patch.len(), DIFF_PREVIEW_LIMIT_BYTES);
        }
        other => panic!("expected truncated text diff, got {other:?}"),
    }

    // Split multi-byte UTF-8 character ('中', 3 bytes) at DIFF_PREVIEW_LIMIT_BYTES.
    let utf8_base = sandbox.commit_file(&repo, "exact.txt", "a\n", "复位3");
    let utf8_commit = sandbox.commit_file(
        &repo,
        "exact.txt",
        &format!(
            "{}中tail\n",
            "x".repeat(DIFF_PREVIEW_LIMIT_BYTES - overhead)
        ),
        "多字节UTF-8边界",
    );
    let utf8_diff = service
        .commit_file_diff(
            &worktree,
            &utf8_commit,
            Some(&utf8_base),
            "exact.txt",
            false,
        )
        .expect("split utf8 commit diff");
    match utf8_diff.content {
        DiffContent::Text { patch, truncated } => {
            assert!(truncated);
            assert_eq!(patch.len(), DIFF_PREVIEW_LIMIT_BYTES - 1);
            assert!(patch.ends_with('x'));
            assert!(!patch.contains('中'));
        }
        other => panic!("expected truncated utf8 text diff, got {other:?}"),
    }
}

#[test]
fn history_cache_hits_on_pagination_invalidates_on_head_and_ref_changes_and_preserves_topo_order() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("历史缓存仓库");
    sandbox.init_repo(&repo);

    // 构造多分支分叉合并提交图，验证分页切片与 git rev-list --topo-order 完全一致。
    let c1 = sandbox.commit_file(&repo, "base.txt", "1\n", "初始提交");
    sandbox.git_ok(&repo, &["branch", "side-a", &c1]);
    sandbox.git_ok(&repo, &["branch", "side-b", &c1]);

    sandbox.git_ok(&repo, &["checkout", "-q", "side-a"]);
    let a1 = sandbox.commit_file(&repo, "a.txt", "a1\n", "分支 A 提交 1");
    let _a2 = sandbox.commit_file(&repo, "a.txt", "a2\n", "分支 A 提交 2");

    sandbox.git_ok(&repo, &["checkout", "-q", "side-b"]);
    let _b1 = sandbox.commit_file(&repo, "b.txt", "b1\n", "分支 B 提交 1");

    sandbox.git_ok(&repo, &["checkout", "-q", "main"]);
    let _m1 = sandbox.commit_file(&repo, "m.txt", "m1\n", "主线提交 1");
    sandbox.git_ok(&repo, &["merge", "--no-ff", "-q", "side-a", "-m", "合并 A"]);
    sandbox.git_ok(&repo, &["merge", "--no-ff", "-q", "side-b", "-m", "合并 B"]);
    let head1 = head_id(&sandbox, &repo);
    sandbox.git_ok(&repo, &["tag", "v1.0", &head1]);

    let log_file = sandbox.path("history-git-spawns.log");
    let wrapper = if cfg!(windows) {
        let path = sandbox.path("history-git-wrapper.cmd");
        let script = format!(
            "@echo off\r\necho %*>>\"{}\"\r\ngit %*\r\n",
            log_file.display()
        );
        fs::write(&path, script).unwrap();
        path
    } else {
        let path = sandbox.path("history-git-wrapper.sh");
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

    let appdata = sandbox.path("appdata-cache");
    fs::create_dir_all(&appdata).expect("create appdata directory");
    let service = WorkspaceService::with_git(
        appdata.join("settings.json"),
        sandbox.git_cli_with_program(&wrapper),
    )
    .expect("load service");
    let worktree = service.open_folder(&repo).expect("open repo");

    // 第 1 页：冷启动按窗口直读，不触发全量 rev-list 预扫。
    fs::write(&log_file, b"").unwrap();
    let page1 = first_page(&service, &worktree, 2);
    assert_eq!(page1.start_commit.as_deref(), Some(head1.as_str()));
    assert_eq!(page1.commits.len(), 2);
    assert_eq!(page1.commits[0].tags, vec!["v1.0".to_owned()]);
    let page1_log = fs::read_to_string(&log_file).unwrap();
    assert!(
        !page1_log.contains("rev-list"),
        "cold first page should read window directly without rev-list:\n{page1_log}"
    );

    // 第 2 页：进入深翻页时建立拓扑 OID 缓存，第 3 页起命中缓存，不再执行 rev-list 或 for-each-ref，
    // 且使用 --no-walk=unsorted 严格保持与 git rev-list --topo-order 一致的顺序。
    let mut collected: Vec<String> = page1.commits.iter().map(|c| c.id.clone()).collect();
    let page2 = next_page(&service, &worktree, &page1, 2);
    collected.extend(page2.commits.iter().map(|c| c.id.clone()));

    fs::write(&log_file, b"").unwrap();
    let mut current = page2;
    while current.next_offset.is_some() {
        current = next_page(&service, &worktree, &current, 2);
        collected.extend(current.commits.iter().map(|c| c.id.clone()));
    }
    let page_log = fs::read_to_string(&log_file).unwrap();
    assert!(
        !page_log.contains("rev-list"),
        "cached pagination should not re-run rev-list:\n{page_log}"
    );
    assert!(
        !page_log.contains("for-each-ref"),
        "cached pagination should not re-run for-each-ref:\n{page_log}"
    );
    assert!(
        page_log.contains("--no-walk=unsorted"),
        "cached pagination should use --no-walk=unsorted:\n{page_log}"
    );

    let expected_topo: Vec<String> = sandbox
        .git_ok(&repo, &["rev-list", "--topo-order", "HEAD"])
        .lines()
        .map(str::to_owned)
        .collect();
    assert_eq!(collected, expected_topo);

    // 外部新增标签：refs 指纹变化后自动失效，commit_detail 立即看到新标签。
    sandbox.git_ok(&repo, &["tag", "v-side-a", &a1]);
    let detail_after_tag = service
        .commit_detail(&worktree, &a1, None)
        .expect("detail after external tag");
    assert_eq!(detail_after_tag.commit.tags, vec!["v-side-a".to_owned()]);

    // 外部新提交使 HEAD 前移：start_commit=None 必须失效并返回新 HEAD 历史。
    let head2 = sandbox.commit_file(&repo, "next.txt", "next\n", "新 HEAD 提交");
    let refreshed = first_page(&service, &worktree, 3);
    assert_eq!(refreshed.start_commit.as_deref(), Some(head2.as_str()));
    assert_eq!(refreshed.commits[0].id, head2);
    assert_eq!(refreshed.commits[1].id, head1);
    assert_eq!(refreshed.commits[0].branches, vec!["main".to_owned()]);
}

#[test]
fn history_scope_all_branches_branch_filter_search_and_merge_parent_switch() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("history-v02");
    sandbox.init_repo(&repo);
    let service = WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli())
        .expect("load service");
    let wt = service.open_folder(&repo).expect("open repo");

    // 空仓库 AllBranches 返回空页且不报错
    let empty_all = service
        .history(
            &wt,
            HistoryRequest {
                start_commit: None,
                scope: yug_git_core::HistoryScope::AllBranches,
                query: None,
                offset: 0,
                limit: 10,
            },
        )
        .expect("empty all branches");
    assert_eq!(empty_all.start_commit, None);
    assert!(empty_all.commits.is_empty());
    assert!(!empty_all.scan_truncated);

    // 构造多分支 + 合并提交
    let c1 = sandbox.commit_file(&repo, "base.txt", "base\n", "初始提交 alpha");
    sandbox.git_ok(&repo, &["switch", "-c", "feature"]);
    let feat_c = sandbox.commit_file(&repo, "feat.txt", "feat\n", "特性实现 beta");
    sandbox.git_ok(&repo, &["switch", "main"]);
    let main_c = sandbox.commit_file(&repo, "main.txt", "main\n", "主线更新 gamma");

    // 仅 Branch("feature") 包含 feat_c 与 c1，不包含 main_c
    let feat_page = service
        .history(
            &wt,
            HistoryRequest {
                start_commit: None,
                scope: yug_git_core::HistoryScope::Branch("feature".to_owned()),
                query: None,
                offset: 0,
                limit: 10,
            },
        )
        .expect("branch history");
    let feat_ids: Vec<&str> = feat_page.commits.iter().map(|c| c.id.as_str()).collect();
    assert!(feat_ids.contains(&feat_c.as_str()));
    assert!(feat_ids.contains(&c1.as_str()));
    assert!(!feat_ids.contains(&main_c.as_str()));

    // 不存在的分支返回 InvalidRequest
    let missing_branch = service
        .history(
            &wt,
            HistoryRequest {
                start_commit: None,
                scope: yug_git_core::HistoryScope::Branch("no-such-branch".to_owned()),
                query: None,
                offset: 0,
                limit: 10,
            },
        )
        .expect_err("missing branch must fail");
    assert_eq!(missing_branch.kind(), ErrorKind::InvalidRequest);

    // AllBranches 同时包含 main_c 与 feat_c
    let all_page = service
        .history(
            &wt,
            HistoryRequest {
                start_commit: None,
                scope: yug_git_core::HistoryScope::AllBranches,
                query: None,
                offset: 0,
                limit: 10,
            },
        )
        .expect("all branches history");
    let all_ids: Vec<&str> = all_page.commits.iter().map(|c| c.id.as_str()).collect();
    assert!(all_ids.contains(&main_c.as_str()));
    assert!(all_ids.contains(&feat_c.as_str()));
    assert!(all_ids.contains(&c1.as_str()));

    // 流式搜索：按主题（大小写不敏感）、SHA 前缀、作者名匹配并支持分页
    let by_subject = service
        .history(
            &wt,
            HistoryRequest {
                start_commit: None,
                scope: yug_git_core::HistoryScope::AllBranches,
                query: Some("BETA".to_owned()),
                offset: 0,
                limit: 10,
            },
        )
        .expect("search by subject");
    assert_eq!(by_subject.commits.len(), 1);
    assert_eq!(by_subject.commits[0].id, feat_c);
    assert!(!by_subject.scan_truncated);

    let sha_prefix = &main_c[..8];
    let by_sha = service
        .history(
            &wt,
            HistoryRequest {
                start_commit: None,
                scope: yug_git_core::HistoryScope::AllBranches,
                query: Some(sha_prefix.to_owned()),
                offset: 0,
                limit: 10,
            },
        )
        .expect("search by sha prefix");
    assert_eq!(by_sha.commits.len(), 1);
    assert_eq!(by_sha.commits[0].id, main_c);

    let by_author_page1 = service
        .history(
            &wt,
            HistoryRequest {
                start_commit: None,
                scope: yug_git_core::HistoryScope::AllBranches,
                query: Some("test@example.com".to_owned()),
                offset: 0,
                limit: 2,
            },
        )
        .expect("search by author email page 1");
    assert_eq!(by_author_page1.commits.len(), 2);
    assert_eq!(by_author_page1.next_offset, Some(2));

    // 合并 feature 到 main，验证 commit_detail 切换 parent_id 返回对应父提交的改动文件清单
    sandbox.git_ok(&repo, &["merge", "--no-edit", "feature"]);
    let merge_id = sandbox.rev_parse_head(&repo).expect("merge commit");

    let detail_p1 = service
        .commit_detail(&wt, &merge_id, Some(&main_c))
        .expect("detail vs first parent");
    assert_eq!(detail_p1.base.parent_id(), Some(main_c.as_str()));
    assert!(detail_p1.files.iter().any(|f| f.path == "feat.txt"));
    assert!(!detail_p1.files.iter().any(|f| f.path == "main.txt"));

    let detail_p2 = service
        .commit_detail(&wt, &merge_id, Some(&feat_c))
        .expect("detail vs second parent");
    assert_eq!(detail_p2.base.parent_id(), Some(feat_c.as_str()));
    assert!(detail_p2.files.iter().any(|f| f.path == "main.txt"));
    assert!(!detail_p2.files.iter().any(|f| f.path == "feat.txt"));
}

#[test]
fn commit_file_diff_full_context_expands_omitted_lines() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("history-full-ctx");
    sandbox.init_repo(&repo);
    let mut lines: Vec<String> = (1..=30).map(|i| format!("line-{i:02}")).collect();
    let base_text = format!("{}\n", lines.join("\n"));
    let _c1 = sandbox.commit_file(&repo, "long.txt", &base_text, "init long");
    lines[15] = "line-16-changed".to_owned();
    let edited_text = format!("{}\n", lines.join("\n"));
    let c2 = sandbox.commit_file(&repo, "long.txt", &edited_text, "edit middle");

    let service = WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli())
        .expect("load service");
    let wt = service.open_folder(&repo).expect("open");

    let compact = service
        .commit_file_diff(&wt, &c2, None, "long.txt", false)
        .expect("compact diff");
    let full = service
        .commit_file_diff(&wt, &c2, None, "long.txt", true)
        .expect("full context diff");

    match (&compact.content, &full.content) {
        (
            DiffContent::Text {
                patch: compact_patch,
                ..
            },
            DiffContent::Text {
                patch: full_patch,
                truncated,
            },
        ) => {
            assert!(!truncated);
            assert!(!compact_patch.contains("line-01"));
            assert!(full_patch.contains("line-01"));
            assert!(full_patch.contains("line-30"));
            assert!(full_patch.contains("+line-16-changed"));
        }
        other => panic!("expected text diffs, got {other:?}"),
    }
}

#[test]
fn commit_file_diff_reuses_cached_changed_files_from_commit_detail_without_rescanning_renames() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("history-commit-files-cache");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "alpha.txt", "a1\na2\na3\n", "base alpha");
    sandbox.commit_file(&repo, "old-name.txt", "rename-body-1\nrename-body-2\n", "base rename");

    fs::write(repo.join("alpha.txt"), "a1\na2-edited\na3\n").unwrap();
    sandbox.git_ok(&repo, &["mv", "old-name.txt", "new-name.txt"]);
    fs::write(repo.join("new-name.txt"), "rename-body-1\nrename-body-2\nextra\n").unwrap();
    sandbox.git_ok(&repo, &["add", "--", "alpha.txt", "new-name.txt"]);
    sandbox.git_ok(&repo, &["commit", "-m", "edit and rename"]);
    let commit_id = head_id(&sandbox, &repo);

    let log_file = sandbox.path("commit-diff-cache-spawns.log");
    let wrapper = if cfg!(windows) {
        let path = sandbox.path("history-diff-wrapper.cmd");
        let script = format!(
            "@echo off\r\n:retry\r\n(echo %*)>>\"{}\" 2>nul || goto retry\r\ngit %*\r\n",
            log_file.display()
        );
        fs::write(&path, script).unwrap();
        path
    } else {
        let path = sandbox.path("history-diff-wrapper.sh");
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

    let service = WorkspaceService::with_git(
        sandbox.path("settings.json"),
        sandbox.git_cli_with_program(&wrapper),
    )
    .expect("load service");
    let wt = service.open_folder(&repo).expect("open");

    // 首次读取提交详情，填充提交变更文件缓存。
    let detail = service
        .commit_detail(&wt, &commit_id, None)
        .expect("commit detail");
    assert_eq!(detail.files.len(), 2);

    // 再次读取同一提交详情应完全复用工作树上下文、提交元数据、引用和改动文件缓存。
    fs::write(&log_file, b"").unwrap();
    let repeated_detail = service
        .commit_detail(&wt, &commit_id, None)
        .expect("repeated commit detail");
    assert_eq!(repeated_detail.commit.id, commit_id);
    let repeat_log = fs::read_to_string(&log_file).expect("read repeat detail spawn log");
    assert!(
        repeat_log.trim().is_empty(),
        "repeated commit detail must not spawn git subprocesses:\n{repeat_log}"
    );

    // 清空日志后连续查看多个文件差异（含重命名文件），每次只派生 1 次 diff，不再解析路径、校验对象或重扫改动文件。
    fs::write(&log_file, b"").unwrap();
    let alpha_diff = service
        .commit_file_diff(&wt, &commit_id, None, "alpha.txt", false)
        .expect("alpha diff");
    let rename_diff = service
        .commit_file_diff(&wt, &commit_id, None, "new-name.txt", false)
        .expect("rename diff");
    assert_eq!(rename_diff.original_path.as_deref(), Some("old-name.txt"));
    match &alpha_diff.content {
        DiffContent::Text { patch, .. } => assert!(patch.contains("+a2-edited")),
        other => panic!("expected text diff for alpha.txt, got {other:?}"),
    }
    match &rename_diff.content {
        DiffContent::Text { patch, .. } => assert!(patch.contains("+extra")),
        other => panic!("expected text diff for new-name.txt, got {other:?}"),
    }

    let log_text = fs::read_to_string(&log_file).expect("read diff spawn log");
    let spawn_lines: Vec<&str> = log_text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    assert_eq!(
        spawn_lines.len(),
        2,
        "each file diff should spawn only git diff:\n{log_text}"
    );
    assert!(
        spawn_lines
            .iter()
            .all(|line| line.split_whitespace().any(|part| part == "diff")),
        "file diffs should only run git diff subprocesses:\n{log_text}"
    );
    assert!(
        !log_text.contains("--name-status"),
        "commit_file_diff must reuse cached changed files without re-running --name-status:\n{log_text}"
    );
}

#[test]
fn history_search_reuses_cached_pages_and_invalidates_all_branches_on_ref_changes() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("history-search-cache");
    sandbox.init_repo(&repo);
    let _c1 = sandbox.commit_file(&repo, "base.txt", "0\n", "初始 alpha");
    let c2 = sandbox.commit_file(&repo, "base.txt", "1\n", "needle 第一条");
    let c3 = sandbox.commit_file(&repo, "base.txt", "2\n", "needle 第二条");
    let c4 = sandbox.commit_file(&repo, "base.txt", "3\n", "needle 第三条");
    let _c5 = sandbox.commit_file(&repo, "base.txt", "4\n", "main update");

    let log_file = sandbox.path("history-search-spawns.log");
    let wrapper = if cfg!(windows) {
        let path = sandbox.path("history-search-wrapper.cmd");
        let script = format!(
            "@echo off\r\n:retry\r\n(echo %*)>>\"{}\" 2>nul || goto retry\r\ngit %*\r\n",
            log_file.display()
        );
        fs::write(&path, script).unwrap();
        path
    } else {
        let path = sandbox.path("history-search-wrapper.sh");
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

    let service = WorkspaceService::with_git(
        sandbox.path("settings.json"),
        sandbox.git_cli_with_program(&wrapper),
    )
    .expect("load service");
    let wt = service.open_folder(&repo).expect("open");

    let search = |offset: usize, limit: usize| {
        service
            .history(
                &wt,
                HistoryRequest {
                    start_commit: None,
                    scope: yug_git_core::HistoryScope::AllBranches,
                    query: Some("NEEDLE".to_owned()),
                    offset,
                    limit,
                },
            )
            .expect("search history")
    };

    fs::write(&log_file, b"").unwrap();
    let page1 = search(0, 2);
    let page1_ids: Vec<&str> = page1.commits.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(page1_ids, vec![c4.as_str(), c3.as_str()]);
    assert_eq!(page1.next_offset, Some(2));
    assert!(!page1.scan_truncated);

    fs::write(&log_file, b"").unwrap();
    let page2 = search(2, 2);
    let page2_ids: Vec<&str> = page2.commits.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(page2_ids, vec![c2.as_str()]);
    assert_eq!(page2.next_offset, None);
    assert!(!page2.scan_truncated);
    let page_log = fs::read_to_string(&log_file).unwrap();
    assert!(
        !page_log.contains("--max-count=50001"),
        "cached search page must not rescan full history:\n{page_log}"
    );
    assert!(
        page_log.contains("--no-walk=unsorted"),
        "cached search page should only load page commit metadata:\n{page_log}"
    );

    // 新增分支引用（HEAD 不变）应使全分支搜索缓存失效并包含分支独占提交。
    sandbox.git_ok(&repo, &["switch", "-q", "-c", "feature-search"]);
    let feature_commit = sandbox.commit_file(&repo, "feature.txt", "f\n", "needle 分支提交");
    sandbox.git_ok(&repo, &["switch", "-q", "main"]);
    let with_branch = search(0, 10);
    assert!(with_branch
        .commits
        .iter()
        .any(|commit| commit.id == feature_commit));

    // 删除分支（HEAD 仍不变）后必须重新扫描且不再返回已不可达的分支提交。
    sandbox.git_ok(&repo, &["branch", "-D", "feature-search"]);
    let after_delete = search(0, 10);
    assert!(!after_delete
        .commits
        .iter()
        .any(|commit| commit.id == feature_commit));
    let after_ids: Vec<&str> = after_delete.commits.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(after_ids, vec![c4.as_str(), c3.as_str(), c2.as_str()]);

    // 主分支新提交使 HEAD 前移，搜索缓存同样失效并立即返回新命中。
    let new_head = sandbox.commit_file(&repo, "base.txt", "5\n", "needle 新 HEAD");
    let after_commit = search(0, 2);
    assert_eq!(after_commit.commits[0].id, new_head);
    assert_eq!(after_commit.commits[1].id, c4);
}

#[test]
fn shallow_deepen_and_unshallow_invalidate_single_commit_history_and_search_caches() {
    let sandbox = TestSandbox::new();
    let origin = sandbox.path("shallow-origin");
    sandbox.init_repo(&origin);
    let c1 = sandbox.commit_file(&origin, "a.txt", "1\n", "ancient needle first");
    let c2 = sandbox.commit_file(&origin, "a.txt", "2\n", "middle needle second");
    let c3 = sandbox.commit_file(&origin, "a.txt", "3\n", "latest tip");

    let shallow_repo = sandbox.path("shallow-clone");
    let origin_url = format!("file:///{}", origin.to_string_lossy().replace('\\', "/"));
    sandbox.git_ok(
        &origin,
        &[
            "clone",
            "--depth=1",
            &origin_url,
            &shallow_repo.to_string_lossy(),
        ],
    );

    let service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&shallow_repo).expect("open shallow");

    let list_head = || {
        service
            .history(
                &wt,
                HistoryRequest {
                    start_commit: None,
                    scope: yug_git_core::HistoryScope::CurrentHead,
                    query: None,
                    offset: 0,
                    limit: 10,
                },
            )
            .expect("list current head")
    };
    let search_head = || {
        service
            .history(
                &wt,
                HistoryRequest {
                    start_commit: None,
                    scope: yug_git_core::HistoryScope::CurrentHead,
                    query: Some("needle".to_owned()),
                    offset: 0,
                    limit: 10,
                },
            )
            .expect("search current head")
    };

    // depth=1 时仅能看到尖端 c3，搜不到更早的 needle 提交。
    let initial_list = list_head();
    let initial_ids: Vec<&str> = initial_list.commits.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(initial_ids, vec![c3.as_str()]);
    assert!(search_head().commits.is_empty());
    let initial_detail = service
        .commit_detail(&wt, &c3, None)
        .expect("initial shallow detail");
    assert!(initial_detail.commit.parent_ids.is_empty());
    assert_eq!(initial_detail.base, CommitBase::EmptyTree);

    // deepen=1 仅改写 .git/shallow（等长替换边界 OID），HEAD OID 保持 c3 不变。
    sandbox.git_ok(&shallow_repo, &["fetch", "--deepen=1"]);
    let deepened_list = list_head();
    let deepened_ids: Vec<&str> = deepened_list
        .commits
        .iter()
        .map(|c| c.id.as_str())
        .collect();
    assert_eq!(deepened_ids, vec![c3.as_str(), c2.as_str()]);
    let deepened_search = search_head();
    let deepened_search_ids: Vec<&str> = deepened_search
        .commits
        .iter()
        .map(|c| c.id.as_str())
        .collect();
    assert_eq!(deepened_search_ids, vec![c2.as_str()]);
    let deepened_detail = service
        .commit_detail(&wt, &c3, None)
        .expect("deepened commit detail");
    assert_eq!(deepened_detail.commit.parent_ids, vec![c2.clone()]);
    assert_eq!(
        deepened_detail.base,
        CommitBase::Parent {
            commit_id: c2.clone()
        }
    );

    // unshallow 删除 .git/shallow，HEAD OID 仍保持 c3 不变，应立即返回全部历史与搜索命中。
    sandbox.git_ok(&shallow_repo, &["fetch", "--unshallow"]);
    let full_list = list_head();
    let full_ids: Vec<&str> = full_list.commits.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(full_ids, vec![c3.as_str(), c2.as_str(), c1.as_str()]);
    let full_search = search_head();
    let full_search_ids: Vec<&str> = full_search.commits.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(full_search_ids, vec![c2.as_str(), c1.as_str()]);
    let full_detail = service
        .commit_detail(&wt, &c3, None)
        .expect("full commit detail");
    assert_eq!(full_detail.commit.parent_ids, vec![c2.clone()]);
    let middle_detail = service
        .commit_detail(&wt, &c2, None)
        .expect("middle commit detail");
    assert_eq!(middle_detail.commit.parent_ids, vec![c1.clone()]);
    assert_eq!(middle_detail.base, CommitBase::Parent { commit_id: c1 });
}

#[test]
fn replace_ref_graft_invalidates_commit_metadata_cache() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("replace-ref-cache");
    sandbox.init_repo(&repo);
    let c1 = sandbox.commit_file(&repo, "a.txt", "1\n", "初始提交");
    let c2 = sandbox.commit_file(&repo, "a.txt", "2\n", "第二次提交");

    let service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&repo).expect("open repo");

    // 预热 c2 的提交元数据缓存，初始父提交为 c1。
    let before = service
        .commit_detail(&wt, &c2, None)
        .expect("detail before replace");
    assert_eq!(before.commit.parent_ids, vec![c1.clone()]);
    assert_eq!(
        before.base,
        CommitBase::Parent {
            commit_id: c1.clone()
        }
    );

    // 使用 git replace --graft 移除 c2 的父提交：OID 与 shallow 均不变，仅 refs/replace/* 变化。
    sandbox.git_ok(&repo, &["replace", "--graft", &c2]);
    let after_graft = service
        .commit_detail(&wt, &c2, None)
        .expect("detail after replace --graft");
    assert!(after_graft.commit.parent_ids.is_empty());
    assert_eq!(after_graft.base, CommitBase::EmptyTree);

    let diff_after_graft = service
        .commit_file_diff(&wt, &c2, None, "a.txt", false)
        .expect("diff after replace --graft");
    assert_eq!(diff_after_graft.base, CommitBase::EmptyTree);

    // 删除替换引用后应立即恢复原始父提交。
    sandbox.git_ok(&repo, &["replace", "-d", &c2]);
    let after_delete = service
        .commit_detail(&wt, &c2, None)
        .expect("detail after replace -d");
    assert_eq!(after_delete.commit.parent_ids, vec![c1.clone()]);
    assert_eq!(after_delete.base, CommitBase::Parent { commit_id: c1 });
}

#[test]
fn replace_ref_graft_invalidates_single_start_history_and_search_caches() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("replace-ref-history-cache");
    sandbox.init_repo(&repo);
    let c1 = sandbox.commit_file(&repo, "a.txt", "1\n", "初始 needle 提交");
    let c2 = sandbox.commit_file(&repo, "a.txt", "2\n", "第二次 needle 提交");

    let service = service_and_settings(&sandbox);
    let wt = service.open_folder(&repo).expect("open repo");

    let list_from_c2 = || {
        service
            .history(
                &wt,
                HistoryRequest {
                    start_commit: Some(c2.clone()),
                    scope: yug_git_core::HistoryScope::CurrentHead,
                    query: None,
                    offset: 0,
                    limit: 10,
                },
            )
            .expect("list fixed start history")
    };
    let search_from_c2 = || {
        service
            .history(
                &wt,
                HistoryRequest {
                    start_commit: Some(c2.clone()),
                    scope: yug_git_core::HistoryScope::CurrentHead,
                    query: Some("needle".to_owned()),
                    offset: 0,
                    limit: 10,
                },
            )
            .expect("search fixed start history")
    };

    // 预热固定起点 c2 的历史列表与搜索缓存，此时可沿父提交追溯到 c1。
    let before_list_ids: Vec<String> = list_from_c2()
        .commits
        .iter()
        .map(|commit| commit.id.clone())
        .collect();
    assert_eq!(before_list_ids, vec![c2.clone(), c1.clone()]);
    let before_search_ids: Vec<String> = search_from_c2()
        .commits
        .iter()
        .map(|commit| commit.id.clone())
        .collect();
    assert_eq!(before_search_ids, vec![c2.clone(), c1.clone()]);

    // 使用 git replace --graft 移除 c2 的父提交：OID 与 shallow 均不变，仅 refs/replace/* 变化。
    sandbox.git_ok(&repo, &["replace", "--graft", &c2]);
    let after_list = list_from_c2();
    assert_eq!(after_list.commits.len(), 1);
    assert_eq!(after_list.commits[0].id, c2);
    assert!(after_list.commits[0].parent_ids.is_empty());
    let after_search_ids: Vec<String> = search_from_c2()
        .commits
        .iter()
        .map(|commit| commit.id.clone())
        .collect();
    assert_eq!(after_search_ids, vec![c2.clone()]);
    let after_detail = service
        .commit_detail(&wt, &c2, None)
        .expect("detail after replace --graft");
    assert!(after_detail.commit.parent_ids.is_empty());

    // 删除替换引用后，固定起点的历史列表与搜索应立即恢复包含 c1。
    sandbox.git_ok(&repo, &["replace", "-d", &c2]);
    let restored_list_ids: Vec<String> = list_from_c2()
        .commits
        .iter()
        .map(|commit| commit.id.clone())
        .collect();
    assert_eq!(restored_list_ids, vec![c2.clone(), c1.clone()]);
    let restored_search_ids: Vec<String> = search_from_c2()
        .commits
        .iter()
        .map(|commit| commit.id.clone())
        .collect();
    assert_eq!(restored_search_ids, vec![c2.clone(), c1.clone()]);
}
