//! Building the responses: embedded assets, take files with `Range`
//! support, JSON, JPEG and errors.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use http::{Response, StatusCode, header};
use serde_json::Value;

use crate::assets;
use crate::model::{ErrorCode, UiError};
use crate::range::{self, ByteRange, RangeRequest};

pub(super) fn app(path: &str) -> Response<Vec<u8>> {
    match assets::asset(path) {
        Some(asset) => base(StatusCode::OK)
            .header(header::CONTENT_TYPE, asset.mime)
            .header(
                header::CACHE_CONTROL,
                if asset.mime.starts_with("text/html") {
                    "no-cache"
                } else {
                    "max-age=31536000, immutable"
                },
            )
            .body(asset.bytes.to_vec())
            .expect("valid response"),
        None => plain(StatusCode::NOT_FOUND, "no such asset"),
    }
}

pub(super) fn serve_file(
    path: &Path,
    range_header: Option<&header::HeaderValue>,
) -> Response<Vec<u8>> {
    let Ok(mut file) = File::open(path) else {
        return plain(StatusCode::NOT_FOUND, "the take's file is missing");
    };
    let total = file.metadata().map(|metadata| metadata.len()).unwrap_or(0);
    let request = range::resolve(range_header.and_then(|value| value.to_str().ok()), total);
    // A plain request for a large file is answered with its first chunk as
    // a 206 as well, so memory stays bounded; media elements follow up with
    // ranges.
    let range = match request {
        RangeRequest::Unsatisfiable => {
            return base(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{total}"))
                .body(Vec::new())
                .expect("valid response");
        }
        RangeRequest::Partial(range) => Some(range),
        RangeRequest::Full if total > range::MAX_CHUNK => Some(ByteRange {
            start: 0,
            end: range::MAX_CHUNK - 1,
        }),
        RangeRequest::Full => None,
    };
    let (start, len) = range.map_or((0, total), |range| (range.start, range.len()));
    let mut body = vec![0_u8; len as usize];
    let read = file
        .seek(SeekFrom::Start(start))
        .and_then(|_| file.read_exact(&mut body));
    if read.is_err() {
        return plain(StatusCode::INTERNAL_SERVER_ERROR, "couldn't read the take");
    }
    let mut builder = base(if range.is_some() {
        StatusCode::PARTIAL_CONTENT
    } else {
        StatusCode::OK
    })
    .header(
        header::CONTENT_TYPE,
        assets::mime_for(&path.to_string_lossy()),
    )
    .header(header::ACCEPT_RANGES, "bytes")
    .header(header::CONTENT_LENGTH, len);
    if let Some(range) = range {
        builder = builder.header(header::CONTENT_RANGE, range.content_range(total));
    }
    builder.body(body).expect("valid response")
}

pub(super) fn to_value(value: impl serde::Serialize) -> Result<Value, UiError> {
    serde_json::to_value(value)
        .map_err(|error| UiError::new(ErrorCode::Internal, error.to_string()))
}

pub(super) fn base(status: StatusCode) -> http::response::Builder {
    Response::builder()
        .status(status)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            "X-Frame-Seq, Content-Range",
        )
}

pub(super) fn preflight() -> Response<Vec<u8>> {
    base(StatusCode::NO_CONTENT)
        .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, POST, OPTIONS")
        .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "Content-Type, Range")
        .body(Vec::new())
        .expect("valid response")
}

pub(super) fn empty(status: StatusCode) -> Response<Vec<u8>> {
    base(status)
        .header(header::CACHE_CONTROL, "no-store")
        .body(Vec::new())
        .expect("valid response")
}

pub(super) fn plain(status: StatusCode, message: &str) -> Response<Vec<u8>> {
    base(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .body(message.as_bytes().to_vec())
        .expect("valid response")
}

pub(super) fn json(status: StatusCode, body: String) -> Response<Vec<u8>> {
    base(status)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::CACHE_CONTROL, "no-store")
        .body(body.into_bytes())
        .expect("valid response")
}

pub(super) fn jpeg(bytes: Vec<u8>, seq: Option<u64>) -> Response<Vec<u8>> {
    let mut builder = base(StatusCode::OK)
        .header(header::CONTENT_TYPE, "image/jpeg")
        .header(header::CACHE_CONTROL, "no-store");
    if let Some(seq) = seq {
        builder = builder.header("X-Frame-Seq", seq);
    }
    builder.body(bytes).expect("valid response")
}

pub(super) fn error_response(error: &UiError) -> Response<Vec<u8>> {
    let status = match error.code {
        ErrorCode::InvalidRequest => StatusCode::BAD_REQUEST,
        ErrorCode::NotFound => StatusCode::NOT_FOUND,
        ErrorCode::Internal => StatusCode::INTERNAL_SERVER_ERROR,
        _ => StatusCode::CONFLICT,
    };
    json(
        status,
        serde_json::to_string(error).expect("errors serialize"),
    )
}
