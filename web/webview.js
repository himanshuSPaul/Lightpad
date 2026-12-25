// Stand-in for @tauri-apps/api/webview: files and folders dropped on the page.
import * as fs from "./fs.js";

let handler = null;

export function openInEditor(paths) {
  handler?.({ payload: { type: "drop", paths } });
}

window.addEventListener("dragover", (e) => {
  if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
});
window.addEventListener("drop", async (e) => {
  if (!e.dataTransfer?.types.includes("Files")) return;
  e.preventDefault();
  const items = [...e.dataTransfer.items].filter((i) => i.kind === "file");
  const files = [...e.dataTransfer.files];
  const paths = [];
  try {
    if (items.length && items[0].getAsFileSystemHandle) {
      // Chrome and Edge: keep a link to the real file or folder, so saving writes it back.
      const handles = await Promise.all(items.map((i) => i.getAsFileSystemHandle()));
      for (const h of handles.filter(Boolean)) paths.push(await (h.kind === "directory" ? fs.mountFolder(h) : fs.addOpenedFile(h)));
    } else {
      paths.push(...(await fs.importFiles(files)));
    }
  } catch (err) {
    const { message } = await import("./dialog.js");
    return message(String(err?.message || err), { title: "Could not open the dropped file", kind: "error" });
  }
  openInEditor(paths);
});

export const getCurrentWebview = () => ({
  onDragDropEvent: async (cb) => {
    handler = cb;
    return () => (handler = null);
  },
});
