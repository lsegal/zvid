//! The ZVID state in the ClassInfo property lists AU hosts save.

use std::path::Path;
use std::process::Command;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use zvid_au::component::STATE_KEY;

use super::juce::element_text;

/// The property list at `path` as XML.
pub(super) fn plist_to_xml(path: &Path) -> Result<String, String> {
    let output = Command::new("plutil")
        .args(["-convert", "xml1", "-o", "-"])
        .arg(path)
        .output()
        .map_err(|error| format!("could not run plutil: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "{} is not a property list: {}",
            path.display(),
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    String::from_utf8(output.stdout).map_err(|error| error.to_string())
}

/// Where the base64 of the ZVID state sits in an XML ClassInfo plist.
fn plist_state_range(xml: &str) -> Result<std::ops::Range<usize>, String> {
    let key = format!("<key>{STATE_KEY}</key>");
    let after_key = xml
        .find(&key)
        .map(|at| at + key.len())
        .ok_or_else(|| format!("the host's ClassInfo has no {STATE_KEY} key"))?;
    let data = element_text(&xml[after_key..], "data")?;
    if !xml[after_key..after_key + data.start - "<data>".len()]
        .trim()
        .is_empty()
    {
        return Err(format!("{STATE_KEY} in the host's ClassInfo is not data"));
    }
    Ok(after_key + data.start..after_key + data.end)
}

/// Where the base64 of the ZVID state sits in an XML ClassInfo plist.
pub(super) fn plist_state_range(xml: &str) -> Result<std::ops::Range<usize>, String> {
    let key = format!("<key>{STATE_KEY}</key>");
    let after_key = xml
        .find(&key)
        .map(|at| at + key.len())
        .ok_or_else(|| format!("the host's ClassInfo has no {STATE_KEY} key"))?;
    let data = element_text(&xml[after_key..], "data")?;
    if !xml[after_key..after_key + data.start - "<data>".len()]
        .trim()
        .is_empty()
    {
        return Err(format!("{STATE_KEY} in the host's ClassInfo is not data"));
    }
    Ok(after_key + data.start..after_key + data.end)
}

/// The XML ClassInfo plist `xml` with its ZVID state replaced by `state`.
pub(super) fn with_plist_state(xml: &str, state: &[u8]) -> Result<String, String> {
    let range = plist_state_range(xml)?;
    let mut replaced = xml.to_string();
    replaced.replace_range(range, &BASE64.encode(state));
    Ok(replaced)
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn swaps_the_zvid_state_in_a_class_info_plist() {
        let xml = format!(
            "<plist version=\"1.0\">\n<dict>\n\t<key>name</key>\n\t<string>Untitled</string>\n\t<key>{STATE_KEY}</key>\n\t<data>\n\te30=\n\t</data>\n</dict>\n</plist>\n"
        );
        assert_eq!(plist_state(&xml).unwrap(), b"{}");
        let swapped = with_plist_state(&xml, b"{\"version\":\"1\"}").unwrap();
        assert_eq!(plist_state(&swapped).unwrap(), b"{\"version\":\"1\"}");
        assert!(swapped.contains("<string>Untitled</string>"));
        assert!(plist_state("<dict/>").is_err());
        let not_data = format!("<key>{STATE_KEY}</key><string>x</string><data>e30=</data>");
        assert!(plist_state(&not_data).is_err());
    }
}
