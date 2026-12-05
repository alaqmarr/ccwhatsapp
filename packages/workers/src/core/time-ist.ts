import { formatInTimeZone, toZonedTime } from "date-fns-tz";

export const APP_TIMEZONE = "Asia/Kolkata";
export const WORKING_HOURS_START_HOUR_IST = 10; // 10:00 AM IST
export const WORKING_HOURS_END_HOUR_IST = 19; // 7:00 PM IST
export const IST_OFFSET_MS = 330 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export function getCurrentIstDateAndTime(): {
  dateKey: string;
  hour: number;
  minute: number;
} {
  const now = new Date();
  const zoned = toZonedTime(now, APP_TIMEZONE);
  return {
    dateKey: formatInTimeZone(now, APP_TIMEZONE, "yyyy-MM-dd"),
    hour: zoned.getHours(),
    minute: zoned.getMinutes(),
  };
}

/**
 * Returns true if the given timestamp falls inside Classic Concepts working hours:
 * Monday to Saturday, 10:00 AM to 7:00 PM IST (Sunday closed).
 */
export function isWithinWorkingHoursIst(dateOrMs: Date | number = Date.now()): boolean {
  const ms = typeof dateOrMs === "number" ? dateOrMs : dateOrMs.getTime();
  if (!Number.isFinite(ms)) return false;
  const istWall = new Date(ms + IST_OFFSET_MS);
  const day = istWall.getUTCDay(); // 0 = Sunday
  if (day === 0) return false;
  const hour = istWall.getUTCHours();
  return hour >= WORKING_HOURS_START_HOUR_IST && hour < WORKING_HOURS_END_HOUR_IST;
}

/**
 * Calculates elapsed working-hours minutes between startMs and endMs using
 * Classic Concepts IST hours (Mon-Sat 10:00 AM to 7:00 PM IST, Sunday closed).
 */
export function computeWorkingMinutesBetweenIst(startMs: number, endMs: number): number {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return 0;
  }

  const startIstWall = new Date(startMs + IST_OFFSET_MS);
  const firstDayStartUtc = Date.UTC(
    startIstWall.getUTCFullYear(),
    startIstWall.getUTCMonth(),
    startIstWall.getUTCDate()
  );

  let totalMs = 0;
  for (let dayIdx = 0; dayIdx < 45; dayIdx++) {
    const dayWallMidnightUtc = firstDayStartUtc + dayIdx * ONE_DAY_MS;
    const dayRealMidnightMs = dayWallMidnightUtc - IST_OFFSET_MS;
    if (dayRealMidnightMs >= endMs) break;

    const istDayOfWeek = new Date(dayWallMidnightUtc).getUTCDay();
    if (istDayOfWeek === 0) continue; // Sunday closed

    const winStartMs = dayRealMidnightMs + WORKING_HOURS_START_HOUR_IST * 3600 * 1000;
    const winEndMs = dayRealMidnightMs + WORKING_HOURS_END_HOUR_IST * 3600 * 1000;

    const overlapStart = Math.max(startMs, winStartMs);
    const overlapEnd = Math.min(endMs, winEndMs);
    if (overlapEnd > overlapStart) {
      totalMs += overlapEnd - overlapStart;
    }
  }

  return totalMs / 60000;
}

/**
 * Picks a clean IST working-hours follow-up slot from `fromMs + offsetHours`.
 * Snaps evenings (at/after 6:30 PM IST), early mornings (before 10:00 AM IST),
 * and Sundays cleanly to 11:00 AM IST on the next open working day.
 */
export function computeNextWorkingHoursSlotIst(
  fromMs: number = Date.now(),
  offsetHours = 24
): { dueAtIso: string; dueLabel: string } {
  const safeHours = Math.max(1, Math.min(168, Number(offsetHours) || 24));
  const candidateMs = fromMs + safeHours * 3600 * 1000;
  const istWall = new Date(candidateMs + IST_OFFSET_MS);

  let snappedMs = candidateMs;
  const day = istWall.getUTCDay();
  const minutesIntoDay = istWall.getUTCHours() * 60 + istWall.getUTCMinutes();
  const startMinutes = WORKING_HOURS_START_HOUR_IST * 60;
  const lateCutoffMinutes = (WORKING_HOURS_END_HOUR_IST - 1) * 60 + 30; // 6:30 PM IST

  const makeIstSlotMs = (baseWall: Date, addDays: number, hourIst: number, minuteIst: number) => {
    const utcDayStart = Date.UTC(
      baseWall.getUTCFullYear(),
      baseWall.getUTCMonth(),
      baseWall.getUTCDate() + addDays
    );
    return utcDayStart - IST_OFFSET_MS + (hourIst * 60 + minuteIst) * 60000;
  };

  if (day === 0) {
    // Sunday -> Monday 11:00 AM IST
    snappedMs = makeIstSlotMs(istWall, 1, 11, 0);
  } else if (minutesIntoDay < startMinutes) {
    // Before 10:00 AM on a working day -> 11:00 AM IST same day
    snappedMs = makeIstSlotMs(istWall, 0, 11, 0);
  } else if (minutesIntoDay >= lateCutoffMinutes) {
    // Late evening -> next working day (skip Sunday if Saturday) at 11:00 AM IST
    const addDays = day === 6 ? 2 : 1;
    snappedMs = makeIstSlotMs(istWall, addDays, 11, 0);
  }

  const slotDate = new Date(snappedMs);
  return {
    dueAtIso: slotDate.toISOString(),
    dueLabel: formatInTimeZone(slotDate, APP_TIMEZONE, "dd MMM, hh:mm a 'IST'"),
  };
}
