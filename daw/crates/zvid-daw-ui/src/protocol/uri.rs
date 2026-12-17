//! Taking `zvid://` URLs apart.

use super::SCHEME;

/// `(host, path)` of a `zvid://host/path` URL, also accepting WebView2's
/// `http(s)://zvid.host/path` form.
pub(super) fn split_uri(uri: &http::Uri) -> Option<(String, String)> {
    let host = uri.host()?;
    let host = match uri.scheme_str()? {
        SCHEME => host,
        "http" | "https" => host.strip_prefix("zvid.")?,
        _ => return None,
    };
    let path = uri.path().trim_matches('/');
    let path = percent_decode(path)?;
    Some((host.to_ascii_lowercase(), path))
}

pub(super) fn percent_decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let hex = std::str::from_utf8(bytes.get(index + 1..index + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(out).ok()
}

pub(super) fn query_param<'a>(query: &'a str, name: &str) -> Option<&'a str> {
    query
        .split('&')
        .filter_map(|pair| pair.split_once('='))
        .find(|(key, _)| *key == name)
        .map(|(_, value)| value)
}
