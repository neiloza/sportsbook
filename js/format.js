/* ============================================================================
 * format.js — how numbers, times and dates are written on screen. Pure.
 * ========================================================================= */

/** Ink for text on a team's colour: white or the near-black brown,
 *  whichever has more contrast (WCAG relative luminance). */
export function badgeInk(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? "");
  if (!m) return "#ffffff";
  const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const n = parseInt(m[1], 16);
  const L = 0.2126 * lin(n >> 16 & 255) + 0.7152 * lin(n >> 8 & 255) + 0.0722 * lin(n & 255);
  const onWhite = 1.05 / (L + 0.05);
  const onDark = (L + 0.05) / 0.05;   // near-black ink
  return onWhite >= onDark ? "#ffffff" : "#2b1d13";
}

/** "3:05 PM" today, "Sat 1:00 PM" this week, "Sat Dec 12, 1:00 PM" later.
 *  `tz` is for tests; the app uses the device's zone. */
export function kickoffLabel(iso, now = Date.now(), tz) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const opts = tz ? { timeZone: tz } : {};
  const day = (ms) => new Intl.DateTimeFormat("en-CA", { ...opts, year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);
  const time = new Intl.DateTimeFormat("en-US", { ...opts, hour: "numeric", minute: "2-digit" }).format(t);
  if (day(t) === day(now)) return time;
  const wd = new Intl.DateTimeFormat("en-US", { ...opts, weekday: "short" }).format(t);
  if (Math.abs(t - now) < 6 * 864e5) return `${wd} ${time}`;
  const md = new Intl.DateTimeFormat("en-US", { ...opts, month: "short", day: "numeric" }).format(t);
  return `${wd} ${md}, ${time}`;
}

/** "as of 2:32 PM", with "· offline" when the answer came from the cache. */
export function asOfLabel(ms, stale, tz) {
  if (!Number.isFinite(ms)) return stale ? "offline" : "";
  const time = new Intl.DateTimeFormat("en-US", { ...(tz ? { timeZone: tz } : {}), hour: "numeric", minute: "2-digit" }).format(ms);
  return `as of ${time}${stale ? " · offline" : ""}`;
}

export const fmtGold = (n) => (Number.isFinite(n) ? Math.round(n).toLocaleString("en-US") : "–");
export const fmtSigned = (n) => (n > 0 ? `+${fmtGold(n)}` : n < 0 ? `−${fmtGold(-n)}` : "0");
export const fmtMult = (dec) => `×${Number(dec).toFixed(2)}`;
export const fmtPct = (p, digits = 0) => (p === null || p === undefined || !Number.isFinite(p) ? "–" : `${(p * 100).toFixed(digits)}%`);

/** A day key ("YYYYMMDD") → a Date at local noon. Noon, not midnight, so no
 *  timezone or DST shift can move it to the neighbouring day (CLAUDE.md,
 *  Dates: never `new Date("YYYY-MM-DD")`). */
export function keyToDate(key) {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(String(key ?? ""));
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12) : null;
}

/** The strip label for a day relative to today: Yesterday / Today /
 *  Tomorrow, else "Sat 5". */
export function dayLabel(key, todayKey) {
  const d = keyToDate(key), t = keyToDate(todayKey);
  if (!d || !t) return "";
  const diff = Math.round((d - t) / 864e5);
  if (diff === 0) return "Today";
  if (diff === -1) return "Yesterday";
  if (diff === 1) return "Tomorrow";
  return `${d.toLocaleDateString("en-US", { weekday: "short" })} ${d.getDate()}`;
}

/** Days from today, as keys: shift(today, -1) is yesterday. */
export function shiftKey(key, days) {
  const d = keyToDate(key);
  if (!d) return key;
  d.setDate(d.getDate() + days);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}
