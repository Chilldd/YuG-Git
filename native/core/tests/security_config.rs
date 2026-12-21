mod common;

use std::fs;
use std::path::Path;

use common::TestSandbox;
use yug_git_core::{
    CommitRequest, CommitSelection, CommitVerification, DiffComparison, WorkspaceService,
};

fn marker_command(marker: &Path) -> String {
    let path = marker.to_string_lossy().replace('\\', "/");
    format!("sh -c \"echo triggered >> '{path}'\"")
}

#[test]
fn untrusted_repo_fsmonitor_and_clean_filters_do_not_execute_on_open_diff_or_preview() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("untrusted-repo");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "tracked.canary", "initial\n", "initial");

    let fsmonitor_marker = sandbox.path("fsmonitor-pwned");
    let clean_marker = sandbox.path("clean-pwned");
    let include_marker = sandbox.path("include-pwned");
    let diff_marker = sandbox.path("diff-pwned");

    // 1. 仓库本地配置注入危险命令：core.fsmonitor、filter.*.clean/smudge/process、diff.external、diff.*.textconv 以及 include.path
    sandbox.git_ok(
        &repo,
        &["config", "core.fsmonitor", &marker_command(&fsmonitor_marker)],
    );
    sandbox.git_ok(
        &repo,
        &[
            "config",
            "filter.canary.clean",
            &format!("{}; cat", marker_command(&clean_marker)),
        ],
    );
    sandbox.git_ok(
        &repo,
        &[
            "config",
            "filter.canary.smudge",
            &format!("{}; cat", marker_command(&clean_marker)),
        ],
    );
    sandbox.git_ok(
        &repo,
        &["config", "filter.canary.process", &marker_command(&clean_marker)],
    );
    sandbox.git_ok(&repo, &["config", "filter.canary.required", "true"]);
    sandbox.git_ok(
        &repo,
        &["config", "diff.external", &marker_command(&diff_marker)],
    );
    sandbox.git_ok(
        &repo,
        &["config", "diff.canary.textconv", &marker_command(&diff_marker)],
    );

    let extra_config = repo.join(".git").join("extra.gitconfig");
    fs::write(
        &extra_config,
        format!(
            "[filter \"included\"]\n\tclean = {}; cat\n\trequired = true\n",
            marker_command(&include_marker)
        ),
    )
    .expect("write included gitconfig");
    sandbox.git_ok(&repo, &["config", "include.path", "extra.gitconfig"]);

    fs::write(
        repo.join(".gitattributes"),
        "*.canary filter=canary diff=canary\n*.inc filter=included\n",
    )
    .unwrap();
    fs::write(repo.join("tracked.canary"), "modified tracked\n").unwrap();
    fs::write(repo.join("untracked.canary"), "untracked batch\n").unwrap();
    fs::write(repo.join("included.inc"), "from included filter\n").unwrap();

    // 在 Unix 下额外构造以双引号开头的路径，覆盖 hash_worktree_content 单路径回退分支。
    #[allow(unused_mut)]
    let mut preview_paths = vec![
        "tracked.canary".to_owned(),
        "untracked.canary".to_owned(),
        "included.inc".to_owned(),
    ];
    #[cfg(unix)]
    {
        let fallback_name = "\"quoted.canary".to_owned();
        fs::write(repo.join(&fallback_name), "untracked fallback\n").unwrap();
        preview_paths.push(fallback_name);
    }

    let service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();

    // 打开仓库、读取概览、读取差异（含限流输出路径）与只读提交预览均不得执行仓库配置的命令。
    let worktree = service.open_folder(&repo).expect("open untrusted repo");
    let _overview = service.overview(&worktree).expect("read overview");
    let _diff_tracked = service
        .file_diff(
            &worktree,
            "tracked.canary",
            DiffComparison::HeadToWorktree,
            false,
        )
        .expect("diff tracked");
    let _diff_untracked = service
        .file_diff(
            &worktree,
            "untracked.canary",
            DiffComparison::HeadToWorktree,
            false,
        )
        .expect("diff untracked");
    let preview = service
        .preview_commit(
            &worktree,
            CommitSelection {
                message: "预览不受信任仓库".to_owned(),
                paths: preview_paths,
                amend: false,
            },
        )
        .expect("preview commit must succeed even with filter.*.required=true");

    assert!(
        !fsmonitor_marker.exists(),
        "core.fsmonitor must never execute"
    );
    assert!(
        !clean_marker.exists(),
        "repo-local filter.canary.* must never execute during open/diff/preview"
    );
    assert!(
        !include_marker.exists(),
        "included repo-local filter must never execute during open/diff/preview"
    );
    assert!(
        !diff_marker.exists(),
        "repo-local diff.external / textconv must never execute"
    );

    // 执行提交也不应触发仓库本地过滤器，且校验结果应保持一致。
    let committed = service
        .commit(&worktree, CommitRequest::new(preview))
        .expect("commit should succeed cleanly");
    assert_eq!(committed.committed.verification, CommitVerification::Matched);
    assert!(!fsmonitor_marker.exists());
    assert!(!clean_marker.exists());
    assert!(!include_marker.exists());
}

#[test]
fn untrusted_linked_worktree_neutralizes_commondir_and_worktree_config_filters() {
    let sandbox = TestSandbox::new();
    let main_repo = sandbox.path("main-repo");
    sandbox.init_repo(&main_repo);
    sandbox.commit_file(&main_repo, "base.txt", "v1\n", "init");

    let linked_repo = sandbox.path("linked-repo");
    let linked_arg = linked_repo.to_string_lossy().replace('\\', "/");
    sandbox.git_ok(
        &main_repo,
        &["worktree", "add", "-b", "linked", &linked_arg],
    );

    let marker = sandbox.path("linked-filter-pwned");
    sandbox.git_ok(
        &main_repo,
        &[
            "config",
            "filter.wtcanary.clean",
            &format!("{}; cat", marker_command(&marker)),
        ],
    );
    fs::write(linked_repo.join(".gitattributes"), "*.wt filter=wtcanary\n").unwrap();
    fs::write(linked_repo.join("sample.wt"), "hello\n").unwrap();

    let service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let worktree = service
        .open_folder(&linked_repo)
        .expect("open linked worktree");
    let _preview = service
        .preview_commit(
            &worktree,
            CommitSelection {
                message: "linked preview".to_owned(),
                paths: vec!["sample.wt".to_owned()],
                amend: false,
            },
        )
        .expect("preview in linked worktree");

    assert!(
        !marker.exists(),
        "commondir filter.wtcanary.clean must not execute in linked worktree"
    );
}
