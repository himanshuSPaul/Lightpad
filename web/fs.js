// The browser stand-in for Lightpad's Rust file commands. Paths look like "/<place>/sub/file.txt",
// where <place> is one of:
//   "Browser files"  text files kept in this browser's storage (IndexedDB), always there;
//   "Opened files"   single files picked with File > Open, saved straight back to the PC;
//   <folder name>    a real folder on the PC opened with File > Open Folder (Chrome and Edge).
// Real files and folders use the File System Access API; nothing leaves the PC.

export const BROWSER = "Browser files";
export const OPENED = "Opened files";
export const canPickFolders = typeof window.showDirectoryPicker === "function";
export const canPickFiles = typeof window.showOpenFilePicker === "function";

// ---------- Small IndexedDB key-value store ----------

const dbReady = new Promise((resolve) => {
  try {
    const req = indexedDB.open("lightpad-web", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("kv");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  } catch {
    resolve(null);
  }
});
async function kvGet(key) {
  const db = await dbReady;
  if (!db) return undefined;
  return new Promise((res) => {
    const r = db.transaction("kv").objectStore("kv").get(key);
    r.onsuccess = () => res(r.result);
    r.onerror = () => res(undefined);
  });
}
async function kvSet(key, value) {
  const db = await dbReady;
  if (!db) return;
  return new Promise((res) => {
    const tx = db.transaction("kv", "readwrite");
    tx.objectStore("kv").put(value, key);
    tx.oncomplete = tx.onerror = () => res();
  });
}

// ---------- State ----------

// Browser files: path inside the place ("" is its root) -> { dir: true } | { text, encoding, mtime }
let store = new Map([["", { dir: true }]]);
const mounts = new Map(); // folder name -> FileSystemDirectoryHandle
const opened = new Map(); // file name -> FileSystemFileHandle

const WELCOME = `Welcome to Lightpad in the browser.

This is a text file kept in your browser's storage, in the "Browser files" folder.

What works here:
  - The editor: tabs, syntax colours for many languages, folding, find and replace,
    zoom, light and dark themes, the document list and the file switcher.
  - Your files: in Chrome or Edge, File > Open Folder opens a real folder on your PC.
    Lightpad reads and saves the files in it directly (the browser asks you first).
    In other browsers, files are kept here in "Browser files".
  - Unsaved text and open tabs come back when you reopen the page.

The terminal:
  A web page can't start the Windows Command Prompt, so the terminal here is a small
  built-in shell. It works on the folder you opened: dir, cd, type, mkdir, del, copy,
  ren, echo, cls, open <file>, js <expression>. Type "help" in it for the list.
  For the real Command Prompt or PowerShell, use the desktop app (the portable zip
  runs without installing).
`;

async function saveStore() {
  await kvSet("store", [...store]);
}
async function saveHandles() {
  await kvSet("mounts", [...mounts]);
  await kvSet("opened", [...opened]);
}

export const ready = (async () => {
  const saved = await kvGet("store");
  if (saved) store = new Map(saved);
  else {
    store.set("Welcome.txt", { text: WELCOME, encoding: "UTF-8", mtime: Date.now() });
    await saveStore();
  }
  for (const [k, v] of (await kvGet("mounts")) || []) mounts.set(k, v);
  for (const [k, v] of (await kvGet("opened")) || []) opened.set(k, v);
})();

// ---------- Paths ----------

const fail = (msg) => {
  throw msg;
};
function split(path) {
  const parts = String(path).split(/[\\/]+/).filter(Boolean);
  if (!parts.length) fail("There is no folder here.");
  return { place: parts[0], rest: parts.slice(1) };
}
const join = (...p) => "/" + p.filter((x) => x !== "").join("/");
const checkName = (name) => {
  name = String(name || "").trim();
  if (!name || /[\\/:*?"<>|]/.test(name) || name === "." || name === "..") fail(`"${name}" is not a valid name.`);
  return name;
};

// After a reload the browser forgets its permission for opened folders, and asking again needs a
// click. So calls wait while a bar at the top offers to allow access again.
const waiting = new Map(); // folder name -> Promise<boolean>
function askAgain(place, handle) {
  if (waiting.has(place)) return waiting.get(place);
  const p = new Promise((resolve) => {
    const bar = document.createElement("div");
    bar.className = "web-permission";
    const text = document.createElement("span");
    text.textContent = `Lightpad needs your OK to open the folder "${place}" again.`;
    const allow = document.createElement("button");
    allow.className = "primary";
    allow.textContent = "Allow";
    const no = document.createElement("button");
    no.textContent = "Not now";
    const finish = (ok) => {
      bar.remove();
      waiting.delete(place);
      resolve(ok);
    };
    allow.onclick = async () => {
      let ok = false;
      try {
        ok = (await handle.requestPermission({ mode: "readwrite" })) === "granted";
      } catch {}
      finish(ok);
    };
    no.onclick = () => finish(false);
    bar.append(text, allow, no);
    document.body.prepend(bar);
  });
  waiting.set(place, p);
  return p;
}
async function permitted(handle, write) {
  const mode = write ? "readwrite" : "read";
  if (!handle.queryPermission || (await handle.queryPermission({ mode })) === "granted") return true;
  try {
    if ((await handle.requestPermission({ mode })) === "granted") return true;
  } catch {}
  return false;
}
async function rootHandle(place, write) {
  const h = mounts.get(place);
  if (!h) fail(`Lightpad no longer has the folder "${place}". Open it again with File > Open Folder.`);
  if (!(await permitted(h, write)) && !(await askAgain(place, h)))
    fail(`Lightpad doesn't have permission to use "${place}". Open it again with File > Open Folder.`);
  return h;
}
async function dirHandle(place, rest, write, create = false) {
  let h = await rootHandle(place, write);
  for (const part of rest) h = await h.getDirectoryHandle(part, { create });
  return h;
}
async function entryHandle(place, rest, write) {
  if (!rest.length) return { kind: "directory", handle: await rootHandle(place, write) };
  const parent = await dirHandle(place, rest.slice(0, -1), write);
  const name = rest.at(-1);
  try {
    return { kind: "file", handle: await parent.getFileHandle(name), parent, name };
  } catch {}
  try {
    return { kind: "directory", handle: await parent.getDirectoryHandle(name), parent, name };
  } catch {}
  return null;
}

// ---------- Encodings (the same ones the desktop app keeps) ----------

let cp1252;
function decode(bytes) {
  const b = new Uint8Array(bytes);
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) {
    try {
      return { text: new TextDecoder("utf-8", { fatal: true }).decode(b.subarray(3)), encoding: "UTF-8 BOM" };
    } catch {
      fail("File has a UTF-8 marker but is not valid UTF-8");
    }
  }
  if (b[0] === 0xff && b[1] === 0xfe) return { text: new TextDecoder("utf-16le").decode(b.subarray(2)), encoding: "UTF-16 LE" };
  if (b[0] === 0xfe && b[1] === 0xff) return { text: new TextDecoder("utf-16be").decode(b.subarray(2)), encoding: "UTF-16 BE" };
  if (b.subarray(0, 8192).includes(0)) fail("This looks like a binary file, so Lightpad won't open it.");
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(b), encoding: "UTF-8" };
  } catch {
    return { text: new TextDecoder("windows-1252").decode(b), encoding: "Windows-1252" };
  }
}
function encode(text, encoding) {
  if (encoding === "UTF-8 BOM") return new Blob([new Uint8Array([0xef, 0xbb, 0xbf]), text]);
  if (encoding === "UTF-16 LE" || encoding === "UTF-16 BE") {
    const le = encoding === "UTF-16 LE";
    const out = new DataView(new ArrayBuffer(2 + text.length * 2));
    out.setUint16(0, 0xfeff, le);
    for (let i = 0; i < text.length; i++) out.setUint16(2 + i * 2, text.charCodeAt(i), le);
    return new Blob([out.buffer]);
  }
  if (encoding === "Windows-1252") {
    if (!cp1252) {
      cp1252 = new Map();
      const all = new TextDecoder("windows-1252").decode(Uint8Array.from({ length: 256 }, (_, i) => i));
      [...all].forEach((ch, i) => cp1252.set(ch, i));
    }
    const out = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) {
      const v = cp1252.get(text[i]);
      if (v === undefined) fail("The text has characters that Windows-1252 can't store. Save it as UTF-8 instead.");
      out[i] = v;
    }
    return new Blob([out]);
  }
  return new Blob([text]);
}

// ---------- Commands ----------

const MAX = 50 * 1024 * 1024;

export async function list_dir({ path }) {
  const { place, rest } = split(path);
  let entries;
  if (place === BROWSER) {
    const prefix = rest.join("/");
    if (!store.get(prefix)?.dir) fail("This folder no longer exists.");
    entries = [...store]
      .filter(([k]) => k !== "" && k.slice(0, k.lastIndexOf("/") < 0 ? 0 : k.lastIndexOf("/")) === prefix)
      .map(([k, v]) => ({ name: k.split("/").pop(), path: join(BROWSER, k), is_dir: !!v.dir }));
  } else if (place === OPENED) {
    entries = [...opened.keys()].map((name) => ({ name, path: join(OPENED, name), is_dir: false }));
  } else {
    const dir = await dirHandle(place, rest, false);
    entries = [];
    for await (const [name, h] of dir.entries()) entries.push({ name, path: join(place, ...rest, name), is_dir: h.kind === "directory" });
  }
  return entries.sort((a, b) => b.is_dir - a.is_dir || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

async function fileOf(path, write = false) {
  const { place, rest } = split(path);
  if (place === OPENED) {
    const h = opened.get(rest.join("/"));
    if (!h) fail("File not found");
    if (!(await permitted(h, write))) fail("The browser didn't allow Lightpad to use this file. Open it again with File > Open.");
    return h;
  }
  const e = await entryHandle(place, rest, write);
  if (!e || e.kind !== "file") fail("File not found");
  return e.handle;
}

export async function read_file({ path }) {
  const { place, rest } = split(path);
  if (place === BROWSER) {
    const f = store.get(rest.join("/"));
    if (!f || f.dir) fail("File not found");
    return { text: f.text, encoding: f.encoding, modified: f.mtime };
  }
  const file = await (await fileOf(path)).getFile();
  if (file.size > MAX) fail(`This file is ${Math.floor(file.size / 1048576)} MB. Lightpad opens files up to 50 MB.`);
  return { ...decode(await file.arrayBuffer()), modified: file.lastModified };
}

export async function write_file({ path, contents, encoding }) {
  const { place, rest } = split(path);
  const blob = encode(contents, encoding || "UTF-8");
  if (place === BROWSER) {
    const key = rest.join("/");
    const parent = key.includes("/") ? key.slice(0, key.lastIndexOf("/")) : "";
    if (!store.get(parent)?.dir) fail("The folder for this file no longer exists.");
    const mtime = Date.now();
    store.set(key, { text: contents, encoding: encoding || "UTF-8", mtime });
    await saveStore();
    return mtime;
  }
  let handle;
  if (place === OPENED) handle = await fileOf(path, true);
  else {
    const dir = await dirHandle(place, rest.slice(0, -1), true);
    handle = await dir.getFileHandle(rest.at(-1), { create: true });
  }
  if (!(await permitted(handle, true))) fail("The browser didn't allow Lightpad to save this file.");
  // createWritable writes to a temporary copy and swaps it in on close, so a failed save leaves the file as it was.
  const w = await handle.createWritable();
  await w.write(blob);
  await w.close();
  return (await handle.getFile()).lastModified;
}

export async function file_modified({ path }) {
  try {
    const { place, rest } = split(path);
    if (place === BROWSER) return store.get(rest.join("/"))?.mtime ?? null;
    if (place !== OPENED) {
      // Don't pop up permission prompts from the background check.
      const h = mounts.get(place);
      if (!h || (h.queryPermission && (await h.queryPermission({ mode: "read" })) !== "granted")) return null;
    }
    return (await (await fileOf(path)).getFile()).lastModified;
  } catch {
    return null;
  }
}

export async function file_exists({ path }) {
  try {
    const { place, rest } = split(path);
    if (place === BROWSER) return !!store.get(rest.join("/")) && !store.get(rest.join("/")).dir;
    await fileOf(path);
    return true;
  } catch {
    return false;
  }
}

export async function is_dir(path) {
  try {
    const { place, rest } = split(path);
    if (place === BROWSER) return !!store.get(rest.join("/"))?.dir;
    if (place === OPENED) return !rest.length;
    return (await entryHandle(place, rest, false))?.kind === "directory";
  } catch {
    return false;
  }
}

async function exists(path) {
  return (await file_exists({ path })) || (await is_dir(path));
}

export async function create_file({ dir, name }) {
  name = checkName(name);
  const path = join(...dir.split(/[\\/]+/).filter(Boolean), name);
  if (await exists(path)) fail(`"${name}" already exists.`);
  await write_file({ path, contents: "", encoding: "UTF-8" });
  return path;
}

export async function create_dir({ dir, name }) {
  name = checkName(name);
  const path = join(...dir.split(/[\\/]+/).filter(Boolean), name);
  if (await exists(path)) fail(`"${name}" already exists.`);
  const { place, rest } = split(path);
  if (place === BROWSER) {
    const parent = rest.slice(0, -1).join("/");
    if (!store.get(parent)?.dir) fail("This folder no longer exists.");
    store.set(rest.join("/"), { dir: true });
    await saveStore();
  } else if (place === OPENED) fail("Folders can't be made here. Open a folder first.");
  else await dirHandle(place, rest, true, true);
  return path;
}

export async function delete_path({ path }) {
  const { place, rest } = split(path);
  if (!rest.length) fail("Lightpad won't delete a whole top-level folder.");
  if (place === BROWSER) {
    const key = rest.join("/");
    for (const k of [...store.keys()]) if (k === key || k.startsWith(key + "/")) store.delete(k);
    await saveStore();
  } else if (place === OPENED) {
    // Only forgets it here; the file on the PC stays.
    opened.delete(rest.join("/"));
    await saveHandles();
  } else {
    const parent = await dirHandle(place, rest.slice(0, -1), true);
    await parent.removeEntry(rest.at(-1), { recursive: true });
  }
}

// Copies a file or folder (any place to any place). Returns the new path.
async function copyTo(src, destPath) {
  if (await is_dir(src)) {
    const d = split(destPath);
    await create_dir({ dir: join(d.place, ...d.rest.slice(0, -1)), name: d.rest.at(-1) });
    for (const e of await list_dir({ path: src })) await copyTo(e.path, join(d.place, ...d.rest, e.name));
  } else {
    const s = split(src);
    let text, encoding;
    if (s.place === BROWSER) ({ text, encoding } = await read_file({ path: src }));
    else {
      // Copy bytes as they are, so non-text files survive too.
      const bytes = await (await (await fileOf(src)).getFile()).arrayBuffer();
      const d = split(destPath);
      if (d.place !== BROWSER) {
        const dir = await dirHandle(d.place, d.rest.slice(0, -1), true);
        const w = await (await dir.getFileHandle(d.rest.at(-1), { create: true })).createWritable();
        await w.write(bytes);
        await w.close();
        return destPath;
      }
      ({ text, encoding } = decode(bytes));
    }
    await write_file({ path: destPath, contents: text, encoding });
  }
  return destPath;
}

async function freeCopyName(dir, name, isDir) {
  const d = split(dir);
  let candidate = join(d.place, ...d.rest, name);
  if (!(await exists(candidate))) return candidate;
  const dot = name.lastIndexOf(".");
  const [stem, ext] = !isDir && dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let n = 1; ; n++) {
    candidate = join(d.place, ...d.rest, `${stem}${n === 1 ? " - Copy" : ` - Copy (${n})`}${ext}`);
    if (!(await exists(candidate))) return candidate;
  }
}

export async function rename_path({ path, newName }) {
  newName = checkName(newName);
  const { place, rest } = split(path);
  if (!rest.length) fail("A top-level folder can't be renamed here.");
  const to = join(place, ...rest.slice(0, -1), newName);
  if (to === join(place, ...rest)) return to;
  const caseOnly = to.toLowerCase() === join(place, ...rest).toLowerCase();
  if (!caseOnly && (await exists(to))) fail(`"${newName}" already exists.`);
  if (place === BROWSER) {
    const from = rest.join("/");
    const toKey = split(to).rest.join("/");
    for (const [k, v] of [...store]) {
      if (k === from || k.startsWith(from + "/")) {
        store.delete(k);
        store.set(toKey + k.slice(from.length), v);
      }
    }
    await saveStore();
    return to;
  }
  if (place === OPENED) fail("Files opened one by one can't be renamed here.");
  const e = await entryHandle(place, rest, true);
  if (!e) fail("File not found");
  if (typeof e.handle.move === "function") {
    try {
      await e.handle.move(newName);
      return to;
    } catch {}
  }
  if (caseOnly) fail("This browser can't change only the capitals in a name.");
  await copyTo(path, to);
  await delete_path({ path });
  return to;
}

export async function paste_path({ src, destDir, cut }) {
  const s = split(src);
  const name = s.rest.at(-1) || s.place;
  const srcNorm = join(s.place, ...s.rest);
  const destNorm = join(...destDir.split(/[\\/]+/).filter(Boolean));
  if (destNorm === srcNorm || destNorm.startsWith(srcNorm + "/")) fail("A folder can't be pasted into itself.");
  const dirFlag = await is_dir(src);
  if (cut) {
    const to = join(...destNorm.split("/").filter(Boolean), name);
    if (to === srcNorm) return to;
    if (await exists(to)) fail(`"${name}" already exists there.`);
    await copyTo(src, to);
    await delete_path({ path: src });
    return to;
  }
  return copyTo(src, await freeCopyName(destNorm, name, dirFlag));
}

// ---------- Picking files and folders on the PC ----------

function uniqueName(map, name) {
  if (!map.has(name)) return name;
  for (let n = 2; ; n++) if (!map.has(`${name} (${n})`)) return `${name} (${n})`;
}

export async function pickFolder() {
  const handle = await window.showDirectoryPicker({ mode: "readwrite" });
  return mountFolder(handle);
}

export async function mountFolder(handle) {
  for (const [k, h] of mounts) if (await h.isSameEntry(handle)) return join(k);
  const name = uniqueName(new Map([...mounts, [BROWSER], [OPENED]]), handle.name);
  mounts.set(name, handle);
  await saveHandles();
  return join(name);
}

export async function addOpenedFile(handle) {
  for (const [k, h] of opened) if (await h.isSameEntry(handle)) return join(OPENED, k);
  const name = uniqueName(opened, handle.name);
  opened.set(name, handle);
  await saveHandles();
  return join(OPENED, name);
}

export async function pickFiles() {
  const handles = await window.showOpenFilePicker({ multiple: true });
  return Promise.all(handles.map(addOpenedFile));
}

export async function pickSaveFile(suggestedName) {
  const handle = await window.showSaveFilePicker({ suggestedName });
  return addOpenedFile(handle);
}

// Without the File System Access API: copies chosen files into Browser files.
export async function importFiles(files) {
  const paths = [];
  for (const f of files) {
    let decoded;
    try {
      decoded = decode(await f.arrayBuffer());
    } catch (e) {
      throw `${f.name}: ${e}`;
    }
    const map = new Map([...store].filter(([k]) => !k.includes("/")));
    const name = uniqueName(map, f.name);
    store.set(name, { text: decoded.text, encoding: decoded.encoding, mtime: Date.now() });
    paths.push(join(BROWSER, name));
  }
  await saveStore();
  return paths;
}

// The top-level places, for the terminal's "dir /".
export function places() {
  return [BROWSER, ...(opened.size ? [OPENED] : []), ...mounts.keys()];
}
