mod diff;
mod discard;
mod hunk;
mod model;

pub(crate) use diff::{raw_to_content, raw_to_content_with_limit, read_file_diff, read_file_diff_uncached};
pub(crate) use discard::discard_file;
pub(crate) use hunk::discard_hunk;
pub use model::{DiffComparison, DiffContent, FileDiff, DIFF_PREVIEW_LIMIT_BYTES};
pub(crate) use model::DIFF_LARGE_LIMIT_BYTES;
