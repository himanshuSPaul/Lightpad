// Stand-in for @tauri-apps/api/window.
import { message } from "./dialog.js";

const win = {
  setTitle: async (title) => void (document.title = title),
  close: async () => {
    message("To leave Lightpad, close this browser tab. Your open tabs and unsaved text are kept for next time.", { title: "Exit" });
  },
  onCloseRequested: async () => () => {},
};
export const getCurrentWindow = () => win;
