// Stand-in for @tauri-apps/api/event: an in-page event bus.
const handlers = new Map();

export async function listen(name, cb) {
  if (!handlers.has(name)) handlers.set(name, new Set());
  handlers.get(name).add(cb);
  return () => handlers.get(name).delete(cb);
}

export function emit(name, payload) {
  for (const cb of handlers.get(name) || []) cb({ event: name, payload });
}
