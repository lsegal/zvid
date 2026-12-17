//! The demo record root the mock backend serves.

use std::time::{Duration, SystemTime};

use zvid_daw_core::{RecordRoot, State};
use zvid_daw_ui::mock::rfc3339_utc;

pub const DEMO_CLIP: &str = "demo-take-v2.mp4";

/// A record root with a demo clip and two saved takes, as in the wireframe.
pub fn demo_root() -> (RecordRoot, State) {
    let dir = std::env::temp_dir().join("zvid-daw-ui-harness");
    let root = RecordRoot::resolve_with(Some(&dir), None).expect("a record root");
    std::fs::create_dir_all(&root.dir).expect("the record root is writable");
    let clip = root.path_of(DEMO_CLIP);
    if !clip.is_file() {
        eprintln!("writing {} ...", clip.display());
        zvid_daw_ui::poster::write_test_clip(&clip, 320, 180, 200, 10)
            .expect("the demo clip encodes");
    }
    let ago = |minutes: u64| rfc3339_utc(SystemTime::now() - Duration::from_secs(minutes * 60));
    let take = |id: &str, file: &str, created: String, duration: f64, beats: Option<f64>| {
        serde_json::json!({
            "id": id,
            "filename": file,
            "dimensions": [1920, 1080],
            "fps": [30, 1],
            "frameStart": 0,
            "fileOffsetSec": duration / 6.0,
            "transportStartSec": beats.map(|beats| beats / 2.0),
            "transportStartBeats": beats,
            "durationSec": duration,
            "tempo": beats.map(|_| 120.0),
            "timeSignature": beats.map(|_| [4, 4]),
            "camera": "FaceTime HD Camera",
            "createdAt": created,
        })
    };
    let state = serde_json::json!({
        "version": "1",
        "plugin": "zvid-capture",
        "recordRoot": "project",
        "recordings": [
            take("demo-3", "moved-away.mp4", ago(26 * 60), 12.0, None),
            take("demo-2", DEMO_CLIP, ago(10), 72.0, Some(0.0)),
            take("demo-1", DEMO_CLIP, ago(5), 36.0, Some(64.0)),
        ],
    });
    let state = serde_json::from_value(state).expect("the demo state parses");
    (root, state)
}
