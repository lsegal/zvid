//! Notarizing the macOS installer with Apple's notary service.

use std::path::Path;
use std::process::Command;

use crate::run;

/// `notarytool` credential arguments from the environment, looked up
/// through `var`: a keychain profile in `ZVID_NOTARY_PROFILE`, an App Store
/// Connect API key's `.p8` path, key ID and issuer ID in
/// `ZVID_NOTARY_KEY_PATH`, `ZVID_NOTARY_KEY_ID` and `ZVID_NOTARY_ISSUER`, or
/// an Apple ID, team ID and app-specific password in `ZVID_NOTARY_APPLE_ID`,
/// `ZVID_NOTARY_TEAM_ID` and `ZVID_NOTARY_PASSWORD`, in that order of
/// preference. `None` when none are set; an error when only some of the API
/// key or Apple ID ones are.
pub(crate) fn notary_args(
    var: impl Fn(&str) -> Option<String>,
) -> Result<Option<Vec<String>>, String> {
    let var = |name: &str| var(name).filter(|value| !value.trim().is_empty());
    if let Some(profile) = var("ZVID_NOTARY_PROFILE") {
        return Ok(Some(vec!["--keychain-profile".into(), profile]));
    }
    let credentials = [
        (
            "an API key",
            [
                ("--key", "ZVID_NOTARY_KEY_PATH"),
                ("--key-id", "ZVID_NOTARY_KEY_ID"),
                ("--issuer", "ZVID_NOTARY_ISSUER"),
            ],
        ),
        (
            "an Apple ID",
            [
                ("--apple-id", "ZVID_NOTARY_APPLE_ID"),
                ("--team-id", "ZVID_NOTARY_TEAM_ID"),
                ("--password", "ZVID_NOTARY_PASSWORD"),
            ],
        ),
    ];
    for (kind, names) in credentials {
        let values: Vec<Option<String>> = names.iter().map(|(_, name)| var(name)).collect();
        if values.iter().all(Option::is_none) {
            continue;
        }
        let mut args = Vec::new();
        for ((flag, name), value) in names.iter().zip(values) {
            let value = value.ok_or_else(|| {
                let [first, second, third] = names.map(|(_, name)| name);
                format!(
                    "{name} is not set; notarizing with {kind} needs {first}, {second} and {third}"
                )
            })?;
            args.push(flag.to_string());
            args.push(value);
        }
        return Ok(Some(args));
    }
    Ok(None)
}

/// Submits `package` to Apple's notary service, waits for the verdict and
/// staples the ticket to it.
pub(crate) fn notarize(package: &Path, credentials: &[String]) -> Result<(), String> {
    let output = Command::new("xcrun")
        .args(["notarytool", "submit"])
        .arg(package)
        .args(["--wait", "--output-format", "json"])
        .args(credentials)
        .output()
        .map_err(|error| format!("could not run notarytool: {error}"))?;
    let report = String::from_utf8_lossy(&output.stdout);
    if !output.status.success() || !notarization_accepted(&report) {
        return Err(format!(
            "notarizing {} failed ({}): {} {}\nrun `xcrun notarytool log <id>` for details",
            package.display(),
            output.status,
            report.trim(),
            String::from_utf8_lossy(&output.stderr).trim(),
        ));
    }
    run(
        Command::new("xcrun")
            .args(["stapler", "staple"])
            .arg(package),
        "stapling the notarization ticket",
    )?;
    run(
        Command::new("xcrun")
            .args(["stapler", "validate"])
            .arg(package),
        "validating the stapled ticket",
    )
}

/// Whether `notarytool submit --wait --output-format json` reported the
/// submission as accepted.
fn notarization_accepted(report: &str) -> bool {
    let compact: String = report.chars().filter(|c| !c.is_whitespace()).collect();
    compact.contains(r#""status":"Accepted""#)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_notary_credentials() {
        let env = |pairs: &'static [(&'static str, &'static str)]| {
            move |name: &str| {
                pairs
                    .iter()
                    .find(|(key, _)| *key == name)
                    .map(|(_, value)| value.to_string())
            }
        };
        assert_eq!(notary_args(env(&[])), Ok(None));
        assert_eq!(
            notary_args(env(&[("ZVID_NOTARY_PROFILE", "zvid")])),
            Ok(Some(vec!["--keychain-profile".into(), "zvid".into()]))
        );
        assert_eq!(
            notary_args(env(&[
                ("ZVID_NOTARY_APPLE_ID", "me@example.com"),
                ("ZVID_NOTARY_TEAM_ID", "TEAM123456"),
                ("ZVID_NOTARY_PASSWORD", "abcd-efgh"),
            ])),
            Ok(Some(
                [
                    "--apple-id",
                    "me@example.com",
                    "--team-id",
                    "TEAM123456",
                    "--password",
                    "abcd-efgh"
                ]
                .map(String::from)
                .to_vec()
            ))
        );
        let partial = notary_args(env(&[
            ("ZVID_NOTARY_APPLE_ID", "me@example.com"),
            ("ZVID_NOTARY_PASSWORD", ""),
        ]))
        .unwrap_err();
        assert!(partial.starts_with("ZVID_NOTARY_TEAM_ID"), "{partial}");
        assert_eq!(
            notary_args(env(&[
                ("ZVID_NOTARY_KEY_PATH", "/tmp/AuthKey.p8"),
                ("ZVID_NOTARY_KEY_ID", "KEY1234567"),
                ("ZVID_NOTARY_ISSUER", "69a6de70-0000-47e3-e053-5b8c7c11a4d1"),
            ])),
            Ok(Some(
                [
                    "--key",
                    "/tmp/AuthKey.p8",
                    "--key-id",
                    "KEY1234567",
                    "--issuer",
                    "69a6de70-0000-47e3-e053-5b8c7c11a4d1"
                ]
                .map(String::from)
                .to_vec()
            ))
        );
        let partial = notary_args(env(&[
            ("ZVID_NOTARY_KEY_PATH", "/tmp/AuthKey.p8"),
            ("ZVID_NOTARY_KEY_ID", "KEY1234567"),
        ]))
        .unwrap_err();
        assert!(partial.starts_with("ZVID_NOTARY_ISSUER"), "{partial}");
        assert!(partial.contains("an API key"), "{partial}");
        // The API key wins over an Apple ID when both are set.
        assert_eq!(
            notary_args(env(&[
                ("ZVID_NOTARY_KEY_PATH", "/tmp/AuthKey.p8"),
                ("ZVID_NOTARY_KEY_ID", "KEY1234567"),
                ("ZVID_NOTARY_ISSUER", "issuer"),
                ("ZVID_NOTARY_APPLE_ID", "me@example.com"),
            ]))
            .unwrap()
            .unwrap()[0],
            "--key"
        );
    }

    #[test]
    fn recognizes_accepted_notarizations() {
        assert!(notarization_accepted(
            r#"{"id":"2efe2717","message":"Processing complete","status":"Accepted"}"#
        ));
        assert!(notarization_accepted("{\n  \"status\" : \"Accepted\"\n}"));
        assert!(!notarization_accepted(
            r#"{"id":"2efe2717","message":"Processing complete","status":"Invalid"}"#
        ));
        assert!(!notarization_accepted(""));
    }
}
