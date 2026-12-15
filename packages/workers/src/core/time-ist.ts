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
  offsetHours = 24,
  opts?: { windowExpiresAtMs?: number | null }
): { dueAtIso: string; dueLabel: string; fitsIn24hWindow: boolean } {
  const safeHours = Math.max(1, Math.min(168, Number(offsetHours) || 24));
  const candidateMs = fromMs + safeHours * 3600 * 1000;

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

  const snapToWorkingHours = (rawMs: number): number => {
    const istWall = new Date(rawMs + IST_OFFSET_MS);
    const day = istWall.getUTCDay();
    const minutesIntoDay = istWall.getUTCHours() * 60 + istWall.getUTCMinutes();
    if (day === 0) {
      return makeIstSlotMs(istWall, 1, 11, 0);
    }
    if (minutesIntoDay < startMinutes) {
      return makeIstSlotMs(istWall, 0, 11, 0);
    }
    if (minutesIntoDay >= lateCutoffMinutes) {
      const addDays = day === 6 ? 2 : 1;
      return makeIstSlotMs(istWall, addDays, 11, 0);
    }
    return rawMs;
  };

  let snappedMs = snapToWorkingHours(candidateMs);
  const rawWinExp = opts?.windowExpiresAtMs;
  const hasValidWindow =
    typeof rawWinExp === "number" && Number.isFinite(rawWinExp) && rawWinExp > fromMs;
  let fitsIn24hWindow = true;

  if (hasValidWindow) {
    const safeDeadlineMs = rawWinExp - 90 * 60 * 1000; // 90m safety margin before 24h expiry
    if (snappedMs > safeDeadlineMs) {
      const minSendMs = fromMs + 90 * 60 * 1000;
      const deadlineWall = new Date(safeDeadlineMs + IST_OFFSET_MS);
      const fromWall = new Date(fromMs + IST_OFFSET_MS);
      const candidates: number[] = [];
      for (const baseWall of [fromWall, deadlineWall]) {
        for (const addD of [0, 1]) {
          for (const hr of [11, 12, 14, 15, 16, 17]) {
            const c = makeIstSlotMs(baseWall, addD, hr, 0);
            const cDay = new Date(c + IST_OFFSET_MS).getUTCDay();
            if (cDay !== 0 && c >= minSendMs && c <= safeDeadlineMs) {
              candidates.push(c);
            }
          }
        }
      }
      if (
        safeDeadlineMs >= minSendMs &&
        isWithinWorkingHoursIst(safeDeadlineMs)
      ) {
        candidates.push(safeDeadlineMs);
      }
      if (candidates.length > 0) {
        // Prefer 11:00 AM IST slot inside window, else earliest valid working-hours slot >= 2h from now
        const pref11 = candidates.find(
          (c) => new Date(c + IST_OFFSET_MS).getUTCHours() === 11 && c >= fromMs + 2 * 3600 * 1000
        );
        candidates.sort((a, b) => b - a);
        snappedMs = pref11 ?? candidates[0];
        fitsIn24hWindow = true;
      } else {
        fitsIn24hWindow = false;
      }
    }
  }

  const slotDate = new Date(snappedMs);
  return {
    dueAtIso: slotDate.toISOString(),
    dueLabel: formatInTimeZone(slotDate, APP_TIMEZONE, "dd MMM, hh:mm a 'IST'"),
    fitsIn24hWindow,
  };
}
