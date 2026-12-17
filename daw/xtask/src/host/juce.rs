//! JUCE's VST3 host state: `copyXmlToBinary` blobs and JUCE base64.

const JUCE_XML_MAGIC: u32 = 0x2132_4356;
/// Alphabet of JUCE's `MemoryBlock::toBase64Encoding`, which is not RFC 4648.
const JUCE_BASE64: &[u8; 64] = b".ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+";

/// The XML inside a JUCE `copyXmlToBinary` blob.
fn juce_xml(blob: &[u8]) -> Result<&str, String> {
    let header = |at: usize| {
        blob.get(at..at + 4)
            .map(|bytes| u32::from_le_bytes(bytes.try_into().unwrap()))
    };
    if header(0) != Some(JUCE_XML_MAGIC) {
        return Err("the host's VST3 state is not a JUCE XML blob".into());
    }
    let len = header(4).unwrap_or(0) as usize;
    let xml = blob
        .get(8..8 + len)
        .ok_or("the host's VST3 state is truncated")?;
    std::str::from_utf8(xml)
        .map(|xml| xml.trim_end_matches('\0'))
        .map_err(|error| format!("the host's VST3 state is not UTF-8: {error}"))
}

/// A JUCE `copyXmlToBinary` blob of `xml`.
fn juce_blob(xml: &str) -> Vec<u8> {
    let mut blob = Vec::with_capacity(xml.len() + 9);
    blob.extend_from_slice(&JUCE_XML_MAGIC.to_le_bytes());
    blob.extend_from_slice(&(xml.len() as u32 + 1).to_le_bytes());
    blob.extend_from_slice(xml.as_bytes());
    blob.push(0);
    blob
}

/// Where the text of `<tag>` sits in `xml`.
pub(super) fn element_text(xml: &str, tag: &str) -> Result<std::ops::Range<usize>, String> {
    let open = format!("<{tag}>");
    let start = xml
        .find(&open)
        .map(|at| at + open.len())
        .ok_or_else(|| format!("the host's state has no <{tag}>"))?;
    let end = xml[start..]
        .find(&format!("</{tag}>"))
        .map(|at| start + at)
        .ok_or_else(|| format!("the host's state has an unclosed <{tag}>"))?;
    Ok(start..end)
}

/// The component state inside the state blob JUCE's VST3 host saves, a
/// `VST3PluginState` element with the `IComponent` stream in JUCE base64.
pub(super) fn vst3_state(blob: &[u8]) -> Result<Vec<u8>, String> {
    let xml = juce_xml(blob)?;
    juce_base64_decode(&xml[element_text(xml, "IComponent")?])
}

/// `blob` with its component state replaced by `state`.
pub(super) fn with_vst3_state(blob: &[u8], state: &[u8]) -> Result<Vec<u8>, String> {
    let xml = juce_xml(blob)?;
    let range = element_text(xml, "IComponent")?;
    let mut replaced = xml.to_string();
    replaced.replace_range(range, &juce_base64_encode(state));
    Ok(juce_blob(&replaced))
}

/// `MemoryBlock::toBase64Encoding`: the byte count, a dot, then six bits a
/// character, least significant bits first.
fn juce_base64_encode(bytes: &[u8]) -> String {
    let bits = bytes.len() * 8;
    let mut text = format!("{}.", bytes.len());
    for start in (0..bits).step_by(6) {
        let mut value = 0usize;
        for bit in 0..6.min(bits - start) {
            let at = start + bit;
            value |= usize::from(bytes[at / 8] >> (at % 8) & 1) << bit;
        }
        text.push(JUCE_BASE64[value] as char);
    }
    text
}

/// `MemoryBlock::fromBase64Encoding`, the inverse of [`juce_base64_encode`].
fn juce_base64_decode(text: &str) -> Result<Vec<u8>, String> {
    let text = text.trim();
    let (len, digits) = text
        .split_once('.')
        .ok_or("JUCE base64 lacks its length prefix")?;
    let len: usize = len
        .parse()
        .map_err(|_| format!("JUCE base64 has a bad length: {len}"))?;
    let mut bytes = vec![0u8; len];
    let mut at = 0;
    for digit in digits.bytes() {
        let value = JUCE_BASE64
            .iter()
            .position(|&c| c == digit)
            .ok_or_else(|| format!("JUCE base64 has a bad character: {}", digit as char))?;
        for bit in 0..6 {
            if at / 8 < len && value >> bit & 1 == 1 {
                bytes[at / 8] |= 1 << (at % 8);
            }
            at += 1;
        }
    }
    if at < len * 8 {
        return Err(format!("JUCE base64 holds {at} bits, expected {}", len * 8));
    }
    Ok(bytes)
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn juce_base64_round_trips() {
        for len in 0..40 {
            let bytes: Vec<u8> = (0..len).map(|i| (i * 37 + 11) as u8).collect();
            let text = juce_base64_encode(&bytes);
            assert!(text.starts_with(&format!("{len}.")));
            assert_eq!(juce_base64_decode(&text).unwrap(), bytes);
        }
        // Six bits a character, least significant first, from an alphabet
        // that starts at `.`: 0x01 is 1 then 0.
        assert_eq!(juce_base64_encode(&[1]), "1.A.");
        assert_eq!(juce_base64_encode(&[0x40]), "1..A");
        assert_eq!(juce_base64_encode(&[0xFF, 0xFF, 0xFF]), "3.++++");
        assert!(juce_base64_decode("no length").is_err());
        assert!(juce_base64_decode("4.AB").is_err());
    }

    #[test]
    fn swaps_the_component_state_in_a_vst3_blob() {
        let xml = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?> <VST3PluginState><IComponent>{}</IComponent><IEditController>0.</IEditController></VST3PluginState>",
            juce_base64_encode(b"{}")
        );
        let blob = juce_blob(&xml);
        assert_eq!(&blob[..4], b"VC2!");
        assert_eq!(vst3_state(&blob).unwrap(), b"{}");

        let swapped = with_vst3_state(&blob, b"{\"version\":\"1\"}").unwrap();
        assert_eq!(vst3_state(&swapped).unwrap(), b"{\"version\":\"1\"}");
        let swapped_xml = juce_xml(&swapped).unwrap();
        assert!(swapped_xml.ends_with("<IEditController>0.</IEditController></VST3PluginState>"));

        assert!(vst3_state(b"VC2!").is_err());
        assert!(vst3_state(&juce_blob("<VST3PluginState/>")).is_err());
    }
}
