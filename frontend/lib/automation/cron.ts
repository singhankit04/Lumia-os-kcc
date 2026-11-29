/* A tiny pure cron helper for the schedule trigger: parse 5-field expressions and preview the next fire times in
   a time zone (DST aware, via Intl). It mirrors croniter's rules the backend uses: lists, ranges, steps, names,
   Sunday as 0 or 7, and "day of month OR day of week" when both are restricted. No imports, node-testable. */

export interface CronSpec {
  minute: number[];
  hour: number[];
  dom: number[];
  month: number[];
  dow: number[];
  domStar: boolean;
  dowStar: boolean;
}

const NAMES_MONTH = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const NAMES_DOW = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MACROS: Record<string, string> = {
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
  "@monthly": "0 0 1 * *",
  "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@hourly": "0 * * * *",
};

function num(tok: string, names: string[] | null, offset: number): number {
  const t = tok.toLowerCase();
  if (names) {
    const i = names.indexOf(t.slice(0, 3));
    if (i >= 0 && /^[a-z]+$/.test(t)) return i + offset;
  }
  if (!/^\d+$/.test(t)) throw new Error(`"${tok}" is not a number`);
  return Number(t);
}

function field(src: string, lo: number, hi: number, names: string[] | null, offset: number, label: string): { values: number[]; star: boolean } {
  const out = new Set<number>();
  let star = false;
  for (const part of src.split(",")) {
    if (!part) throw new Error(`empty ${label} list`);
    const [rangePart, stepPart, extra] = part.split("/");
    if (extra !== undefined) throw new Error(`bad step in ${label}`);
    let step = 1;
    if (stepPart !== undefined) {
      if (!/^\d+$/.test(stepPart) || Number(stepPart) < 1) throw new Error(`bad step "${stepPart}" in ${label}`);
      step = Number(stepPart);
    }
    let a: number;
    let b: number;
    if (rangePart === "*" || rangePart === "?") {
      a = lo;
      b = hi;
      if (stepPart === undefined) star = true;
    } else if (rangePart.includes("-")) {
      const [x, y, z] = rangePart.split("-");
      if (z !== undefined) throw new Error(`bad range in ${label}`);
      a = num(x, names, offset);
      b = num(y, names, offset);
    } else {
      a = num(rangePart, names, offset);
      b = stepPart !== undefined ? hi : a;
    }
    if (label === "day of week") {
      if (a === 7 && b === 7) a = b = 0;
      else if (b === 7) b = 7;
    }
    const top = label === "day of week" ? 7 : hi;
    if (a < lo || b > top || a > b) throw new Error(`${label} must be ${lo}-${hi} (got "${part}")`);
    for (let v = a; v <= b; v += step) out.add(label === "day of week" && v === 7 ? 0 : v);
  }
  return { values: [...out].sort((x, y) => x - y), star };
}

/** Parse a 5-field cron expression (or an @macro). Throws an Error with a readable message. */
export function parseCron(expr: string): CronSpec {
  let src = String(expr ?? "").trim();
  if (MACROS[src.toLowerCase()]) src = MACROS[src.toLowerCase()];
  const parts = src.split(/\s+/).filter(Boolean);
  if (parts.length !== 5) throw new Error("a cron expression has 5 fields: minute hour day-of-month month day-of-week");
  const minute = field(parts[0], 0, 59, null, 0, "minute");
  const hour = field(parts[1], 0, 23, null, 0, "hour");
  const dom = field(parts[2], 1, 31, null, 0, "day of month");
  const month = field(parts[3], 1, 12, NAMES_MONTH, 1, "month");
  const dow = field(parts[4], 0, 6, NAMES_DOW, 0, "day of week");
  return { minute: minute.values, hour: hour.values, dom: dom.values, month: month.values, dow: dow.values, domStar: dom.star, dowStar: dow.star };
}

export function isValidCron(expr: string): boolean {
  try {
    parseCron(expr);
    return true;
  } catch {
    return false;
  }
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    fmtCache.set(tz, f);
  }
  return f;
}

/** Wall-clock parts of an instant in a zone. */
export function localParts(ms: number, tz: string): { y: number; mo: number; d: number; h: number; mi: number; dow: number } {
  const p: Record<string, number> = {};
  for (const x of formatter(tz).formatToParts(new Date(ms))) if (x.type !== "literal") p[x.type] = Number(x.value);
  const dow = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
  return { y: p.year, mo: p.month, d: p.day, h: p.hour === 24 ? 0 : p.hour, mi: p.minute, dow };
}

/** Offset of the zone from UTC at an instant, in ms (positive east). */
export function offsetAt(ms: number, tz: string): number {
  const l = localParts(ms, tz);
  const asUtc = Date.UTC(l.y, l.mo - 1, l.d, l.h, l.mi, 0);
  return asUtc - Math.floor(ms / 60000) * 60000;
}

/** The instant of a local wall time, or null when it does not exist (spring-forward gap). Fold picks the first. */
export function localToInstant(y: number, mo: number, d: number, h: number, mi: number, tz: string): number | null {
  const guess = Date.UTC(y, mo - 1, d, h, mi, 0);
  let t = guess - offsetAt(guess, tz);
  const o2 = offsetAt(t, tz);
  if (guess - o2 !== t) t = guess - o2;
  const l = localParts(t, tz);
  return l.y === y && l.mo === mo && l.d === d && l.h === h && l.mi === mi ? t : null;
}

function dayMatches(spec: CronSpec, mo: number, d: number, dow: number): boolean {
  if (!spec.month.includes(mo)) return false;
  const domOk = spec.dom.includes(d);
  const dowOk = spec.dow.includes(dow);
  if (spec.domStar && spec.dowStar) return true;
  if (spec.domStar) return dowOk;
  if (spec.dowStar) return domOk;
  return domOk || dowOk;
}

/** The next `count` fire times (as Dates) strictly after `from`, in `tz`. Looks ahead at most ~5 years. */
export function nextFires(expr: string, tz: string, count = 5, from: Date | number = Date.now()): Date[] {
  const spec = parseCron(expr);
  const zone = isValidTimezone(tz) ? tz : "UTC";
  const start = typeof from === "number" ? from : from.getTime();
  const out: Date[] = [];
  const first = localParts(start, zone);
  let day = Date.UTC(first.y, first.mo - 1, first.d);
  for (let i = 0; i < 366 * 5 + 2 && out.length < count; i++, day += 86400000) {
    const dt = new Date(day);
    const mo = dt.getUTCMonth() + 1;
    const d = dt.getUTCDate();
    if (!dayMatches(spec, mo, d, dt.getUTCDay())) continue;
    for (const h of spec.hour) {
      for (const mi of spec.minute) {
        const t = localToInstant(dt.getUTCFullYear(), mo, d, h, mi, zone);
        if (t !== null && t > start) {
          out.push(new Date(t));
          if (out.length >= count) return out;
        }
      }
    }
  }
  return out;
}

export interface Schedule {
  mode?: string;
  cron?: string;
  every?: number;
  unit?: string;
  at?: string;
  timezone?: string;
}

/** Next fire times for a trigger.schedule's params (cron, interval or once). `error` explains an invalid one. */
export function schedulePreview(params: Schedule, workflowTz: string, count = 5, now = Date.now()): { fires: Date[]; error?: string } {
  const mode = params.mode || "cron";
  const tz = params.timezone || workflowTz || "UTC";
  if (!isValidTimezone(tz)) return { fires: [], error: `unknown time zone "${tz}"` };
  try {
    if (mode === "cron") return { fires: nextFires(String(params.cron ?? ""), tz, count, now) };
    if (mode === "interval") {
      const every = Number(params.every);
      if (!Number.isInteger(every) || every < 1) return { fires: [], error: "every must be a positive whole number" };
      const unit = params.unit || "minutes";
      const ms = every * (unit === "days" ? 86400000 : unit === "hours" ? 3600000 : 60000);
      return { fires: Array.from({ length: count }, (_, i) => new Date(now + ms * (i + 1))) };
    }
    if (mode === "once") {
      const t = Date.parse(String(params.at ?? ""));
      if (Number.isNaN(t)) return { fires: [], error: "at must be an ISO date-time" };
      return { fires: t > now ? [new Date(t)] : [], error: t > now ? undefined : "that time is in the past" };
    }
  } catch (e) {
    return { fires: [], error: e instanceof Error ? e.message : String(e) };
  }
  return { fires: [], error: "mode must be cron, interval or once" };
}

/** Compose a cron from simple builder inputs. `days` are 0-6 (Sunday = 0); empty means every day. */
export function buildCron(kind: "everyMinutes" | "hourly" | "daily" | "weekly" | "monthly", o: { every?: number; minute?: number; hour?: number; days?: number[]; dom?: number }): string {
  const mi = Math.min(59, Math.max(0, Math.floor(o.minute ?? 0)));
  const h = Math.min(23, Math.max(0, Math.floor(o.hour ?? 8)));
  switch (kind) {
    case "everyMinutes":
      return `*/${Math.min(59, Math.max(1, Math.floor(o.every ?? 15)))} * * * *`;
    case "hourly":
      return `${mi} * * * *`;
    case "daily":
      return `${mi} ${h} * * ${o.days && o.days.length && o.days.length < 7 ? [...o.days].sort((a, b) => a - b).join(",") : "*"}`;
    case "weekly":
      return `${mi} ${h} * * ${(o.days && o.days.length ? [...o.days].sort((a, b) => a - b) : [1]).join(",")}`;
    case "monthly":
      return `${mi} ${h} ${Math.min(31, Math.max(1, Math.floor(o.dom ?? 1)))} * *`;
  }
}

export function formatFire(d: Date, tz: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: false }).format(d);
  } catch {
    return d.toISOString();
  }
}
