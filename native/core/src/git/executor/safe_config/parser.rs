use super::LocalDangerousConfig;
#[derive(Debug, Clone, PartialEq, Eq)]
struct SectionHeader {
    section: String,
    subsection: Option<String>,
}

pub(super) fn parse_config_text(text: &str, found: &mut LocalDangerousConfig) -> Vec<String> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut current_section: Option<SectionHeader> = None;
    let mut includes = Vec::new();
    let lines: Vec<&str> = text.lines().collect();
    let mut index = 0usize;

    while index < lines.len() {
        let mut line = lines[index].trim_start();
        index += 1;

        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }

        let mut invalid_header = false;
        while line.starts_with('[') {
            if let Some((header, remainder)) = parse_section_header(line) {
                record_section(&header, found);
                current_section = Some(header);
                line = remainder.trim_start();
            } else {
                invalid_header = true;
                break;
            }
        }
        if invalid_header || line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }

        let Some(section) = current_section.as_ref() else {
            continue;
        };

        let mut logical_line = line.to_owned();
        while ends_with_unescaped_backslash(&logical_line) && index < lines.len() {
            logical_line.pop();
            logical_line.push_str(lines[index]);
            index += 1;
        }

        if let Some((key, value)) = parse_key_value(&logical_line) {
            record_key_value(section, &key, &value, found, &mut includes);
        }
    }

    includes
}

fn record_section(header: &SectionHeader, found: &mut LocalDangerousConfig) {
    let Some(sub) = header.subsection.as_ref().filter(|s| !s.is_empty()) else {
        return;
    };
    match header.section.as_str() {
        "filter" => {
            found.filter_names.insert(sub.clone());
        }
        "diff" => {
            found.diff_drivers.insert(sub.clone());
        }
        "merge" => {
            found.merge_drivers.insert(sub.clone());
        }
        _ => {}
    }
}

fn record_key_value(
    header: &SectionHeader,
    key: &str,
    value: &str,
    found: &mut LocalDangerousConfig,
    includes: &mut Vec<String>,
) {
    match header.section.as_str() {
        "include" | "includeif" if key == "path" => {
            if !value.is_empty() {
                includes.push(value.to_owned());
            }
        }
        "core" if header.subsection.is_none() && key == "sshcommand" => {
            found.has_ssh_command = true;
        }
        "core" if header.subsection.is_none() && key == "hookspath" => {
            found.last_hooks_path = Some(value.to_owned());
        }
        "gpg" => match (&header.subsection, key) {
            (None, "program") => {
                found.has_gpg_program = true;
            }
            (Some(sub), "program") if !sub.is_empty() => {
                found.gpg_format_programs.insert(sub.clone());
            }
            (Some(sub), "defaultkeycommand") if !sub.is_empty() => {
                found.gpg_default_key_commands.insert(sub.clone());
            }
            _ => {}
        },
        "credential" if key == "helper" => {
            found
                .credential_subsections
                .insert(header.subsection.clone());
        }
        "remote" => {
            if let Some(sub) = header.subsection.as_ref().filter(|s| !s.is_empty()) {
                match key {
                    "uploadpack" => {
                        found.remote_uploadpack.insert(sub.clone());
                    }
                    "receivepack" => {
                        found.remote_receivepack.insert(sub.clone());
                    }
                    "proxy" => {
                        found.remote_proxy.insert(sub.clone());
                    }
                    "vcs" => {
                        found.remote_vcs.insert(sub.clone());
                    }
                    _ => {}
                }
            }
        }
        _ => {}
    }
}

fn parse_section_header(line: &str) -> Option<(SectionHeader, &str)> {
    let bytes = line.as_bytes();
    if bytes.first() != Some(&b'[') {
        return None;
    }
    let mut i = 1usize;
    let sec_start = i;
    while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'-') {
        i += 1;
    }
    if i == sec_start || i >= bytes.len() {
        return None;
    }
    let section = line[sec_start..i].to_ascii_lowercase();

    match bytes[i] {
        b']' => Some((
            SectionHeader {
                section,
                subsection: None,
            },
            &line[i + 1..],
        )),
        b'.' => {
            // 兼容旧式 `[section.subsection]` 语法（Git 会将子节名转为小写）。
            i += 1;
            let sub_start = i;
            while i < bytes.len() && bytes[i] != b']' {
                i += 1;
            }
            if i >= bytes.len() {
                return None;
            }
            let subsection = line[sub_start..i].to_ascii_lowercase();
            Some((
                SectionHeader {
                    section,
                    subsection: Some(subsection),
                },
                &line[i + 1..],
            ))
        }
        b' ' | b'\t' => {
            while i < bytes.len() && (bytes[i] == b' ' || bytes[i] == b'\t') {
                i += 1;
            }
            if i >= bytes.len() || bytes[i] != b'"' {
                return None;
            }
            i += 1;
            let mut subsection = String::new();
            let mut closed = false;
            while i < bytes.len() {
                let ch = line[i..].chars().next()?;
                i += ch.len_utf8();
                match ch {
                    '"' => {
                        closed = true;
                        break;
                    }
                    '\\' => {
                        let escaped = line[i..].chars().next()?;
                        i += escaped.len_utf8();
                        subsection.push(escaped);
                    }
                    other => subsection.push(other),
                }
            }
            if !closed {
                return None;
            }
            while i < bytes.len() && (bytes[i] == b' ' || bytes[i] == b'\t') {
                i += 1;
            }
            if i >= bytes.len() || bytes[i] != b']' {
                return None;
            }
            Some((
                SectionHeader {
                    section,
                    subsection: Some(subsection),
                },
                &line[i + 1..],
            ))
        }
        _ => None,
    }
}

fn ends_with_unescaped_backslash(line: &str) -> bool {
    let trimmed = line.strip_suffix('\r').unwrap_or(line);
    let backslashes = trimmed.bytes().rev().take_while(|&b| b == b'\\').count();
    backslashes % 2 == 1
}

fn parse_key_value(line: &str) -> Option<(String, String)> {
    let trimmed = line.trim_start();
    if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with(';') {
        return None;
    }
    let key_end = trimmed
        .find(|ch: char| !(ch.is_ascii_alphanumeric() || ch == '-'))
        .unwrap_or(trimmed.len());
    if key_end == 0 {
        return None;
    }
    let key = trimmed[..key_end].to_ascii_lowercase();
    let rest = trimmed[key_end..].trim_start();
    if rest.is_empty() || rest.starts_with('#') || rest.starts_with(';') {
        return Some((key, "true".to_owned()));
    }
    let Some(after_eq) = rest.strip_prefix('=') else {
        return None;
    };
    let value = parse_config_value(after_eq);
    Some((key, value))
}

fn parse_config_value(raw: &str) -> String {
    let mut out = String::new();
    let mut in_quotes = false;
    let mut chars = raw.trim_start().chars();
    let mut pending_spaces = String::new();

    while let Some(ch) = chars.next() {
        if in_quotes {
            match ch {
                '"' => in_quotes = false,
                '\\' => {
                    if let Some(esc) = chars.next() {
                        match esc {
                            'n' => out.push('\n'),
                            't' => out.push('\t'),
                            'b' => out.push('\u{0008}'),
                            other => out.push(other),
                        }
                    }
                }
                other => out.push(other),
            }
        } else {
            match ch {
                '#' | ';' => break,
                '"' => {
                    out.push_str(&pending_spaces);
                    pending_spaces.clear();
                    in_quotes = true;
                }
                '\\' => {
                    out.push_str(&pending_spaces);
                    pending_spaces.clear();
                    if let Some(esc) = chars.next() {
                        match esc {
                            'n' => out.push('\n'),
                            't' => out.push('\t'),
                            'b' => out.push('\u{0008}'),
                            other => out.push(other),
                        }
                    }
                }
                ' ' | '\t' | '\r' => pending_spaces.push(ch),
                other => {
                    out.push_str(&pending_spaces);
                    pending_spaces.clear();
                    out.push(other);
                }
            }
        }
    }
    out
}
