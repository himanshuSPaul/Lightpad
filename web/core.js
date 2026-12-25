// Stand-in for @tauri-apps/api/core: the commands the desktop app's Rust side answers, done in
// the browser instead.
import * as fs from "./fs.js";
import * as shell from "./shell.js";
import "./web.css";

const commands = {
  list_dir: fs.list_dir,
  read_file: fs.read_file,
  write_file: fs.write_file,
  file_modified: fs.file_modified,
  file_exists: fs.file_exists,
  create_file: fs.create_file,
  create_dir: fs.create_dir,
  rename_path: fs.rename_path,
  delete_path: fs.delete_path,
  paste_path: fs.paste_path,
  pty_spawn: shell.spawn,
  pty_write: shell.write,
  pty_resize: () => null,
  pty_kill: shell.kill,
};

// First visit: open the Browser files folder with its welcome note.
try {
  if (localStorage.getItem("lightpad.session") === null)
    localStorage.setItem("lightpad.session", JSON.stringify({ folder: "/" + fs.BROWSER, tabs: [{ path: "/" + fs.BROWSER + "/Welcome.txt" }] }));
} catch {}

export async function invoke(cmd, args = {}) {
  await fs.ready;
  const fn = commands[cmd];
  if (!fn) throw `Not available in the browser: ${cmd}`;
  try {
    // Saving a new file: show it in the explorer.
    const isNew = cmd === "write_file" && !(await fs.file_exists(args));
    const result = await fn(args);
    if (isNew) document.querySelector('[data-cmd="refreshTree"]')?.click();
    return result;
  } catch (e) {
    // The desktop app reports errors as plain strings.
    throw typeof e === "string" ? e : e?.name === "NotAllowedError" ? "The browser didn't allow this." : String(e?.message || e);
  }
}
