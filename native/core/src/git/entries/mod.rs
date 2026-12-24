//! Git 索引、树、哈希与 HEAD 元数据读取；按职责拆分为子模块并保持原导出路径。

mod hash;
mod hash_env;
mod head;
mod index;
mod parse;
mod tree;

#[cfg(test)]
mod tests;

pub(crate) use hash::{
    hash_worktree_content, hash_worktree_contents, hash_worktree_contents_with_base,
    hash_worktree_contents_with_base_and_autocrlf,
};
#[allow(unused_imports)]
pub(crate) use head::read_symbolic_branch;
pub(crate) use head::{
    read_commit_parents, read_head_commit_and_parents, read_symbolic_branch_in_git_dir,
};
pub(crate) use index::{
    find_conflicting_index_entry, read_index_entries_and_unmerged, read_index_entries_with_flags,
};
pub(crate) use tree::{read_head_commit_and_tree_diff, read_tree_diff, read_tree_entries};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct GitFileEntry {
    pub mode: String,
    pub object_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct GitIndexEntry {
    pub entry: GitFileEntry,
    pub intent_to_add: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct GitTreeDiffEntry {
    pub before: Option<GitFileEntry>,
    pub after: Option<GitFileEntry>,
}
