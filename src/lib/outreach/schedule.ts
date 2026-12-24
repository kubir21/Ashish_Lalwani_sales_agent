const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

export interface ISTParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  weekday: number; // 0=Sunday .. 6=Saturday
  weekdayName: string;
  hour: number; // 0-23
  minute: number; // 0-59
  dateKey: string; // YYYY-MM-DD
  formattedDate: string; // e.g. "Wednesday, 09 December 2026"
  formattedTime: string; // e.g. "14:05 IST"
}

/**
 * Computes exact Asia/Kolkata (UTC+05:30) date/time components regardless of server timezone.
 */
export function getISTParts(now: Date = new Date()): ISTParts {
  const istDate = new Date(now.getTime() + IST_OFFSET_MS);
  const year = istDate.getUTCFullYear();
  const monthIdx = istDate.getUTCMonth();
  const month = monthIdx + 1;
  const day = istDate.getUTCDate();
  const weekday = istDate.getUTCDay();
  const hour = istDate.getUTCHours();
  const minute = istDate.getUTCMinutes();

  const mm = String(month).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  const hh = String(hour).padStart(2, "0");
  const min = String(minute).padStart(2, "0");

  return {
    year,
    month,
    day,
    weekday,
    weekdayName: WEEKDAYS[weekday],
    hour,
    minute,
    dateKey: `${year}-${mm}-${dd}`,
    formattedDate: `${WEEKDAYS[weekday]}, ${dd} ${MONTHS[monthIdx]} ${year}`,
    formattedTime: `${hh}:${min} IST`,
  };
}

/**
 * Returns true if `now` falls inside the 12:00 PM – 5:00 PM IST send window ([12:00, 17:00)).
 * Skips Sundays by default unless OUTREACH_SKIP_SUNDAY=false.
 */
export function isWithinSendWindowIST(
  now: Date = new Date(),
  skipSunday?: boolean
): boolean {
  const parts = getISTParts(now);
  const shouldSkipSunday =
    skipSunday !== undefined
      ? skipSunday
      : process.env.OUTREACH_SKIP_SUNDAY?.trim().toLowerCase() !== "false";

  if (shouldSkipSunday && parts.weekday === 0) {
    return false;
  }

  return parts.hour >= 12 && parts.hour < 17;
}

/**
 * Sunday 12:00-5:00 PM IST, when leads are queued instead of sent.
 */
export function isSundayQueueSlotIST(now: Date = new Date()): boolean {
  const parts = getISTParts(now);
  return (
    parts.weekday === 0 &&
    parts.hour >= 12 &&
    parts.hour < 17 &&
    !isWithinSendWindowIST(now)
  );
}

/**
 * Returns true only during 21:00–21:14 IST, the single slot in which the daily report may go out.
 */
export function isSummaryTimeIST(now: Date = new Date()): boolean {
  const parts = getISTParts(now);
  return parts.hour === 21 && parts.minute < 15;
}

export function getDailyTargetBounds(
  minOverride?: number,
  maxOverride?: number
): { min: number; max: number } {
  const envMin = Number(process.env.OUTREACH_DAILY_TARGET_MIN);
  const envMax = Number(process.env.OUTREACH_DAILY_TARGET_MAX);

  const rawMin =
    typeof minOverride === "number" && Number.isFinite(minOverride)
      ? minOverride
      : Number.isFinite(envMin) && envMin > 0
      ? envMin
      : 75;

  const rawMax =
    typeof maxOverride === "number" && Number.isFinite(maxOverride)
      ? maxOverride
      : Number.isFinite(envMax) && envMax > 0
      ? envMax
      : 85;

  const min = Math.max(1, Math.min(250, Math.round(rawMin)));
  const max = Math.max(min, Math.min(250, Math.round(rawMax)));
  return { min, max };
}

/**
 * Deterministically picks today's send target within [min, max] (default 75..85)
 * from the IST dateKey (YYYY-MM-DD) so all processes agree on today's cap.
 */
export function getTodaysSendTarget(
  dateKey: string = getISTParts().dateKey,
  minOverride?: number,
  maxOverride?: number
): number {
  const { min, max } = getDailyTargetBounds(minOverride, maxOverride);
  if (min === max) return min;

  // FNV-1a 32-bit hash
  let hash = 2166136261;
  for (let i = 0; i < dateKey.length; i++) {
    hash ^= dateKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const span = max - min + 1;
  return min + ((hash >>> 0) % span);
}

/**
 * How many of `total` sends should be done by the end of the current 5-minute ping, spreading them
 * evenly over 12:00-5:00 PM IST. The last ping of the window is due the full total.
 */
export function getSendsDueByNow(total: number, now: Date = new Date()): number {
  const { hour, minute } = getISTParts(now);
  const share = ((hour - 12) * 60 + minute + 5) / 300;
  return Math.ceil(total * Math.min(1, Math.max(0, share)));
}

export interface ThirtyDayCycleInfo {
  cycleStartedAt: string;
  elapsedDays: number;
  daysRemaining: number;
  shouldRotate: boolean;
}

/**
 * Evaluates how many days have elapsed in the active 30-day Google Sheet cycle.
 */
export function getThirtyDayCycleInfo(
  cycleStartedAt: string,
  now: Date = new Date(),
  cycleLengthDays = 30
): ThirtyDayCycleInfo {
  const parsed = Date.parse(cycleStartedAt);
  const startMs = Number.isFinite(parsed) ? parsed : now.getTime();
  const diffMs = Math.max(0, now.getTime() - startMs);
  const elapsedDays = Math.floor(diffMs / 86_400_000);
  const daysRemaining = Math.max(0, cycleLengthDays - elapsedDays);
  return {
    cycleStartedAt: Number.isFinite(parsed) ? cycleStartedAt : now.toISOString(),
    elapsedDays,
    daysRemaining,
    shouldRotate: elapsedDays >= cycleLengthDays,
  };
}

export const THIRTY_DAYS_MS = 30 * 86_400_000;

/**
 * Parses an ISO timestamp or IST sheet string ("YYYY-MM-DD HH:MM IST" or "YYYY-MM-DD")
 * into UTC epoch milliseconds. Returns null if unparseable.
 */
export function parseISTDateString(value: string | undefined | null): number | null {
  if (!value || typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  const istMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{2}):(\d{2})(?:\s*IST)?)?$/i);
  if (istMatch) {
    const year = Number(istMatch[1]);
    const month = Number(istMatch[2]) - 1;
    const day = Number(istMatch[3]);
    const hour = istMatch[4] ? Number(istMatch[4]) : 0;
    const minute = istMatch[5] ? Number(istMatch[5]) : 0;
    return Date.UTC(year, month, day, hour, minute) - IST_OFFSET_MS;
  }

  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Returns true if `sentAt` falls within the trailing `windowDays` (default 30) relative to `now`.
 */
export function isWithinSlidingWindowDays(
  sentAt: string | undefined | null,
  now: Date = new Date(),
  windowDays = 30
): boolean {
  const sentMs = parseISTDateString(sentAt);
  if (sentMs === null) return false;
  const ageMs = now.getTime() - sentMs;
  return ageMs < windowDays * 86_400_000;
}

/**
 * Randomized human-like spacing (default 2.5 to 4 minutes) so 75–85 emails
 * spread naturally across the 300-minute 12:00 PM – 5:00 PM IST window.
 */
export function getHumanSendDelayMs(
  minMs = 150_000,
  maxMs = 240_000
): number {
  const low = Math.max(1_000, Math.min(minMs, maxMs));
  const high = Math.max(low, maxMs);
  return Math.floor(low + Math.random() * (high - low + 1));
}
