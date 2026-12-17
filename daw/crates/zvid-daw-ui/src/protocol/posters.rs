//! The poster JPEG cache shared by every editor in the process.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use super::lock;
use crate::model::{ErrorCode, UiError};
use crate::poster::{POSTER_EDGE, poster_jpeg};

/// Poster JPEGs by file, offset and modification time, shared by every
/// editor in the process.
#[derive(Default)]
pub struct PosterCache {
    entries: Mutex<HashMap<PosterKey, Arc<[u8]>>>,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct PosterKey {
    path: PathBuf,
    offset_bits: u64,
    len: u64,
    modified: Option<SystemTime>,
}

/// Posters kept before the cache starts over.
const POSTER_CACHE_LIMIT: usize = 128;

impl PosterCache {
    pub(super) fn get_or_decode(&self, path: &Path, offset_sec: f64) -> Result<Arc<[u8]>, UiError> {
        let metadata = std::fs::metadata(path)
            .map_err(|_| UiError::new(ErrorCode::NotFound, "the take's file is missing"))?;
        let key = PosterKey {
            path: path.to_path_buf(),
            offset_bits: offset_sec.to_bits(),
            len: metadata.len(),
            modified: metadata.modified().ok(),
        };
        if let Some(jpeg) = lock(&self.entries).get(&key) {
            return Ok(jpeg.clone());
        }
        let jpeg: Arc<[u8]> = poster_jpeg(path, offset_sec, POSTER_EDGE)
            .map_err(|error| UiError::new(ErrorCode::Internal, error.to_string()))?
            .into();
        let mut entries = lock(&self.entries);
        if entries.len() >= POSTER_CACHE_LIMIT {
            entries.clear();
        }
        entries.insert(key, jpeg.clone());
        Ok(jpeg)
    }
}
