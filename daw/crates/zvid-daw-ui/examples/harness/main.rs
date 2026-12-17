//! Runs the plugin editor in a plain window against the mock backend, so UI
//! work doesn't need a DAW.
//!
//! ```console
//! cargo run -p zvid-daw-ui --example harness                 # embedded UI (build daw/ui first)
//! cargo run -p zvid-daw-ui --example harness -- --dev        # Vite HMR at http://localhost:5174
//! cargo run -p zvid-daw-ui --example harness -- --instances 2 --reopen-every 5
//! cargo run -p zvid-daw-ui --example harness -- --live           # simulate the Live companion
//! ```
//!
//! - `--dev [URL]` loads the UI from a dev server (`pnpm --dir daw/ui dev`).
//! - `--instances N` opens N editors, each with its own backend, like N
//!   plugin instances.
//! - `--reopen-every SECS` tears every editor down and re-attaches it on a
//!   timer, like a host closing and reopening the plugin window.
//! - `--manual-transport` stops the simulated transport; by default it plays
//!   for 4 s and stops for 2 s while a capture is armed.
//! - `--live` simulates the Live companion script: it cycles every 4 s
//!   through disconnected, connected with Live's record buttons off, and
//!   connected with one on.

mod args;
mod demo;
mod simulation;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use tao::dpi::{LogicalSize, PhysicalSize};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::window::{Window, WindowBuilder, WindowId};
use zvid_daw_ui::mock::MockBackend;
use zvid_daw_ui::{DEFAULT_SIZE, Editor, EditorOptions, MIN_SIZE, ParentWindow};

use args::parse_args;
use demo::{DEMO_CLIP, demo_root};
use simulation::spawn_simulation;

/// Sent by the timer behind `--reopen-every`.
struct Reopen;

struct Instance {
    window: Window,
    backend: Arc<MockBackend>,
    editor: Option<Editor>,
}

impl Instance {
    fn attach(&mut self, dev_url: Option<String>) {
        let parent = match self
            .window
            .window_handle()
            .expect("the window has a handle")
            .as_raw()
        {
            RawWindowHandle::Win32(handle) => ParentWindow::Win32(handle.hwnd),
            RawWindowHandle::AppKit(handle) => ParentWindow::AppKit(handle.ns_view),
            other => panic!("the harness can't host a webview in {other:?}"),
        };
        let scale = self.window.scale_factor();
        let size: LogicalSize<f64> = self.window.inner_size().to_logical(scale);
        let options = EditorOptions {
            dev_url,
            devtools: true,
            ..EditorOptions::default()
        };
        // SAFETY: the window outlives the editor (it is dropped first in
        // `detach` and when the instance goes) and this runs on the UI thread.
        let editor = unsafe {
            Editor::attach(
                parent,
                zvid_daw_ui::dpi::LogicalSize::new(size.width, size.height),
                scale,
                self.backend.clone(),
                options,
            )
        }
        .expect("the editor attaches");
        self.editor = Some(editor);
    }

    fn resize(&self, size: PhysicalSize<u32>) {
        if let Some(editor) = &self.editor {
            let logical: LogicalSize<f64> = size.to_logical(self.window.scale_factor());
            let _ = editor.set_size(zvid_daw_ui::dpi::LogicalSize::new(
                logical.width,
                logical.height,
            ));
        }
    }
}

impl Drop for Instance {
    fn drop(&mut self) {
        self.editor = None;
    }
}

fn main() {
    let options = parse_args();
    let event_loop = EventLoopBuilder::<Reopen>::with_user_event().build();
    let (root, state) = demo_root();
    let running = Arc::new(AtomicBool::new(true));

    let mut instances: Vec<Instance> = (0..options.instances)
        .map(|index| {
            let window = WindowBuilder::new()
                .with_title(format!("ZVID Capture (harness {})", index + 1))
                .with_inner_size(LogicalSize::new(DEFAULT_SIZE.width, DEFAULT_SIZE.height))
                .with_min_inner_size(LogicalSize::new(MIN_SIZE.width, MIN_SIZE.height))
                .build(&event_loop)
                .expect("the window opens");
            let backend = Arc::new(MockBackend::new(
                root.clone(),
                state.clone(),
                Some(DEMO_CLIP.to_string()),
            ));
            spawn_simulation(
                backend.clone(),
                running.clone(),
                options.auto_transport,
                options.live,
            );
            let mut instance = Instance {
                window,
                backend,
                editor: None,
            };
            instance.attach(options.dev_url.clone());
            instance
        })
        .collect();

    if let Some(every) = options.reopen_every {
        let proxy = event_loop.create_proxy();
        std::thread::spawn(move || {
            loop {
                std::thread::sleep(every);
                if proxy.send_event(Reopen).is_err() {
                    return;
                }
            }
        });
    }

    let dev_url = options.dev_url.clone();
    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent {
                window_id, event, ..
            } => {
                let Some(position) = find(&instances, window_id) else {
                    return;
                };
                match event {
                    WindowEvent::Resized(size) => instances[position].resize(size),
                    WindowEvent::ScaleFactorChanged {
                        scale_factor,
                        new_inner_size,
                    } => {
                        if let Some(editor) = &instances[position].editor {
                            let _ = editor.set_scale_factor(scale_factor);
                        }
                        instances[position].resize(*new_inner_size);
                    }
                    WindowEvent::CloseRequested => {
                        instances.remove(position);
                        if instances.is_empty() {
                            running.store(false, Ordering::Release);
                            *control_flow = ControlFlow::Exit;
                        }
                    }
                    _ => {}
                }
            }
            Event::UserEvent(Reopen) => {
                for instance in &mut instances {
                    instance.editor = None;
                    instance.attach(dev_url.clone());
                }
                eprintln!("reopened {} editor(s)", instances.len());
            }
            _ => {}
        }
    });
}

fn find(instances: &[Instance], id: WindowId) -> Option<usize> {
    instances
        .iter()
        .position(|instance| instance.window.id() == id)
}
