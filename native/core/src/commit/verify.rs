use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use crate::git::entries::{self, GitTreeDiffEntry};
use crate::git::GitCli;

use super::model::{
    CommitPreview, CommitTreeDifference, CommitVerification, CommitVerificationMismatch,
    FileEntrySnapshot,
};
use super::snapshot::snapshot_from_git;

pub(crate) struct VerificationReport {
    pub parent_ids: Vec<String>,
    pub verification: CommitVerification,
}

pub(crate) fn verify_commit(
    git: &GitCli,
    root: &Path,
    preview: &CommitPreview,
    commit_id: &str,
    parent_ids: Vec<String>,
    actual_branch: Option<&str>,
    diff_entries: Option<BTreeMap<String, GitTreeDiffEntry>>,
    operation: &'static str,
) -> VerificationReport {
    let verification = match verify_details(
        git,
        root,
        preview,
        commit_id,
        &parent_ids,
        actual_branch,
        diff_entries,
        operation,
    ) {
        Ok(verification) => verification,
        Err(error) => CommitVerification::Unavailable { error },
    };
    VerificationReport {
        parent_ids,
        verification,
    }
}

fn verify_details(
    git: &GitCli,
    root: &Path,
    preview: &CommitPreview,
    commit_id: &str,
    actual_parents: &[String],
    actual_branch: Option<&str>,
    diff_entries: Option<BTreeMap<String, GitTreeDiffEntry>>,
    operation: &'static str,
) -> Result<CommitVerification, crate::error::CoreError> {
    let expected_parents = preview.expected_parents.clone();
    let mut expected_overrides: BTreeMap<String, Option<FileEntrySnapshot>> = BTreeMap::new();
    for endpoint in preview.files.iter().flat_map(|file| file.paths.iter()) {
        expected_overrides.insert(endpoint.path.clone(), endpoint.worktree.clone());
    }
    let diff_entries = match diff_entries {
        Some(entries) => entries,
        None => entries::read_tree_diff(git, root, preview.head.as_deref(), commit_id, operation)?,
    };
    let missing_paths: Vec<String> = expected_overrides
        .keys()
        .filter(|path| !diff_entries.contains_key(path.as_str()))
        .cloned()
        .collect();
    let fallback_actual =
        entries::read_tree_entries(git, root, commit_id, &missing_paths, operation)?;
    let union: BTreeSet<&str> = expected_overrides
        .keys()
        .chain(diff_entries.keys())
        .map(String::as_str)
        .collect();
    let mut differences = Vec::new();
    for path in union {
        let expected = match expected_overrides.get(path) {
            Some(override_entry) => override_entry.clone(),
            None => diff_entries
                .get(path)
                .and_then(|entry| entry.before.as_ref())
                .map(snapshot_from_git),
        };
        let actual = match diff_entries.get(path) {
            Some(entry) => entry.after.as_ref().map(snapshot_from_git),
            None => fallback_actual.get(path).map(snapshot_from_git),
        };
        if expected != actual {
            differences.push(CommitTreeDifference {
                path: path.to_owned(),
                expected,
                actual,
            });
        }
    }
    let branch_matches = actual_branch == Some(preview.branch.as_str());
    if branch_matches && actual_parents == expected_parents && differences.is_empty() {
        return Ok(CommitVerification::Matched);
    }
    Ok(CommitVerification::Mismatched(CommitVerificationMismatch {
        expected_branch: preview.branch.clone(),
        actual_branch: actual_branch.map(str::to_owned),
        expected_parents,
        actual_parents: actual_parents.to_vec(),
        differences,
    }))
}
