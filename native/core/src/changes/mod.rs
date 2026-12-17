mod diff;
mod discard;
mod model;

pub(crate) use diff::{raw_to_content, read_file_diff};
pub(crate) use discard::discard_file;
pub use model::{DiffComparison, DiffContent, FileDiff, DIFF_PREVIEW_LIMIT_BYTES};
