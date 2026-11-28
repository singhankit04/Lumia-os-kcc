/**
 * Local voice command grammar: instant, network-free, dependency-free (it must run under plain
 * `node --experimental-strip-types --test`). It only decides WHAT was said; lib/voice/executor.ts
 * decides how to do it. Anything that does not match returns null and goes to the agent.
 */

export interface AppInfo {
  id: string;
  name: string;
  short: string;
}

export type Target = { kind: "active" } | { kind: "app"; id: string };

export type VoiceCommand =
  | { kind: "os"; action: "open_app" | "focus_app" | "close_app" | "minimize_app"; target: Target }
  | { kind: "os"; action: "zoom_app"; target: Target; maximize: boolean }
  | { kind: "os"; action: "set_theme"; theme: "light" | "dark" | "auto" }
  | { kind: "os"; action: "set_wallpaper"; wallpaper: "auto" | "obsidian" | "dune" | "ember" }
  | { kind: "os"; action: "show_desktop" }
  | { kind: "os"; action: "spotlight"; query: string }
  | { kind: "nav"; action: "back" | "forward" | "reload" }
  | { kind: "stop" }
  /** Transport for the media player. `resume` / `next` fall through to the agent when nothing is loaded. */
  | { kind: "media"; action: "pause" | "resume" | "stop" | "next" }
  | { kind: "dictate"; text: string }
  | { kind: "send" };

/* ── Wake word ────────────────────────────────────────────────────────────── */

const WAKE_NAMES = "lumia|loomia|lumea|lumya|luma|lumiya|lumie|loomya|lumi|loomi|lumier|lumiere|lu mia|loo mia|lumia's";
const WAKE_RE = new RegExp(`\\b(?:o\\.?\\s?k\\.?|okay|okey|hey|hay)[\\s,.!]*(?:${WAKE_NAMES})\\b[\\s,.!:;-]*`, "gi");

/**
 * Finds the LAST "ok/hey lumia" in a (possibly accumulated) transcript and returns what follows.
 * Tolerates common misrecognitions ("okay loomia", "o.k. lumia", "hay luma").
 */
export function extractWake(text: string): { matched: boolean; rest: string } {
  let last: RegExpExecArray | null = null;
  for (const m of text.matchAll(WAKE_RE)) last = m;
  if (!last) return { matched: false, rest: "" };
  return { matched: true, rest: text.slice(last.index + last[0].length).trim() };
}

/* ── Normalising ──────────────────────────────────────────────────────────── */

export function normalize(text: string): string {
  let t = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const lead = /^(?:(?:please|kindly|lumia|can you|could you|would you|will you|i want you to|i want to|i'd like to|i would like to|let's|lets|go ahead and|just|hey|ok|okay)\s+)+/;
  const trail = /(?:\s+(?:please|for me|now|thanks|thank you|right now))+$/;
  t = t.replace(lead, "").replace(trail, "").trim();
  return t;
}

export function parseYesNo(text: string): boolean | null {
  const t = normalize(text);
  if (/^(?:yes|yeah|yep|yup|sure|confirm|confirmed|do it|go ahead|proceed|affirmative|correct|ok|okay)$/.test(t)) return true;
  if (/^(?:no|nope|nah|cancel|don't|do not|never mind|nevermind|stop|negative|abort)$/.test(t)) return false;
  return null;
}

/* ── App name matching ────────────────────────────────────────────────────── */

const ALIASES: Record<string, string[]> = {
  assistant: ["assistant", "chat", "ai", "lumia", "chatbot", "ask lumia", "lumia assistant"],
  ide: ["ide", "code", "code editor", "editor", "coding", "terminal", "dev", "developer"],
  video: ["video", "studio", "video editor", "video studio", "movie", "film", "lumia studio"],
  research: ["research", "researcher", "deep research"],
  data: ["data", "data analyst", "analytics", "charts", "data analysis"],
  browser: ["browser", "web", "web browser", "internet", "the web"],
  docs: ["docs", "documents", "document", "writer", "writing", "word"],
  designer: ["designer", "design", "images", "image", "art", "paint"],
  files: ["files", "file manager", "finder", "explorer", "my files", "file"],
  crew: ["crew", "planner", "team", "agents"],
  memory: ["memory", "memories", "notes", "brain"],
  codegen: ["create", "codegen", "generator", "app builder", "builder", "code generator"],
  settings: ["settings", "preferences", "setup", "system settings", "options", "prefs"],
};

const ACTIVE_WORDS = new Set(["", "it", "this", "that", "window", "current", "current window", "this window", "the window", "this app", "current app", "active window", "front window"]);

function lev(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...new Array<number>(n).fill(0)]);
  for (let j = 1; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[m][n];
}

function phrasesOf(app: AppInfo): string[] {
  const set = new Set<string>([app.id, normalize(app.short), normalize(app.name), normalize(app.name.replace(/^lumia\s+/i, ""))]);
  for (const a of ALIASES[app.id] ?? []) set.add(a);
  return [...set].filter(Boolean);
}

/** Resolve a spoken app name. Returns null when nothing plausible matches. */
export function matchApp(spoken: string, apps: AppInfo[]): string | null {
  let t = normalize(spoken)
    .replace(/^(?:the|my|a|an)\s+/, "")
    .replace(/\s+(?:app|application|window|program)$/, "")
    .trim();
  if (t.startsWith("lumia ") && t.length > 6) t = t.slice(6);
  if (!t) return null;
  const table = apps.map((a) => ({ id: a.id, phrases: phrasesOf(a) }));
  for (const row of table) if (row.phrases.includes(t)) return row.id;
  // whole-word containment, longest phrase wins ("the code editor please")
  let best: { id: string; len: number } | null = null;
  for (const row of table)
    for (const p of row.phrases) {
      if (p.length < 2) continue;
      if (` ${t} `.includes(` ${p} `) && (!best || p.length > best.len)) best = { id: row.id, len: p.length };
    }
  if (best) return best.id;
  // single-word fuzzy ("browzer", "setings")
  if (!t.includes(" ") && t.length >= 4) {
    let pick: { id: string; dist: number } | null = null;
    for (const row of table)
      for (const p of row.phrases) {
        if (p.includes(" ") || p.length < 4 || p[0] !== t[0]) continue;
        const dist = lev(t, p);
        const max = p.length >= 7 ? 2 : 1;
        if (dist <= max && (!pick || dist < pick.dist)) pick = { id: row.id, dist };
      }
    if (pick) return pick.id;
  }
  return null;
}

/** Resolve a target phrase. `undefined` means "named something we do not know". */
function resolveTarget(spoken: string, apps: AppInfo[]): Target | undefined {
  const t = normalize(spoken);
  if (ACTIVE_WORDS.has(t)) return { kind: "active" };
  const id = matchApp(t, apps);
  return id ? { kind: "app", id } : undefined;
}

/* ── Grammar ──────────────────────────────────────────────────────────────── */

export function parseCommand(raw: string, apps: AppInfo[]): VoiceCommand | null {
  const original = raw.trim().replace(/^["“]|["”]$/g, "");
  // Dictation keeps the speaker's words and casing; check it before normalising.
  const dict = original.match(/^(?:please\s+)?(?:type|dictate)(?:\s+out)?[\s,:]+(.+)$/i);
  if (dict) return { kind: "dictate", text: dict[1].trim() };

  const t = normalize(original);
  if (!t) return null;

  // Media transport. "play <something>" is NOT matched here: it goes to the agent, which finds and plays it.
  const THING = "(?:the |this |that |my )?(?:music|song|songs|track|video|playback|audio|playing|it|player|spotify|youtube)";
  if (new RegExp(`^pause(?: ${THING})?$`).test(t)) return { kind: "media", action: "pause" };
  if (new RegExp(`^(?:resume|unpause|continue|keep playing|continue playing|play|play again|resume playing|resume playback|play ${THING}|resume ${THING}|continue ${THING}|unpause ${THING})$`).test(t))
    return { kind: "media", action: "resume" };
  if (new RegExp(`^(?:stop playing|stop ${THING}|turn off ${THING}|turn the music off)$`).test(t)) return { kind: "media", action: "stop" };
  if (/^(?:next|skip|next (?:song|track|video|one)|skip (?:this |the )?(?:song|track|video|one)?|play (?:the )?next(?: one| song| track| video)?)$/.test(t)) return { kind: "media", action: "next" };

  if (/^(?:stop|cancel|never mind|nevermind|be quiet|quiet|shut up|enough|stop talking|abort|stop listening)$/.test(t)) return { kind: "stop" };
  if (/^(?:send|send it|send that|send message|send the message|submit|press enter)$/.test(t)) return { kind: "send" };

  // Navigation for the Browser app.
  if (/^(?:go back|back|navigate back|previous page|go to the previous page)$/.test(t)) return { kind: "nav", action: "back" };
  if (/^(?:go forward|forward|navigate forward|next page)$/.test(t)) return { kind: "nav", action: "forward" };
  if (/^(?:reload|refresh|reload the page|refresh the page|reload page|refresh page)$/.test(t)) return { kind: "nav", action: "reload" };

  // Desktop-wide.
  if (/^(?:show (?:the )?desktop|minimi[sz]e (?:everything|all(?: windows)?|all of them)|hide (?:everything|all windows|all)|clear (?:the )?(?:screen|desktop))$/.test(t))
    return { kind: "os", action: "show_desktop" };

  // Search opens Spotlight prefilled (web searches are the agent's job).
  const search = t.match(/^(?:search|look up|lookup|google|spotlight)(?: for)?\s+(.+)$/);
  if (search && !/^(?:the )?(?:web|internet|online)\b/.test(search[1])) {
    const idx = original.toLowerCase().search(/(?:search|look up|lookup|google|spotlight)/);
    const tail = original.slice(idx).replace(/^(?:search|look up|lookup|google|spotlight)(?:\s+for)?\s+/i, "").trim();
    return { kind: "os", action: "spotlight", query: tail || search[1] };
  }
  if (/^(?:search|spotlight|open spotlight|open search)$/.test(t)) return { kind: "os", action: "spotlight", query: "" };

  // Appearance.
  if (/\b(?:system|auto|automatic)\s+(?:mode|theme|appearance)\b|^follow (?:the )?system$/.test(t)) return { kind: "os", action: "set_theme", theme: "auto" };
  const theme = t.match(/\b(dark|light|night|day)\s+(?:mode|theme)\b/) ?? t.match(/^(?:switch to|go|make it|turn it|set it to|use|switch)\s+(dark|light)$/);
  if (theme) return { kind: "os", action: "set_theme", theme: theme[1] === "dark" || theme[1] === "night" ? "dark" : "light" };
  const wp = t.match(/\b(obsidian|dune|ember)\b/);
  if (wp && /\b(?:wallpaper|background|backdrop|switch|change|set|use|show)\b/.test(t))
    return { kind: "os", action: "set_wallpaper", wallpaper: wp[1] as "obsidian" | "dune" | "ember" };
  if (/^(?:auto|automatic|default)\s+wallpaper$|^wallpaper (?:auto|automatic|default)$/.test(t)) return { kind: "os", action: "set_wallpaper", wallpaper: "auto" };

  // Window verbs.
  const zoom = t.match(/^(maximi[sz]e|zoom|full ?screen|full size|expand|enter full ?screen|go full ?screen|make (?:it )?(?:bigger|full ?screen))(?:\s+(.*))?$/);
  if (zoom) {
    const target = resolveTarget(zoom[2] ?? "", apps);
    if (target) return { kind: "os", action: "zoom_app", target, maximize: true };
  }
  const restore = t.match(/^(?:restore|unmaximi[sz]e|exit full ?screen|leave full ?screen|make (?:it )?smaller|shrink)(?:\s+(.*))?$/);
  if (restore) {
    const target = resolveTarget(restore[1] ?? "", apps);
    if (target) return { kind: "os", action: "zoom_app", target, maximize: false };
  }
  const min = t.match(/^(?:minimi[sz]e|hide|put away)(?:\s+(.*))?$/);
  if (min) {
    const target = resolveTarget(min[1] ?? "", apps);
    if (target) return { kind: "os", action: "minimize_app", target };
  }
  const close = t.match(/^(?:close|quit|exit|kill|dismiss|shut)(?:\s+(.*))?$/);
  if (close) {
    const target = resolveTarget(close[1] ?? "", apps);
    if (target) return { kind: "os", action: "close_app", target };
  }

  const focus = t.match(/^(?:switch to|switch over to|focus(?: on)?|jump to|go to|bring up|show me|bring forward)\s+(.+)$/);
  if (focus) {
    const id = matchApp(focus[1], apps);
    if (id) return { kind: "os", action: "focus_app", target: { kind: "app", id } };
  }
  const open = t.match(/^(?:open|launch|start|run|show|load|take me to|fire up|open up)\s+(.+)$/);
  if (open) {
    const id = matchApp(open[1], apps);
    if (id) return { kind: "os", action: "open_app", target: { kind: "app", id } };
  }
  return null;
}
