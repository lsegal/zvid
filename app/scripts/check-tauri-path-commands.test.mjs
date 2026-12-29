import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkTauriPathCommands,
  collectRustFiles,
  findCommands,
  maskRust,
} from "./check-tauri-path-commands.mjs";

const config = { guards: ["check_path_scope"], allowlist: {} };
const check = (text, overrides = {}) =>
  checkTauriPathCommands([{ path: "main.rs", text }], {
    ...config,
    ...overrides,
  });

describe("checkTauriPathCommands", () => {
  it("fails a path command that reads without a guard", () => {
    const errors = check(`
#[tauri::command]
fn read_file_bytes(path: String) -> Result<Vec<u8>, String> {
  fs::read(&path).map_err(|error| error.to_string())
}
`);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /^main\.rs:2: `read_file_bytes` takes `path`/);
  });

  it("passes when the first statement checks the path", () => {
    assert.deepEqual(
      check(`
#[tauri::command]
fn read_file_bytes(scope: State<'_, PathScope>, path: String) -> Result<Vec<u8>, String> {
  scope.check_path_scope(&path)?;
  fs::read(&path).map_err(|error| error.to_string())
}
`),
      [],
    );
  });

  it("fails when the guard comes after the file is touched", () => {
    const errors = check(`
#[tauri::command]
fn read_file_bytes(path: String) -> Result<Vec<u8>, String> {
  let bytes = fs::read(&path);
  check_path_scope(&path)?;
  bytes.map_err(|error| error.to_string())
}
`);
    assert.equal(errors.length, 1);
  });

  it("fails when the guard checks a different value", () => {
    const errors = check(`
#[tauri::command]
fn read_file_bytes(path: String, other: String) -> Result<Vec<u8>, String> {
  check_path_scope(&other)?;
  fs::read(&path).map_err(|error| error.to_string())
}
`);
    assert.equal(errors.length, 1);
  });

  it("catches a new command and renamed parameters", () => {
    const errors = check(`
#[tauri::command]
pub async fn copy_into(file: PathBuf, dest: &Path, dir: Option<String>, roots: Vec<String>, name: String) {
  fs::copy(file, dest).ok();
}
`);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /`file`, `dest`, `dir`, `roots`/);
    assert.doesNotMatch(errors[0], /`name`/);
  });

  it("requires every path parameter to be checked", () => {
    const errors = check(`
#[tauri::command]
fn copy_file(source_path: String, dest: String) -> Result<(), String> {
  check_path_scope(&source_path)?;
  fs::copy(&source_path, &dest).map(|_| ()).map_err(|e| e.to_string())
}
`);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /takes `dest` without/);
    assert.deepEqual(
      check(`
#[tauri::command]
fn copy_file(source_path: String, dest: String) -> Result<(), String> {
  check_path_scope(&source_path)?;
  check_path_scope(&dest)?;
  fs::copy(&source_path, &dest).map(|_| ()).map_err(|e| e.to_string())
}
`),
      [],
    );
  });

  it("ignores parameters that aren't paths", () => {
    assert.deepEqual(
      check(`
#[tauri::command]
fn midi_open(backend: State<'_, MidiBackend>, id: String) {}

#[tauri::command]
fn set_profile(profile: Profile, file_count: usize) {}
`),
      [],
    );
  });

  it("accepts an allowlisted command with a reason", () => {
    const text = `
#[tauri::command]
fn list_media_files(root: String) -> Vec<String> { walk(&root) }
`;
    assert.deepEqual(
      check(text, { allowlist: { list_media_files: "Only lists names." } }),
      [],
    );
    const errors = check(text, { allowlist: { list_media_files: " " } });
    assert.equal(errors.length, 2);
    assert.equal(
      errors[1],
      "allowlisted command `list_media_files` has no justification",
    );
  });

  it("flags an allowlist entry for a command that checks its paths now", () => {
    const errors = check(
      `
#[tauri::command]
fn read_file_bytes(path: String) -> Vec<u8> {
  check_path_scope(&path)?;
  fs::read(&path).unwrap()
}
`,
      { allowlist: { read_file_bytes: "Was unchecked." } },
    );
    assert.equal(errors.length, 1);
    assert.match(errors[0], /remove it from the allowlist/);
  });

  it("flags an allowlist entry for a command that's gone", () => {
    assert.deepEqual(check("", { allowlist: { gone: "Was safe." } }), [
      "allowlisted command `gone` no longer exists",
    ]);
  });

  it("isn't confused by braces in strings, comments and generics", () => {
    const commands = findCommands(`
// #[tauri::command] fn fake(path: String) {}
#[tauri::command]
async fn write_file_bytes<R: Runtime>(app: AppHandle<R>, path: String, bytes: Vec<u8>) -> Result<(), String> {
  let _ = "{ not a block }";
  let _ = '{';
  check_path_scope(&path)?;
  fs::write(&path, bytes).map_err(|error| format!("{error}"))
}

#[tauri::command]
fn files_exist(paths: Vec<String>) -> Vec<bool> {
  paths.iter().map(|path| Path::new(path).is_file()).collect()
}
`);
    assert.deepEqual(
      commands.map(({ name, pathParams }) => ({ name, pathParams })),
      [
        { name: "write_file_bytes", pathParams: ["path"] },
        { name: "files_exist", pathParams: ["paths"] },
      ],
    );
  });

  it("masks comments and literals without moving lines", () => {
    const text = 'a // {\nb /* } */ "x{" r#"}"# \'}\'\n';
    const masked = maskRust(text);
    assert.equal(masked.length, text.length);
    assert.equal(masked.split("\n").length, text.split("\n").length);
    assert.doesNotMatch(masked, /[{}]/);
  });
});

describe("the desktop app's commands", () => {
  const appDir = join(dirname(fileURLToPath(import.meta.url)), "..");
  const files = collectRustFiles(join(appDir, "src-tauri", "src"));
  const appConfig = JSON.parse(
    readFileSync(join(appDir, "scripts", "tauri-path-commands.json"), "utf8"),
  );

  it("all check their paths or are allowlisted", () => {
    assert.deepEqual(checkTauriPathCommands(files, appConfig), []);
  });

  it("fail the check without the allowlist", () => {
    // The allowlisted commands are found, so the check is live; it shrinks
    // as they gain a scope check.
    const errors = checkTauriPathCommands(files, {
      ...appConfig,
      allowlist: {},
    });
    assert.deepEqual(
      errors.map((error) => /`(\w+)`/.exec(error)?.[1]).sort(),
      Object.keys(appConfig.allowlist).sort(),
    );
  });
});
