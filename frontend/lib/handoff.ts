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

/* Deep links into Settings: Spotlight "connect notion" and the Inbox open the Connectors panel
   (optionally starting the connect flow for one connector). Same pending-until-mounted rule. */

export interface SettingsRequest {
  tab: "connectors";
  /** Connector id whose connect flow should open straight away. */
  connect?: string;
  /** Connection id whose detail view should open. */
  connection?: string;
}

type SettingsHandler = (req: SettingsRequest) => void;
const settingsHandlers = new Set<SettingsHandler>();
let pendingSettings: SettingsRequest | null = null;

/** Call together with `launch("settings")`. */
export function requestSettings(req: SettingsRequest) {
  if (settingsHandlers.size) settingsHandlers.forEach((h) => h(req));
  else pendingSettings = req;
}

export function takePendingSettings(): SettingsRequest | null {
  const r = pendingSettings;
  pendingSettings = null;
  return r;
}

export function onSettingsRequest(fn: SettingsHandler): () => void {
  settingsHandlers.add(fn);
  return () => {
    settingsHandlers.delete(fn);
  };
}

/* Deep links into Automation: Spotlight results and the failure alert's `/automation/{wf}/runs/{run}?node=` link
   open one workflow (and optionally a run and the failing node). Same pending-until-mounted rule. */

export interface AutomationRequest {
  workflow: string;
  run?: string;
  node?: string;
}

type AutomationHandler = (req: AutomationRequest) => void;
const automationHandlers = new Set<AutomationHandler>();
let pendingAutomation: AutomationRequest | null = null;

/** Call together with `launch("automation")`. */
export function requestAutomation(req: AutomationRequest) {
  if (automationHandlers.size) automationHandlers.forEach((h) => h(req));
  else pendingAutomation = req;
}

export function takePendingAutomation(): AutomationRequest | null {
  const r = pendingAutomation;
  pendingAutomation = null;
  return r;
}

export function onAutomationRequest(fn: AutomationHandler): () => void {
  automationHandlers.add(fn);
  return () => {
    automationHandlers.delete(fn);
  };
}
