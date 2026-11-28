import type { AppId } from "./types";

/* Hand-off between apps: "Open in IDE" from a chat tool card, Spotlight deep links, delegation results.
   The target app subscribes on mount; a request made before it mounts is kept until consumed. */

type Handler = (projectId: string) => void;

const handlers = new Map<AppId, Set<Handler>>();
const pending = new Map<AppId, string>();

/** Ask an app (ide / video) to open a project. Call together with `launch(appId)`. */
export function requestOpenProject(appId: AppId, projectId: string) {
  const subs = handlers.get(appId);
  if (subs && subs.size) subs.forEach((h) => h(projectId));
  else pending.set(appId, projectId);
}

/** Take a request that arrived before the app mounted. */
export function takePendingProject(appId: AppId): string | null {
  const id = pending.get(appId) ?? null;
  pending.delete(appId);
  return id;
}

export function onOpenProject(appId: AppId, fn: Handler): () => void {
  let set = handlers.get(appId);
  if (!set) handlers.set(appId, (set = new Set()));
  set.add(fn);
  return () => {
    set!.delete(fn);
  };
}
