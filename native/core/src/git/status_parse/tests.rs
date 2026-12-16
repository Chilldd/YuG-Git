use super::*;

fn oid(ch: char) -> String {
    std::iter::repeat_n(ch, 40).collect()
}

fn push_record(output: &mut Vec<u8>, record: &str) {
    output.extend_from_slice(record.as_bytes());
    output.push(0);
}

#[test]
fn parses_branch_headers_and_all_file_records() {
    let mut output = Vec::new();
    push_record(&mut output, &format!("# branch.oid {}", oid('a')));
    push_record(&mut output, "# branch.head main");
    push_record(&mut output, "# branch.upstream origin/main");
    push_record(&mut output, "# branch.ab +1 -2");
    push_record(
        &mut output,
        &format!(
            "1 M. N... 100644 100644 100644 {} {} 中文 路径.txt",
            oid('1'),
            oid('2')
        ),
    );
    push_record(&mut output, "? 未跟踪 文件.txt");
    push_record(
        &mut output,
        &format!(
            "2 R. N... 100644 100644 100644 {} {} R100 新 名.txt",
            oid('3'),
            oid('4')
        ),
    );
    push_record(&mut output, "改 名.txt");
    push_record(
        &mut output,
        &format!(
            "u UU N... 100644 100644 100644 100644 {} {} {} 冲突.txt",
            oid('5'),
            oid('6'),
            oid('7')
        ),
    );
    push_record(&mut output, "! ignored.log");

    let status = parse_status_output(&output).expect("valid status output");
    assert_eq!(
        status.head,
        ParsedHead::Branch {
            name: "main".to_owned(),
            commit: oid('a'),
            upstream: Some(ParsedUpstream {
                name: "origin/main".to_owned(),
                ahead_behind: Some((1, 2)),
            }),
        }
    );
    assert_eq!(status.current_branch_name(), Some("main"));
    assert_eq!(status.files.len(), 4);
    assert_eq!(status.files[0].path, "中文 路径.txt");
    assert_eq!(
        status.files[0].state,
        ParsedFileState::Changed {
            index: ParsedCode::Modified,
            worktree: ParsedCode::Unchanged,
        }
    );
    assert_eq!(status.files[1].state, ParsedFileState::Untracked);
    assert_eq!(status.files[2].path, "新 名.txt");
    assert_eq!(status.files[2].original_path.as_deref(), Some("改 名.txt"));
    assert_eq!(
        status.files[2].state,
        ParsedFileState::Changed {
            index: ParsedCode::Renamed,
            worktree: ParsedCode::Unchanged,
        }
    );
    assert_eq!(status.files[3].path, "冲突.txt");
    assert_eq!(
        status.files[3].state,
        ParsedFileState::Unmerged {
            index: ParsedCode::Unmerged,
            worktree: ParsedCode::Unmerged,
        }
    );
}

#[test]
fn parses_unborn_and_detached_heads() {
    let mut unborn = Vec::new();
    push_record(&mut unborn, "# branch.oid (initial)");
    push_record(&mut unborn, "# branch.head main");
    let parsed = parse_status_output(&unborn).expect("unborn status");
    assert_eq!(
        parsed.head,
        ParsedHead::Unborn {
            branch: "main".to_owned()
        }
    );
    assert!(parsed.files.is_empty());

    let mut detached = Vec::new();
    push_record(&mut detached, &format!("# branch.oid {}", oid('b')));
    push_record(&mut detached, "# branch.head (detached)");
    let parsed = parse_status_output(&detached).expect("detached status");
    assert_eq!(parsed.head, ParsedHead::Detached { commit: oid('b') });
}

#[test]
fn missing_upstream_keeps_ahead_behind_unknown() {
    let mut output = Vec::new();
    push_record(&mut output, &format!("# branch.oid {}", oid('a')));
    push_record(&mut output, "# branch.head main");
    let parsed = parse_status_output(&output).expect("status without upstream");
    assert_eq!(
        parsed.head,
        ParsedHead::Branch {
            name: "main".to_owned(),
            commit: oid('a'),
            upstream: None,
        }
    );
}

#[test]
fn rejects_empty_or_malformed_output() {
    assert!(parse_status_output(b"").is_err());
    assert!(parse_status_output(b"\0").is_err());

    let mut missing_head = Vec::new();
    push_record(&mut missing_head, &format!("# branch.oid {}", oid('a')));
    assert!(parse_status_output(&missing_head).is_err());

    let mut ab_without_upstream = Vec::new();
    push_record(
        &mut ab_without_upstream,
        &format!("# branch.oid {}", oid('a')),
    );
    push_record(&mut ab_without_upstream, "# branch.head main");
    push_record(&mut ab_without_upstream, "# branch.ab +1 -0");
    assert!(parse_status_output(&ab_without_upstream).is_err());

    let mut bad_oid = Vec::new();
    push_record(&mut bad_oid, "# branch.oid not-a-commit");
    push_record(&mut bad_oid, "# branch.head main");
    assert!(parse_status_output(&bad_oid).is_err());

    let mut truncated_rename = Vec::new();
    push_record(&mut truncated_rename, &format!("# branch.oid {}", oid('a')));
    push_record(&mut truncated_rename, "# branch.head main");
    push_record(
        &mut truncated_rename,
        &format!(
            "2 R. N... 100644 100644 100644 {} {} R100 新.txt",
            oid('1'),
            oid('2')
        ),
    );
    assert!(parse_status_output(&truncated_rename).is_err());

    let mut bad_code = Vec::new();
    push_record(&mut bad_code, &format!("# branch.oid {}", oid('a')));
    push_record(&mut bad_code, "# branch.head main");
    push_record(
        &mut bad_code,
        &format!(
            "1 ZZ N... 100644 100644 100644 {} {} file.txt",
            oid('1'),
            oid('2')
        ),
    );
    assert!(parse_status_output(&bad_code).is_err());

    let mut invalid_path = Vec::new();
    push_record(&mut invalid_path, &format!("# branch.oid {}", oid('a')));
    push_record(&mut invalid_path, "# branch.head main");
    invalid_path.extend_from_slice(
        format!("1 M. N... 100644 100644 100644 {} {} ", oid('1'), oid('2')).as_bytes(),
    );
    invalid_path.push(0xff);
    invalid_path.push(0);
    assert!(parse_status_output(&invalid_path).is_err());

    let mut unknown_record = Vec::new();
    push_record(&mut unknown_record, &format!("# branch.oid {}", oid('a')));
    push_record(&mut unknown_record, "# branch.head main");
    push_record(&mut unknown_record, "x something");
    assert!(parse_status_output(&unknown_record).is_err());
}

#[test]
fn rejects_truncated_output_without_trailing_nul() {
    let mut valid = Vec::new();
    push_record(&mut valid, &format!("# branch.oid {}", oid('a')));
    push_record(&mut valid, "# branch.head main");
    push_record(
        &mut valid,
        &format!(
            "1 M. N... 100644 100644 100644 {} {} 文件.txt",
            oid('1'),
            oid('2')
        ),
    );
    assert!(parse_status_output(&valid).is_ok());

    let truncated = &valid[..valid.len() - 1];
    let error = parse_status_output(truncated).expect_err("missing trailing NUL must fail");
    assert!(error.message.contains("NUL"));

    let mut header_only = Vec::new();
    header_only.extend_from_slice(format!("# branch.oid {}", oid('a')).as_bytes());
    push_record(&mut header_only, "# branch.head main");
    assert!(parse_status_output(&header_only[..header_only.len() - 1]).is_err());
}

#[test]
fn merges_staged_delete_with_same_name_untracked_file() {
    let mut output = Vec::new();
    push_record(&mut output, &format!("# branch.oid {}", oid('a')));
    push_record(&mut output, "# branch.head main");
    push_record(
        &mut output,
        &format!(
            "1 D. N... 100644 000000 000000 {} {} 同名.txt",
            oid('1'),
            oid('0')
        ),
    );
    push_record(&mut output, "? 同名.txt");
    let status = parse_status_output(&output).expect("merged status");
    assert_eq!(status.files.len(), 1);
    assert_eq!(status.files[0].path, "同名.txt");
    assert_eq!(
        status.files[0].state,
        ParsedFileState::Changed {
            index: ParsedCode::Deleted,
            worktree: ParsedCode::Untracked,
        }
    );

    let mut reversed = Vec::new();
    push_record(&mut reversed, &format!("# branch.oid {}", oid('a')));
    push_record(&mut reversed, "# branch.head main");
    push_record(&mut reversed, "? 同名.txt");
    push_record(
        &mut reversed,
        &format!(
            "1 D. N... 100644 000000 000000 {} {} 同名.txt",
            oid('1'),
            oid('0')
        ),
    );
    let status = parse_status_output(&reversed).expect("merged reversed status");
    assert_eq!(status.files.len(), 1);
    assert_eq!(
        status.files[0].state,
        ParsedFileState::Changed {
            index: ParsedCode::Deleted,
            worktree: ParsedCode::Untracked,
        }
    );
}

#[test]
fn parses_submodule_field() {
    let mut output = Vec::new();
    push_record(&mut output, &format!("# branch.oid {}", oid('a')));
    push_record(&mut output, "# branch.head main");
    push_record(
        &mut output,
        &format!(
            "1 .M S.MU 160000 160000 160000 {} {} 子模块",
            oid('1'),
            oid('2')
        ),
    );
    let status = parse_status_output(&output).expect("submodule status");
    assert_eq!(status.files.len(), 1);
    assert!(status.files[0].submodule);
    assert_eq!(
        status.files[0].state,
        ParsedFileState::Changed {
            index: ParsedCode::Unchanged,
            worktree: ParsedCode::Modified,
        }
    );
}
