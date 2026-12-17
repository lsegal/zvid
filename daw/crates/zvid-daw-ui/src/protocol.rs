//! The `zvid://` custom protocol.
//!
//! | URL                             | Serves                                         |
//! |---------------------------------|------------------------------------------------|
//! | `zvid://app/*`                  | the embedded frontend                          |
//! | `zvid://ipc/<command>` (POST)   | a command, modeled on Tauri `invoke`          |
//! | `zvid://ipc/events?after=N`     | long-polled events, modeled on Tauri `emit`   |
//! | `zvid://preview`                | the latest preview JPEG                        |
//! | `zvid://preview/frame?after=N`  | the next preview JPEG, long-polled             |
//! | `zvid://take/<id>`              | the take's file, with HTTP `Range` support     |
//! | `zvid://thumb/<id>`             | the take's poster frame as JPEG                |
//!
//! wry buffers each custom-protocol response, so the preview is delivered as
//! one long-polled JPEG per request instead of a multipart MJPEG stream; the
//! frontend asks for the next frame as soon as it has drawn the last one.
//! `zvid://frames` works the same way for previewing a take the webview
//! can't decode itself.
//!
//! On Windows WebView2 reaches `zvid://<host>/` as `https://zvid.<host>/`;
//! [`origin`] gives the right form for the running platform.

mod in_flight;
mod invoke;
mod posters;
mod response;
mod routes;
mod uri;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use http::{Method, Request, Response, StatusCode};

use crate::backend::Backend;
use crate::channels::Cancel;
use crate::desktop::Desktop;
use crate::poster::TakeFrames;

use in_flight::InFlight;
pub use posters::PosterCache;
use response::{app, plain, preflight};
use uri::split_uri;
// Names the tests reach through `use super::*`.
#[cfg(test)]
use {http::header, serde_json::Value, std::path::Path, std::time::Instant, uri::query_param};

/// Scheme registered with the webview.
pub const SCHEME: &str = "zvid";
/// How long a long-poll waits before answering with nothing new.
pub const POLL_TIMEOUT: Duration = Duration::from_secs(20);
/// Longest [`Protocol::shutdown`] waits for in-flight requests.
const SHUTDOWN_GRACE: Duration = Duration::from_secs(2);

/// The origin a route is reachable at from inside the webview.
pub fn origin(host: &str) -> String {
    if cfg!(windows) {
        format!("https://{SCHEME}.{host}")
    } else {
        format!("{SCHEME}://{host}")
    }
}

/// Sends the response for one request; may be called from any thread.
pub type Responder = Box<dyn FnOnce(Response<Vec<u8>>) + Send>;

/// One editor's protocol handler.
pub struct Protocol {
    backend: Arc<dyn Backend>,
    posters: Arc<PosterCache>,
    desktop: Arc<dyn Desktop>,
    /// The take `zvid://frames` last decoded from, kept open so frames
    /// asked for in order continue its decoder.
    frames: Mutex<Option<(PathBuf, TakeFrames)>>,
    cancel: Cancel,
    in_flight: Arc<InFlight>,
}

impl Protocol {
    pub fn new(
        backend: Arc<dyn Backend>,
        posters: Arc<PosterCache>,
        desktop: Arc<dyn Desktop>,
    ) -> Self {
        Self {
            backend,
            posters,
            desktop,
            frames: Mutex::new(None),
            cancel: Arc::new(AtomicBool::new(false)),
            in_flight: Arc::default(),
        }
    }

    /// Answers one request. Anything that may block runs on its own thread.
    pub fn handle(self: &Arc<Self>, request: Request<Vec<u8>>, respond: Responder) {
        if self.cancel.load(Ordering::Acquire) {
            respond(plain(StatusCode::SERVICE_UNAVAILABLE, "editor closed"));
            return;
        }
        let Some((host, path)) = split_uri(request.uri()) else {
            respond(plain(StatusCode::NOT_FOUND, "unknown URL"));
            return;
        };
        if request.method() == Method::OPTIONS {
            respond(preflight());
            return;
        }
        if host == "app" {
            respond(app(&path));
            return;
        }
        let this = self.clone();
        self.in_flight.enter();
        std::thread::Builder::new()
            .name(format!("zvid-ui-{host}"))
            .spawn(move || {
                let response = this.route(&host, &path, &request);
                respond(response);
                this.in_flight.leave();
            })
            .expect("spawning a protocol worker succeeds");
    }

    /// Ends every long-poll this editor has open and waits briefly for
    /// in-flight requests to answer. Later requests get 503.
    pub fn shutdown(&self) {
        self.cancel.store(true, Ordering::Release);
        self.backend.channels().wake_all();
        self.in_flight.wait_idle(SHUTDOWN_GRACE);
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

#[cfg(test)]
mod tests;
