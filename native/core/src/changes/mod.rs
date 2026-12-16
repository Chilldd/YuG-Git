mod diff;
mod model;

pub(crate) use diff::{raw_to_content, read_file_diff};
pub use model::{DiffComparison, DiffContent, FileDiff, DIFF_PREVIEW_LIMIT_BYTES};
