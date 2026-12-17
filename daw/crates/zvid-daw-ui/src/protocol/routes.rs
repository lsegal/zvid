//! Routing a request off the main thread to the response it gets.

use std::path::Path;

use http::{Method, Request, Response, StatusCode, header};

use super::response::{empty, error_response, jpeg, json, plain, serve_file};
use super::uri::query_param;
use super::{POLL_TIMEOUT, Protocol, lock};
use crate::model::{ErrorCode, UiError};
use crate::poster::{FRAME_EDGE, TakeFrames};

impl Protocol {
    pub(super) fn route(
        &self,
        host: &str,
        path: &str,
        request: &Request<Vec<u8>>,
    ) -> Response<Vec<u8>> {
        let query = request.uri().query().unwrap_or("");
        match (host, request.method(), path) {
            ("ipc", &Method::GET, "events") => {
                let after = query_param(query, "after").and_then(|after| after.parse().ok());
                let batch = self
                    .backend
                    .channels()
                    .events
                    .poll(after, POLL_TIMEOUT, &self.cancel);
                json(StatusCode::OK, batch.to_json())
            }
            ("ipc", &Method::POST, command) => match self.invoke(command, request.body()) {
                Ok(value) => json(StatusCode::OK, value.to_string()),
                Err(error) => error_response(&error),
            },
            ("preview", &Method::GET, "") => match self.backend.channels().preview.latest() {
                Some(frame) => jpeg(frame.jpeg.to_vec(), Some(frame.seq)),
                None => empty(StatusCode::NO_CONTENT),
            },
            ("preview", &Method::GET, "frame") => {
                let after = query_param(query, "after")
                    .and_then(|after| after.parse().ok())
                    .unwrap_or(0);
                match self
                    .backend
                    .channels()
                    .preview
                    .poll(after, POLL_TIMEOUT, &self.cancel)
                {
                    Some(frame) => jpeg(frame.jpeg.to_vec(), Some(frame.seq)),
                    None => empty(StatusCode::NO_CONTENT),
                }
            }
            ("take", &Method::GET, id) => match self.backend.take_file(id) {
                Some(file) => serve_file(&file.path, request.headers().get(header::RANGE)),
                None => plain(StatusCode::NOT_FOUND, "unknown take"),
            },
            ("thumb", &Method::GET, id) => match self.backend.take_file(id) {
                Some(file) => match self.posters.get_or_decode(&file.path, file.file_offset_sec) {
                    Ok(bytes) => jpeg(bytes.to_vec(), None),
                    Err(error) => error_response(&error),
                },
                None => plain(StatusCode::NOT_FOUND, "unknown take"),
            },
            ("frames", &Method::GET, id) => {
                let offset_sec = query_param(query, "t")
                    .and_then(|t| t.parse::<f64>().ok())
                    .filter(|t| t.is_finite());
                match (self.backend.take_file(id), offset_sec) {
                    (Some(file), Some(offset_sec)) => match self.frame(&file.path, offset_sec) {
                        Ok(bytes) => jpeg(bytes, None),
                        Err(error) => error_response(&error),
                    },
                    (Some(_), None) => plain(StatusCode::BAD_REQUEST, "frames need ?t=seconds"),
                    (None, _) => plain(StatusCode::NOT_FOUND, "unknown take"),
                }
            }
            _ => plain(StatusCode::NOT_FOUND, "unknown URL"),
        }
    }

    /// The frame at `offset_sec` into the take file at `path`, continuing
    /// the open decoder when it is the same file.
    fn frame(&self, path: &Path, offset_sec: f64) -> Result<Vec<u8>, UiError> {
        let mut frames = lock(&self.frames);
        if !path.is_file() {
            *frames = None;
            return Err(UiError::new(
                ErrorCode::NotFound,
                "the take's file is missing",
            ));
        }
        if frames.as_ref().is_none_or(|(open, _)| open != path) {
            let opened = TakeFrames::open(path)
                .map_err(|error| UiError::new(ErrorCode::Internal, error.to_string()))?;
            *frames = Some((path.to_path_buf(), opened));
        }
        let (_, take) = frames.as_mut().expect("opened above");
        take.jpeg_at(offset_sec, FRAME_EDGE).map_err(|error| {
            // Start over next time rather than reuse a decoder that failed.
            *frames = None;
            UiError::new(ErrorCode::Internal, error.to_string())
        })
    }
}
