//! The harness's command-line options.

use std::time::Duration;

const DEFAULT_DEV_URL: &str = "http://localhost:5174/";

pub struct Options {
    pub dev_url: Option<String>,
    pub instances: usize,
    pub reopen_every: Option<Duration>,
    pub auto_transport: bool,
    pub live: bool,
}

pub fn parse_args() -> Options {
    let mut options = Options {
        dev_url: None,
        instances: 1,
        reopen_every: None,
        auto_transport: true,
        live: false,
    };
    let mut args = std::env::args().skip(1).peekable();
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--dev" => {
                let url = args
                    .next_if(|next| !next.starts_with("--"))
                    .unwrap_or_else(|| DEFAULT_DEV_URL.to_string());
                options.dev_url = Some(url);
            }
            "--instances" => {
                options.instances = args
                    .next()
                    .and_then(|count| count.parse().ok())
                    .filter(|&count| count > 0)
                    .expect("--instances needs a positive number");
            }
            "--reopen-every" => {
                let secs: f64 = args
                    .next()
                    .and_then(|secs| secs.parse().ok())
                    .expect("--reopen-every needs seconds");
                options.reopen_every = Some(Duration::from_secs_f64(secs));
            }
            "--manual-transport" => options.auto_transport = false,
            "--live" => options.live = true,
            other => panic!("unknown argument {other}; see the example's docs"),
        }
    }
    options
}
