// Stand-in for @tauri-apps/plugin-dialog: in-page dialogs and the browser's file pickers.
import * as fs from "./fs.js";

// Registered when this module loads, ahead of the editor's own shortcut handler, so an open
// dialog sees keys first.
let activeKey = null;
window.addEventListener("keydown", (e) => activeKey?.(e), true);

function modal(build) {
  return new Promise((resolve) => {
    const back = document.createElement("div");
    back.className = "web-modal-back";
    const box = document.createElement("div");
    box.className = "web-modal";
    box.setAttribute("role", "dialog");
    back.append(box);
    const done = (v) => {
      back.remove();
      activeKey = null;
      resolve(v);
    };
    const cancelValue = build(box, done);
    // While the dialog is up, the editor's shortcuts must not run. Default actions (typing,
    // Ctrl+A in the name field) still happen.
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        done(cancelValue);
      } else if (!box.contains(e.target)) e.preventDefault();
      else if (e.key === "Enter" && e.target.tagName === "INPUT") {
        e.preventDefault();
        box.querySelector("button.primary").click();
      }
      else if (e.key === "Tab") {
        const els = [...box.querySelectorAll("input, button")];
        const i = els.indexOf(e.target);
        e.preventDefault();
        els[(i + (e.shiftKey ? -1 : 1) + els.length) % els.length].focus();
      }
      e.stopImmediatePropagation();
    };
    activeKey = onKey;
    document.body.append(back);
    const first = box.querySelector("input") || box.querySelector("button.primary") || box.querySelector("button");
    first?.focus();
    setTimeout(() => (back.isConnected && !box.contains(document.activeElement) ? first?.focus() : null), 50);
  });
}

function heading(box, title, text) {
  const h = document.createElement("h2");
  h.textContent = title || "Lightpad";
  const p = document.createElement("p");
  p.textContent = text;
  box.append(h, p);
}

function buttonsRow(box, list, done) {
  const row = document.createElement("div");
  row.className = "web-modal-buttons";
  for (const [label, value, primary] of list) {
    const b = document.createElement("button");
    b.textContent = label;
    if (primary) b.className = "primary";
    b.onclick = () => done(value);
    row.append(b);
  }
  box.append(row);
}

// Answers with the label of the button pressed, like the desktop dialog.
export function message(text, opts = {}) {
  const b = opts.buttons || {};
  // A browser can't use the Recycle Bin, so say plainly that a delete is permanent.
  text = String(text).replace(/^Move (".*") to the Recycle Bin\?$/s, "Delete $1 for good?\n\nThe browser version can't use the Recycle Bin.");
  return modal((box, done) => {
    heading(box, opts.title, text);
    if (b.yes) buttonsRow(box, [[b.yes, b.yes, true], [b.no, b.no], [b.cancel || "Cancel", "Cancel"]], done);
    else if (b.ok) buttonsRow(box, [[b.ok, b.ok, true], [b.cancel || "Cancel", "Cancel"]], done);
    else buttonsRow(box, [["OK", "Ok", true]], done);
    return b.cancel || b.ok ? "Cancel" : "Ok";
  });
}

export function askName(title, text, value) {
  return modal((box, done) => {
    heading(box, title, text);
    const input = document.createElement("input");
    input.value = value || "";
    input.spellcheck = false;
    box.append(input);
    buttonsRow(box, [["Save", "save", true], ["Cancel", null]], (v) => done(v && (input.value.trim() || null)));
    setTimeout(() => input.select());
    return null;
  });
}

function pickWithInput(multiple) {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = multiple;
    input.onchange = () => resolve([...input.files]);
    input.addEventListener("cancel", () => resolve([]));
    input.click();
  });
}

// The pickers are missing in some browsers and blocked inside some embedded pages: then files
// are copied into Browser files instead.
const blocked = (e) => e?.name === "SecurityError" || e?.name === "NotAllowedError" || e instanceof TypeError;

export async function open(opts = {}) {
  try {
    if (opts.directory) {
      if (fs.canPickFolders) {
        try {
          return await fs.pickFolder();
        } catch (e) {
          if (!blocked(e)) throw e;
        }
      }
      await message(
        "This page can't open folders on your computer here. Chrome and Edge can, when Lightpad is opened as its own web page.\n\nLightpad will show its Browser files folder instead.",
        { title: "Open Folder" }
      );
      return "/" + fs.BROWSER;
    }
    if (fs.canPickFiles) {
      try {
        const paths = await fs.pickFiles();
        return opts.multiple ? paths : paths[0];
      } catch (e) {
        if (!blocked(e)) throw e;
      }
    }
    const files = await pickWithInput(!!opts.multiple);
    if (!files.length) return null;
    const paths = await fs.importFiles(files);
    return opts.multiple ? paths : paths[0];
  } catch (e) {
    if (e?.name === "AbortError") return null;
    await message(String(e?.message || e), { title: "Lightpad", kind: "error" });
    return null;
  }
}

export async function save(opts = {}) {
  const suggested = String(opts.defaultPath || "untitled.txt").split(/[\\/]/).pop();
  try {
    if (typeof window.showSaveFilePicker === "function") return await fs.pickSaveFile(suggested);
  } catch (e) {
    if (!blocked(e)) return null;
  }
  const name = await askName("Save As", `The file goes into "${fs.BROWSER}", in this browser's storage.`, suggested);
  return name ? `/${fs.BROWSER}/${name.replace(/[\\/:*?"<>|]/g, "_")}` : null;
}
