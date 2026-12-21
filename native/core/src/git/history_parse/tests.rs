use super::*;

fn oid(ch: char) -> String {
    std::iter::repeat_n(ch, 40).collect()
}

fn push_record(output: &mut Vec<u8>, record: &[u8]) {
    output.extend_from_slice(record);
    output.push(0);
}

fn push_log_record(
    output: &mut Vec<u8>,
    id: &str,
    parents: &str,
    name: &str,
    email: &str,
    time: &str,
    message: &str,
) {
    let mut record = Vec::new();
    for field in [id, parents, name, email, time, message] {
        record.extend_from_slice(field.as_bytes());
        record.push(0);
    }
    output.extend_from_slice(&record[..record.len() - 1]);
    output.push(0);
}

#[test]
fn parses_log_records_with_root_merge_and_multiline_message() {
    let mut output = Vec::new();
    push_log_record(
        &mut output,
        &oid('c'),
        &format!("{} {}", oid('a'), oid('b')),
        "测试 作者",
        "author@example.com",
        "1700000000",
        "合并分支\n\n第二段说明\n",
    );
    push_log_record(
        &mut output,
        &oid('a'),
        "",
        "测试 作者",
        "author@example.com",
        "1699999999",
        "首次提交\n",
    );

    let commits = parse_log_output(&output).expect("valid log output");
    assert_eq!(commits.len(), 2);
    assert_eq!(commits[0].id, oid('c'));
    assert_eq!(commits[0].parent_ids, vec![oid('a'), oid('b')]);
    assert_eq!(commits[0].author_name, "测试 作者");
    assert_eq!(commits[0].author_email, "author@example.com");
    assert_eq!(commits[0].author_time, 1700000000);
    assert_eq!(commits[0].message, "合并分支\n\n第二段说明");
    assert_eq!(commits[1].id, oid('a'));
    assert!(commits[1].parent_ids.is_empty());
    assert_eq!(commits[1].message, "首次提交");
}

#[test]
fn empty_log_output_means_no_commits_and_malformed_log_is_rejected() {
    assert_eq!(parse_log_output(b"").unwrap(), Vec::new());

    let mut truncated = Vec::new();
    push_log_record(
        &mut truncated,
        &oid('a'),
        "",
        "作者",
        "a@example.com",
        "1",
        "说明\n",
    );
    truncated.pop();
    assert!(parse_log_output(&truncated).is_err());

    let mut missing_fields = Vec::new();
    missing_fields.extend_from_slice(format!("{}\0\0作者", oid('a')).as_bytes());
    missing_fields.push(0);
    assert!(parse_log_output(&missing_fields).is_err());

    let mut bad_id = Vec::new();
    push_log_record(
        &mut bad_id,
        "HEAD",
        "",
        "作者",
        "a@example.com",
        "1",
        "说明\n",
    );
    assert!(parse_log_output(&bad_id).is_err());

    let mut bad_parent = Vec::new();
    push_log_record(
        &mut bad_parent,
        &oid('a'),
        &oid('b')[..7],
        "作者",
        "a@example.com",
        "1",
        "说明\n",
    );
    assert!(parse_log_output(&bad_parent).is_err());

    let mut bad_time = Vec::new();
    push_log_record(
        &mut bad_time,
        &oid('a'),
        "",
        "作者",
        "a@example.com",
        "not-a-time",
        "说明\n",
    );
    assert!(parse_log_output(&bad_time).is_err());

    let mut invalid_utf8 = Vec::new();
    let mut record = Vec::new();
    for field in [
        oid('a').as_bytes(),
        b"",
        b"\xff",
        b"a@example.com",
        b"1",
        b"message",
    ] {
        record.extend_from_slice(field);
        record.push(0);
    }
    invalid_utf8.extend_from_slice(&record[..record.len() - 1]);
    invalid_utf8.push(0);
    assert!(parse_log_output(&invalid_utf8).is_err());
}

#[test]
fn parses_branches_lightweight_and_annotated_tags_with_sorted_names() {
    let mut output = Vec::new();
    let a = oid('a');
    let b = oid('b');
    let d = oid('d');
    let e = oid('e');
    let f = oid('f');
    let c = oid('c');
    for (full_ref, object_type, object_name, peeled_type, peeled_name) in [
        ("refs/heads/主线", "commit", a.as_str(), "", ""),
        ("refs/heads/feature", "commit", a.as_str(), "", ""),
        ("refs/heads/同名", "commit", c.as_str(), "", ""),
        ("refs/tags/轻量", "commit", b.as_str(), "", ""),
        ("refs/tags/同名", "commit", c.as_str(), "", ""),
        ("refs/tags/附注", "tag", f.as_str(), "commit", a.as_str()),
        ("refs/tags/资源", "tag", e.as_str(), "tree", d.as_str()),
    ] {
        let line =
            format!("{full_ref}\0{object_type}\0{object_name}\0{peeled_type}\0{peeled_name}\n");
        output.extend_from_slice(line.as_bytes());
    }

    let refs = parse_refs_output(&output).expect("valid refs output");
    assert_eq!(
        refs.branches.get(&oid('a')).unwrap(),
        &vec!["feature".to_owned(), "主线".to_owned()]
    );
    assert_eq!(refs.tags.get(&oid('a')).unwrap(), &vec!["附注".to_owned()]);
    assert_eq!(refs.tags.get(&oid('b')).unwrap(), &vec!["轻量".to_owned()]);
    assert_eq!(refs.branches.get(&oid('c')).unwrap(), &vec!["同名".to_owned()]);
    assert_eq!(refs.tags.get(&oid('c')).unwrap(), &vec!["同名".to_owned()]);
    assert!(!refs.tags.contains_key(&oid('d')));

    assert_eq!(parse_refs_output(b"").unwrap(), ParsedRefs::default());
    assert!(parse_refs_output(b"refs/heads/main\0commit\n").is_err());
    assert!(parse_refs_output(
        format!("refs/heads/main\0commit\0{}\0\n", oid('a')).as_bytes()
    )
    .is_err());
    assert!(parse_refs_output(
        format!(
            "refs/remotes/origin/main\0commit\0{}\0\0\n",
            oid('a')
        )
        .as_bytes()
    )
    .is_err());
    assert!(
        parse_refs_output(format!("refs/tags/x\0tag\0{}\0\0\n", oid('a')).as_bytes()).is_err()
    );
    assert!(parse_refs_output(
        format!("refs/heads/main\0blob\0{}\0\0\n", oid('a')).as_bytes()
    )
    .is_err());
    assert!(parse_refs_output(
        format!("refs/heads/\0commit\0{}\0\0\n", oid('a')).as_bytes()
    )
    .is_err());
}

#[test]
fn parses_name_status_records_with_chinese_paths_and_renames() {
    let mut output = Vec::new();
    for token in [
        b"A".as_slice(),
        "中文 目录/文件.txt".as_bytes(),
        b"M".as_slice(),
        "旧 名[1].txt".as_bytes(),
        b"D".as_slice(),
        "删除.txt".as_bytes(),
        b"R100".as_slice(),
        "旧 名[1].txt".as_bytes(),
        "新 名[1].txt".as_bytes(),
        b"C075".as_slice(),
        "源.txt".as_bytes(),
        "副本.txt".as_bytes(),
        b"T".as_slice(),
        "类型.txt".as_bytes(),
    ] {
        output.extend_from_slice(token);
        output.push(0);
    }

    let files = parse_name_status_output(&output).expect("valid name-status output");
    assert_eq!(files.len(), 6);
    assert_eq!(files[0].status, ParsedCommitStatus::Added);
    assert_eq!(files[0].path, "中文 目录/文件.txt");
    assert_eq!(files[0].original_path, None);
    assert_eq!(files[3].status, ParsedCommitStatus::Renamed);
    assert_eq!(files[3].path, "新 名[1].txt");
    assert_eq!(files[3].original_path.as_deref(), Some("旧 名[1].txt"));
    assert_eq!(files[4].status, ParsedCommitStatus::Copied);
    assert_eq!(files[4].path, "副本.txt");
    assert_eq!(files[4].original_path.as_deref(), Some("源.txt"));
    assert_eq!(files[5].status, ParsedCommitStatus::TypeChanged);

    assert_eq!(parse_name_status_output(b"").unwrap(), Vec::new());
    let truncated = &output[..output.len() - 1];
    assert!(parse_name_status_output(truncated).is_err());

    let mut unknown = Vec::new();
    push_record(&mut unknown, b"X");
    push_record(&mut unknown, "文件.txt".as_bytes());
    assert!(parse_name_status_output(&unknown).is_err());

    let mut bad_score = Vec::new();
    push_record(&mut bad_score, b"Rabc");
    push_record(&mut bad_score, "旧.txt".as_bytes());
    push_record(&mut bad_score, "新.txt".as_bytes());
    assert!(parse_name_status_output(&bad_score).is_err());

    let mut missing_path = Vec::new();
    push_record(&mut missing_path, b"R100");
    push_record(&mut missing_path, "旧.txt".as_bytes());
    assert!(parse_name_status_output(&missing_path).is_err());

    let mut duplicate = Vec::new();
    for path in ["同名.txt", "同名.txt"] {
        push_record(&mut duplicate, b"A");
        push_record(&mut duplicate, path.as_bytes());
    }
    assert!(parse_name_status_output(&duplicate).is_err());
}
