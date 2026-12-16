use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use crate::git::entries;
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
    operation: &'static str,
) -> VerificationReport {
    let verification = match verify_details(
        git,
        root,
        preview,
        commit_id,
        &parent_ids,
        actual_branch,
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
    operation: &'static str,
) -> Result<CommitVerification, crate::error::CoreError> {
    let expected_parents: Vec<String> = preview.head.iter().cloned().collect();
    let base_entries = match &preview.head {
        Some(base) => entries::read_full_tree(git, root, base, operation)?,
        None => BTreeMap::new(),
    };
    let mut expected_tree: BTreeMap<String, FileEntrySnapshot> = base_entries
        .iter()
        .map(|(path, entry)| (path.clone(), snapshot_from_git(entry)))
        .collect();
    for endpoint in preview.files.iter().flat_map(|file| file.paths.iter()) {
        match &endpoint.worktree {
            Some(entry) => {
                expected_tree.insert(endpoint.path.clone(), entry.clone());
            }
            None => {
                expected_tree.remove(&endpoint.path);
            }
        }
    }
    let actual_entries = entries::read_full_tree(git, root, commit_id, operation)?;
    let union: BTreeSet<String> = expected_tree
        .keys()
        .chain(actual_entries.keys())
        .cloned()
        .collect();
    let mut differences = Vec::new();
    for path in union {
        let expected = expected_tree.get(&path).cloned();
        let actual = actual_entries.get(&path).map(snapshot_from_git);
        if expected != actual {
            differences.push(CommitTreeDifference {
                path,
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
