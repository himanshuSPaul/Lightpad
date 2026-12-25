// The terminal in the browser. A web page can't start cmd.exe or PowerShell, so this is a small
// built-in shell that works on Lightpad's files: the folder you opened and Browser files.
import * as fs from "./fs.js";
import { emit } from "./event.js";
import { openInEditor } from "./webview.js";

const shells = new Map();
let nextId = 0;

const out = (id, text) => emit("pty-output", { id, data: String(text).replace(/\r?\n/g, "\r\n") });
const show = (p) => (p === "/" ? "\\" : p.replace(/\//g, "\\").replace(/^\\/, ""));
const refreshExplorer = () => document.querySelector('[data-cmd="refreshTree"]')?.click();

function resolve(cwd, arg) {
  if (!arg) return cwd;
  const parts = /^[\\/]/.test(arg) ? [] : cwd.split("/").filter(Boolean);
  for (const p of arg.split(/[\\/]+/)) {
    if (!p || p === ".") continue;
    if (p === "..") parts.pop();
    else parts.push(p);
  }
  return "/" + parts.join("/");
}

function words(line) {
  const list = [];
  const re = /"([^"]*)"?|(\S+)/g;
  let m;
  while ((m = re.exec(line))) list.push(m[1] ?? m[2]);
  return list;
}

const HELP = `Lightpad's browser terminal. It runs inside this page and works on Lightpad's files.
It can't run Windows programs (python, git, npm, ping...). For those, use the desktop app.

  dir, ls [folder]        list a folder            cd [folder]     change folder (cd .. goes up)
  type, cat <file>        print a file             mkdir <name>    make a folder
  echo <text> [> file]    print, or write a file   del, rm <path>  delete (for good)
  copy, cp <from> <to>    copy                     ren, mv <from> <to>  rename or move
  open, edit <file>       open in the editor       js <code>       run JavaScript, e.g. js 2**10
  cls, clear              clear the screen         date, ver, help, exit

Paths use \\ or /. "cd \\" shows the top: Browser files and the folders you opened.
Keys: Up/Down for history, Tab to complete, Ctrl+C to clear the line.`;

async function listing(path) {
  if (path === "/") return fs.places().map((name) => ({ name, path: "/" + name, is_dir: true }));
  return fs.list_dir({ path });
}

const isFolder = async (p) => p === "/" || (await fs.is_dir(p));

async function run(id, line) {
  const s = shells.get(id);
  const [cmd0, ...args] = words(line);
  if (!cmd0) return;
  const cmd = cmd0.toLowerCase();
  const p = (a) => resolve(s.cwd, a);
  const need = (n, usage) => {
    if (args.length < n) throw `Usage: ${usage}`;
  };
  switch (cmd) {
    case "help":
    case "?":
      return out(id, HELP + "\n");
    case "cls":
    case "clear":
      return out(id, "\x1b[2J\x1b[3J\x1b[H");
    case "pwd":
      return out(id, show(s.cwd) + "\n");
    case "cd":
    case "chdir": {
      if (!args.length) return out(id, show(s.cwd) + "\n");
      const to = p(args.join(" "));
      if (!(await isFolder(to))) throw "The system cannot find the path specified.";
      s.cwd = to;
      return;
    }
    case "dir":
    case "ls": {
      const target = p(args.filter((a) => !a.startsWith("-") && !/^\/[a-z]$/i.test(a)).join(" "));
      if (!(await isFolder(target))) throw "File Not Found";
      const list = await listing(target);
      out(id, ` Directory of ${show(target)}\n\n`);
      for (const e of list) out(id, (e.is_dir ? "\x1b[34m<DIR>\x1b[0m     " : "          ") + e.name + "\n");
      const files = list.filter((e) => !e.is_dir).length;
      return out(id, `\n${String(files).padStart(16)} File(s)\n${String(list.length - files).padStart(16)} Dir(s)\n`);
    }
    case "type":
    case "cat":
      need(1, "type <file>");
      for (const a of args) out(id, (await fs.read_file({ path: p(a) })).text.replace(/\n?$/, "\n"));
      return;
    case "echo": {
      const i = args.findIndex((a) => a === ">" || a === ">>");
      if (i < 0) return out(id, line.replace(/^\s*\S+\s?/, "") + "\n");
      const text = args.slice(0, i).join(" ") + "\r\n";
      const path = p(args[i + 1]);
      if (!args[i + 1]) throw "Name a file after > .";
      const before = args[i] === ">>" && (await fs.file_exists({ path })) ? (await fs.read_file({ path })).text : "";
      await fs.write_file({ path, contents: before + text, encoding: "UTF-8" });
      return refreshExplorer();
    }
    case "mkdir":
    case "md": {
      need(1, "mkdir <name>");
      const to = p(args.join(" "));
      await fs.create_dir({ dir: to.replace(/\/[^/]*$/, "") || "/", name: to.split("/").pop() });
      return refreshExplorer();
    }
    case "del":
    case "erase":
    case "rm":
    case "rmdir":
    case "rd":
      need(1, `${cmd} <path>`);
      for (const a of args.filter((a) => !/^[-/][a-z]+$/i.test(a))) {
        // Like cmd's rd /s: removing a folder and its contents needs the flag.
        if ((await fs.is_dir(p(a))) && !args.some((f) => /^(\/s|-r|-rf)$/i.test(f)))
          throw `"${a}" is a folder. To delete it and everything in it, add /s (or -r). This can't be undone.`;
        await fs.delete_path({ path: p(a) });
      }
      return refreshExplorer();
    case "copy":
    case "cp":
    case "ren":
    case "rename":
    case "move":
    case "mv": {
      need(2, `${cmd} <from> <to>`);
      const from = p(args[0]);
      let to = p(args[1]);
      const move = !["copy", "cp"].includes(cmd);
      const sameDir = to.replace(/\/[^/]*$/, "") === from.replace(/\/[^/]*$/, "");
      if (await isFolder(to)) {
        await fs.paste_path({ src: from, destDir: to, cut: move });
      } else if (move && sameDir) {
        await fs.rename_path({ path: from, newName: to.split("/").pop() });
      } else {
        // Copy (or move) to a new name: paste into the folder, then rename the copy.
        const dir = to.replace(/\/[^/]*$/, "") || "/";
        const made = await fs.paste_path({ src: from, destDir: dir, cut: move && !sameDir });
        if (made.split("/").pop() !== to.split("/").pop()) await fs.rename_path({ path: made, newName: to.split("/").pop() });
      }
      out(id, `        1 file(s) ${move ? "moved" : "copied"}.\n`);
      return refreshExplorer();
    }
    case "open":
    case "edit":
    case "notepad":
    case "code":
    case "start": {
      need(1, "open <file>");
      const path = p(args.join(" "));
      if (!(await fs.file_exists({ path })) && !(await fs.is_dir(path))) {
        await fs.write_file({ path, contents: "", encoding: "UTF-8" });
        refreshExplorer();
      }
      return openInEditor([path]);
    }
    case "js":
    case "node": {
      if (!args.length) throw "Usage: js <code>, e.g. js [1,2,3].map(x => x * 2)";
      // eslint-disable-next-line no-new-func
      let v = await Function(`"use strict"; return (${line.replace(/^\s*\S+\s+/, "")});`)();
      if (typeof v !== "string") v = JSON.stringify(v, null, 2) ?? String(v);
      return out(id, v + "\n");
    }
    case "date":
    case "time":
      return out(id, new Date().toString() + "\n");
    case "ver":
      return out(id, "Lightpad browser terminal (runs in this page, not Windows)\n");
    case "whoami":
      return out(id, "browser\n");
    case "exit":
      shells.delete(id);
      return emit("pty-exit", id);
    default:
      throw `'${cmd0}' can't run here. This terminal is built into the web page, not Windows Command Prompt. Type help for what it can do.`;
  }
}

const prompt = (id) => out(id, `\x1b[32m${show(shells.get(id).cwd)}\x1b[0m> `);

function redraw(id, s) {
  out(id, "\r\x1b[K");
  prompt(id);
  out(id, s.line);
}

async function complete(id, s) {
  const m = /(?:^|\s)("?)([^\s"]*)$/.exec(s.line);
  const word = m[2];
  const dir = resolve(s.cwd, word.replace(/[^\\/]*$/, "") || ".");
  const stem = word.replace(/^.*[\\/]/, "").toLowerCase();
  let list;
  try {
    list = (await listing(dir)).filter((e) => e.name.toLowerCase().startsWith(stem));
  } catch {
    return;
  }
  if (list.length === 1) {
    const e = list[0];
    const full = word.replace(/[^\\/]*$/, "") + e.name + (e.is_dir ? "\\" : "");
    const text = /\s/.test(full) ? `"${full}` + (e.is_dir ? "" : '"') : full;
    s.line = s.line.slice(0, s.line.length - word.length - m[1].length) + text;
    redraw(id, s);
  } else if (list.length > 1) {
    out(id, "\r\n" + list.map((e) => e.name + (e.is_dir ? "\\" : "")).join("   ") + "\r\n");
    redraw(id, s);
  }
}

async function input(id, data) {
  const s = shells.get(id);
  if (!s) return;
  if (s.busy) return;
  for (let i = 0; i < data.length; i++) {
    const ch = data[i];
    if (ch === "\x1b") {
      const seq = data.slice(i, i + 3);
      if (seq === "\x1b[A" || seq === "\x1b[B") {
        if (s.history.length) {
          s.hi = Math.max(0, Math.min(s.history.length, s.hi + (seq === "\x1b[A" ? -1 : 1)));
          s.line = s.history[s.hi] ?? "";
          redraw(id, s);
        }
      }
      i += 2;
      continue;
    }
    if (ch === "\r") {
      out(id, "\r\n");
      const line = s.line;
      s.line = "";
      if (line.trim()) {
        if (s.history.at(-1) !== line) s.history.push(line);
      }
      s.hi = s.history.length;
      s.busy = true;
      try {
        await run(id, line);
      } catch (e) {
        out(id, `\x1b[31m${e?.message || e}\x1b[0m\n`);
      }
      s.busy = false;
      if (shells.has(id)) prompt(id);
      // Keys typed while a command ran are kept.
      continue;
    }
    if (ch === "\x7f" || ch === "\b") {
      if (s.line) {
        s.line = [...s.line].slice(0, -1).join("");
        out(id, "\b \b");
      }
    } else if (ch === "\x03") {
      out(id, "^C\r\n");
      s.line = "";
      prompt(id);
    } else if (ch === "\x0c") {
      out(id, "\x1b[2J\x1b[H");
      redraw(id, s);
    } else if (ch === "\t") {
      await complete(id, s);
    } else if (ch === "\n") {
      continue;
    } else if (ch >= " ") {
      s.line += ch;
      out(id, ch);
    }
  }
}

export async function spawn({ cwd }) {
  const id = nextId++;
  let start = cwd || "/" + fs.BROWSER;
  if (!(await isFolder(start).catch(() => false))) start = "/" + fs.BROWSER;
  shells.set(id, { cwd: resolve("/", start), line: "", history: [], hi: 0, busy: false });
  setTimeout(() => {
    out(id, "\x1b[90mLightpad browser terminal. Type help for commands. Windows programs can't run in a web page;\r\n" +
      "use the desktop app for Command Prompt or PowerShell.\x1b[0m\r\n\r\n");
    prompt(id);
  });
  return id;
}

export const write = ({ id, data }) => input(id, data);
export const kill = ({ id }) => shells.delete(id);
