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

#[test]
fn untrusted_repo_bom_multi_section_and_oversized_config_are_blocked() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("untrusted-parser-edge");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "sample.edge", "v1\n", "init");

    let bom_marker = sandbox.path("bom-marker");
    let multi_marker = sandbox.path("multi-marker");
    let config_path = repo.join(".git").join("config");
    let orig_config = fs::read_to_string(&config_path).expect("read config");

    // 1. UTF-8 BOM 开头 + 同行多节头均须被本地安全扫描识别并覆盖。
    let mut patched = String::from("\u{feff}");
    patched.push_str(&format!(
        "[filter \"bomfilt\"]\n\tclean = {}; cat\n\trequired = true\n",
        marker_command(&bom_marker)
    ));
    patched.push_str(&format!(
        "[core][filter \"multifilt\"] clean = {}; cat\n\trequired = true\n",
        marker_command(&multi_marker)
    ));
    patched.push_str(&orig_config);
    fs::write(&config_path, patched.as_bytes()).expect("write bom/multi-section config");
    fs::write(
        repo.join(".gitattributes"),
        "*.edge filter=bomfilt\n*.multi filter=multifilt\n",
    )
    .expect("write gitattributes");
    fs::write(repo.join("sample.edge"), "v2\n").expect("modify edge");
    fs::write(repo.join("sample.multi"), "m1\n").expect("write multi");

    let service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&repo).expect("open repo with bom/multi");
    let _ = service.overview(&wt).expect("overview");
    let _ = service
        .preview_commit(
            &wt,
            CommitSelection {
                message: "check parser edge".to_owned(),
                paths: vec!["sample.edge".to_owned(), "sample.multi".to_owned()],
                amend: false,
            },
        )
        .expect("preview should neutralize bom and multi-section filters");
    assert!(!bom_marker.exists(), "BOM section filter must not execute");
    assert!(
        !multi_marker.exists(),
        "same-line multi-section filter must not execute"
    );

    // 2. 超过 1 MiB 上限的仓库本地配置必须 fail-closed 拒绝执行 Git 命令。
    let mut oversized = vec![b'#'; 1024 * 1024 + 128];
    oversized.push(b'\n');
    oversized.extend_from_slice(orig_config.as_bytes());
    fs::write(&config_path, &oversized).expect("write oversized config");
    let err = service
        .overview(&wt)
        .expect_err("oversized repo-local config must fail closed");
    assert_eq!(err.kind(), yug_git_core::ErrorKind::GitCommandFailed);
    assert!(err.reason().contains("安全校验") || err.reason().contains("安全扫描上限"));
}

#[test]
fn untrusted_repo_hooks_gpg_and_remote_vcs_do_not_execute() {
    let sandbox = TestSandbox::new();
    let repo = sandbox.path("untrusted-exec-entries");
    sandbox.init_repo(&repo);
    sandbox.commit_file(&repo, "a.txt", "v1\n", "init");
    // 移除 TestSandbox::configure_repo 写入的本地 hooksPath，测试默认 .git/hooks 与仓库级 core.hooksPath。
    sandbox.git_ok(&repo, &["config", "--unset-all", "core.hooksPath"]);

    let default_hook_marker = sandbox.path("default-hook-marker");
    let local_hook_marker = sandbox.path("local-hook-marker");
    let gpg_marker = sandbox.path("gpg-marker");
    let ssh_gpg_marker = sandbox.path("ssh-gpg-marker");

    // 1. 默认 .git/hooks/pre-commit 与 post-checkout 不得执行。
    let default_hooks_dir = repo.join(".git").join("hooks");
    let default_script = format!(
        "#!/bin/sh\necho ran >> '{}'\nexit 0\n",
        default_hook_marker.to_string_lossy().replace('\\', "/")
    );
    sandbox.install_hook(&default_hooks_dir, "pre-commit", &default_script);
    sandbox.install_hook(&default_hooks_dir, "post-checkout", &default_script);

    let service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();
    let wt = service.open_folder(&repo).expect("open repo");

    // 切换新建分支并提交，验证默认 .git/hooks 不执行。
    service
        .create_branch(&wt, "feature-safe")
        .expect("create and switch branch");
    fs::write(repo.join("a.txt"), "v2\n").unwrap();
    let preview = service
        .preview_commit(
            &wt,
            CommitSelection {
                message: "commit without default hooks".to_owned(),
                paths: vec!["a.txt".to_owned()],
                amend: false,
            },
        )
        .expect("preview");
    service
        .commit(&wt, CommitRequest::new(preview))
        .expect("commit succeeds");
    assert!(
        !default_hook_marker.exists(),
        "default .git/hooks scripts must never execute"
    );

    // 2. 仓库本地 core.hooksPath 不得执行。
    let repo_hooks_dir = sandbox.path("repo-local-hooks");
    let local_script = format!(
        "#!/bin/sh\necho ran >> '{}'\nexit 0\n",
        local_hook_marker.to_string_lossy().replace('\\', "/")
    );
    sandbox.install_hook(&repo_hooks_dir, "pre-commit", &local_script);
    sandbox.git_ok(
        &repo,
        &[
            "config",
            "core.hooksPath",
            &repo_hooks_dir.to_string_lossy().replace('\\', "/"),
        ],
    );
    fs::write(repo.join("a.txt"), "v3\n").unwrap();
    let preview2 = service
        .preview_commit(
            &wt,
            CommitSelection {
                message: "commit without repo-local hooksPath".to_owned(),
                paths: vec!["a.txt".to_owned()],
                amend: false,
            },
        )
        .expect("preview2");
    service
        .commit(&wt, CommitRequest::new(preview2))
        .expect("commit2 succeeds");
    assert!(
        !local_hook_marker.exists(),
        "repo-local core.hooksPath must never execute"
    );

    // 3. 仓库本地 gpg.program 与 gpg.ssh.program / defaultKeyCommand 不得执行。
    let make_helper = |name: &str, marker: &Path| -> String {
        let (path, content) = if cfg!(windows) {
            (
                sandbox.path(&format!("{name}.cmd")),
                format!(
                    "@echo off\r\necho ran > \"{}\"\r\nexit /b 1\r\n",
                    marker.display()
                ),
            )
        } else {
            (
                sandbox.path(name),
                format!(
                    "#!/bin/sh\necho ran >> '{}'\nexit 1\n",
                    marker.to_string_lossy().replace('\\', "/")
                ),
            )
        };
        fs::write(&path, content).expect("write helper");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut perms = fs::metadata(&path).unwrap().permissions();
            perms.set_mode(0o755);
            fs::set_permissions(&path, perms).unwrap();
        }
        path.to_string_lossy().replace('\\', "/")
    };

    let gpg_helper = make_helper("repo-gpg", &gpg_marker);
    sandbox.git_ok(&repo, &["config", "commit.gpgsign", "true"]);
    sandbox.git_ok(&repo, &["config", "gpg.program", &gpg_helper]);
    fs::write(repo.join("a.txt"), "v4\n").unwrap();
    let preview3 = service
        .preview_commit(
            &wt,
            CommitSelection {
                message: "gpg neutralized".to_owned(),
                paths: vec!["a.txt".to_owned()],
                amend: false,
            },
        )
        .expect("preview3");
    let _ = service.commit(&wt, CommitRequest::new(preview3));
    assert!(!gpg_marker.exists(), "repo-local gpg.program must not execute");

    let ssh_helper = make_helper("repo-ssh-gpg", &ssh_gpg_marker);
    sandbox.git_ok(&repo, &["config", "--unset", "gpg.program"]);
    sandbox.git_ok(&repo, &["config", "gpg.format", "ssh"]);
    sandbox.git_ok(&repo, &["config", "gpg.ssh.program", &ssh_helper]);
    sandbox.git_ok(&repo, &["config", "gpg.ssh.defaultKeyCommand", &ssh_helper]);
    let preview4 = service
        .preview_commit(
            &wt,
            CommitSelection {
                message: "ssh gpg neutralized".to_owned(),
                paths: vec!["a.txt".to_owned()],
                amend: false,
            },
        )
        .expect("preview4");
    let _ = service.commit(&wt, CommitRequest::new(preview4));
    assert!(
        !ssh_gpg_marker.exists(),
        "repo-local gpg.ssh.program / defaultKeyCommand must not execute"
    );

    // 4. 仓库本地 remote.origin.vcs 须被覆盖为空，不得触发外部 remote helper。
    sandbox.git_ok(&repo, &["remote", "add", "origin", "https://example.invalid/repo.git"]);
    sandbox.git_ok(&repo, &["config", "remote.origin.vcs", "untrustedhelper"]);
    let fetch_err = service
        .fetch(&wt)
        .expect_err("remote with neutralized vcs should fail cleanly");
    let diag = fetch_err.diagnostics().unwrap_or("");
    assert!(
        !diag.contains("untrustedhelper"),
        "repo-local remote.origin.vcs must be neutralized, diagnostics: {diag}"
    );
}

#[test]
fn untrusted_worktree_config_merge_driver_and_remote_packs_are_neutralized() {
    let sandbox = TestSandbox::new();
    let main_repo = sandbox.path("main-wt-sec");
    sandbox.init_repo(&main_repo);
    sandbox.commit_file(&main_repo, "shared.txt", "line1\n", "init");
    sandbox.git_ok(&main_repo, &["config", "extensions.worktreeConfig", "true"]);

    let linked_repo = sandbox.path("linked-wt-sec");
    sandbox.git_ok(
        &main_repo,
        &[
            "worktree",
            "add",
            "-b",
            "wt-branch",
            &linked_repo.to_string_lossy().replace('\\', "/"),
        ],
    );

    // 1. config.worktree 隔离配置中的过滤器不得执行。
    let wt_marker = sandbox.path("wt-config-marker");
    sandbox.git_ok(
        &linked_repo,
        &[
            "config",
            "--worktree",
            "filter.wtiso.clean",
            &format!("{}; cat", marker_command(&wt_marker)),
        ],
    );
    sandbox.git_ok(
        &linked_repo,
        &["config", "--worktree", "filter.wtiso.required", "true"],
    );
    fs::write(linked_repo.join(".gitattributes"), "*.iso filter=wtiso\n").unwrap();
    fs::write(linked_repo.join("sample.iso"), "hello\n").unwrap();

    // 2. merge.<name>.driver 在合并冲突时不得执行。
    let merge_marker = sandbox.path("merge-driver-marker");
    sandbox.git_ok(
        &main_repo,
        &[
            "config",
            "merge.custom.driver",
            &marker_command(&merge_marker),
        ],
    );
    sandbox.commit_file(&main_repo, ".gitattributes", "*.drv merge=custom\n", "attrs");
    sandbox.commit_file(&main_repo, "conflict.drv", "base\n", "base drv");
    sandbox.git_ok(&main_repo, &["branch", "side-drv"]);
    sandbox.commit_file(&main_repo, "conflict.drv", "main-edit\n", "main drv");
    sandbox.git_ok(&main_repo, &["switch", "side-drv"]);
    sandbox.commit_file(&main_repo, "conflict.drv", "side-edit\n", "side drv");
    sandbox.git_ok(&main_repo, &["switch", "main"]);

    // 3. remote.origin.uploadpack / receivepack / proxy 须被覆盖为安全值。
    let remote_bare = sandbox.path("remote-bare.git");
    fs::create_dir_all(&remote_bare).unwrap();
    sandbox.git_ok(&remote_bare, &["init", "--bare"]);
    let pack_marker = sandbox.path("uploadpack-marker");
    sandbox.git_ok(
        &main_repo,
        &[
            "remote",
            "add",
            "origin",
            &remote_bare.to_string_lossy().replace('\\', "/"),
        ],
    );
    sandbox.git_ok(
        &main_repo,
        &[
            "config",
            "remote.origin.uploadpack",
            &marker_command(&pack_marker),
        ],
    );
    sandbox.git_ok(
        &main_repo,
        &[
            "config",
            "remote.origin.receivepack",
            &marker_command(&pack_marker),
        ],
    );
    sandbox.git_ok(
        &main_repo,
        &["config", "remote.origin.proxy", &marker_command(&pack_marker)],
    );

    let service =
        WorkspaceService::with_git(sandbox.path("settings.json"), sandbox.git_cli()).unwrap();

    let linked_wt = service.open_folder(&linked_repo).expect("open linked wt");
    let _ = service
        .preview_commit(
            &linked_wt,
            CommitSelection {
                message: "wt config safe".to_owned(),
                paths: vec!["sample.iso".to_owned()],
                amend: false,
            },
        )
        .expect("preview linked wt");
    assert!(
        !wt_marker.exists(),
        "config.worktree filter must not execute"
    );

    let main_wt = service.open_folder(&main_repo).expect("open main wt");
    service
        .fetch(&main_wt)
        .expect("fetch should succeed with safe default upload-pack");
    service
        .push(&main_wt)
        .expect("push should succeed with safe default receive-pack");
    service
        .pull(&main_wt)
        .expect("pull should succeed with safe default upload-pack");
    assert!(
        !pack_marker.exists(),
        "remote.origin.uploadpack/receivepack/proxy must not execute"
    );

    let merge_res = service
        .merge_branch(&main_wt, "side-drv")
        .expect("merge should report conflict cleanly");
    assert!(merge_res.conflicted);
    assert!(
        !merge_marker.exists(),
        "repo-local merge.<name>.driver must not execute"
    );
}
