export const APP_TIMEZONE = "Asia/Kolkata";

// IST is fixed UTC+05:30 (19,800,000 ms) with zero Daylight Saving Time transitions.
const IST_OFFSET_MS = 19_800_000;
const ONE_DAY_MS = 86_400_000;

const MONTHS_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function toValidDate(
  date: string | number | Date | null | undefined
): Date | null {
  if (date === null || date === undefined || date === "") return null;
  const d =
    typeof date === "string" || typeof date === "number"
      ? new Date(date)
      : date;
  return Number.isNaN(d.getTime()) ? null : d;
}

function getShiftedIstDate(ms: number): Date {
  return new Date(ms + IST_OFFSET_MS);
}

function formatShiftedTime(s: Date): string {
  const h24 = s.getUTCHours();
  const m = s.getUTCMinutes();
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const ampm = h24 < 12 ? "AM" : "PM";
  return `${pad2(h12)}:${pad2(m)} ${ampm}`;
}

function formatShiftedDateShort(s: Date): string {
  const day = pad2(s.getUTCDate());
  const mon = MONTHS_SHORT[s.getUTCMonth()];
  return `${day} ${mon}`;
}

function formatShiftedDateFull(s: Date): string {
  return `${formatShiftedDateShort(s)} ${s.getUTCFullYear()}`;
}

function formatShiftedDateKey(s: Date): string {
  return `${s.getUTCFullYear()}-${pad2(s.getUTCMonth() + 1)}-${pad2(s.getUTCDate())}`;
}

export function formatTimeIst(
  date: string | number | Date | null | undefined
): string {
  const d = toValidDate(date);
  if (!d) return "";
  return formatShiftedTime(getShiftedIstDate(d.getTime()));
}

export function formatDateIst(
  date: string | number | Date | null | undefined
): string {
  const d = toValidDate(date);
  if (!d) return "";
  return formatShiftedDateFull(getShiftedIstDate(d.getTime()));
}

export function formatDateShortIst(
  date: string | number | Date | null | undefined
): string {
  const d = toValidDate(date);
  if (!d) return "";
  return formatShiftedDateShort(getShiftedIstDate(d.getTime()));
}

export function formatDateTimeIst(
  date: string | number | Date | null | undefined
): string {
  const d = toValidDate(date);
  if (!d) return "";
  const s = getShiftedIstDate(d.getTime());
  return `${formatShiftedDateFull(s)}, ${formatShiftedTime(s)}`;
}

export function formatDateTimeShortIst(
  date: string | number | Date | null | undefined
): string {
  const d = toValidDate(date);
  if (!d) return "";
  const s = getShiftedIstDate(d.getTime());
  return `${formatShiftedDateShort(s)}, ${formatShiftedTime(s)}`;
}

export function getIstDateKey(
  date: string | number | Date | null | undefined
): string {
  const d = toValidDate(date);
  if (!d) return "";
  return formatShiftedDateKey(getShiftedIstDate(d.getTime()));
}

function getReferenceIstDateKeys(serverNowMs?: number): {
  todayKey: string;
  yesterdayKey: string;
  currentYear: string;
} {
  const nowMs =
    typeof serverNowMs === "number" && !Number.isNaN(serverNowMs)
      ? serverNowMs
      : Date.now();
  const todayShifted = getShiftedIstDate(nowMs);
  const yesterdayShifted = getShiftedIstDate(nowMs - ONE_DAY_MS);
  const todayKey = formatShiftedDateKey(todayShifted);
  return {
    todayKey,
    yesterdayKey: formatShiftedDateKey(yesterdayShifted),
    currentYear: String(todayShifted.getUTCFullYear()),
  };
}

export function formatChatDateDividerIst(
  date: string | number | Date | null | undefined,
  serverNowMs?: number
): string {
  const d = toValidDate(date);
  if (!d) return "";
  const s = getShiftedIstDate(d.getTime());
  const targetDateKey = formatShiftedDateKey(s);
  const { todayKey, yesterdayKey } = getReferenceIstDateKeys(serverNowMs);
  if (targetDateKey === todayKey) return "Today";
  if (targetDateKey === yesterdayKey) return "Yesterday";
  return formatShiftedDateFull(s);
}

export function formatThreadTimeIst(
  date: string | number | Date | null | undefined,
  serverNowMs?: number
): string {
  const d = toValidDate(date);
  if (!d) return "";
  const s = getShiftedIstDate(d.getTime());
  const targetDateKey = formatShiftedDateKey(s);
  const { todayKey, yesterdayKey, currentYear } =
    getReferenceIstDateKeys(serverNowMs);
  if (targetDateKey === todayKey) {
    return formatShiftedTime(s);
  }
  if (targetDateKey === yesterdayKey) {
    return "Yesterday";
  }
  if (String(s.getUTCFullYear()) === currentYear) {
    return formatShiftedDateShort(s);
  }
  return formatShiftedDateFull(s);
}

const LOCAL_ISO_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?)?$/;

export function parseLocalIstToUtcIso(
  dateTimeLocalStr: string | null | undefined
): string | null {
  if (!dateTimeLocalStr || typeof dateTimeLocalStr !== "string") return null;
  const clean = dateTimeLocalStr.trim();
  if (!clean) return null;
  try {
    const m = LOCAL_ISO_RE.exec(clean);
    if (m) {
      const year = Number(m[1]);
      const month = Number(m[2]);
      const day = Number(m[3]);
      const hour = m[4] !== undefined ? Number(m[4]) : 0;
      const minute = m[5] !== undefined ? Number(m[5]) : 0;
      const second = m[6] !== undefined ? Number(m[6]) : 0;
      const ms = m[7] !== undefined ? Number(m[7].padEnd(3, "0")) : 0;
      if (
        month < 1 ||
        month > 12 ||
        day < 1 ||
        day > 31 ||
        hour > 23 ||
        minute > 59 ||
        second > 59
      ) {
        return null;
      }
      const istWallAsUtc = Date.UTC(
        year,
        month - 1,
        day,
        hour,
        minute,
        second,
        ms
      );
      const check = new Date(istWallAsUtc);
      if (
        Number.isNaN(istWallAsUtc) ||
        check.getUTCFullYear() !== year ||
        check.getUTCMonth() !== month - 1 ||
        check.getUTCDate() !== day
      ) {
        return null;
      }
      return new Date(istWallAsUtc - IST_OFFSET_MS).toISOString();
    }
    if (/^\d{4}-\d{2}-\d{2}[T ].*(Z|[+-]\d{2}:?\d{2})$/i.test(clean)) {
      const d = new Date(clean);
      return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
    return null;
  } catch {
    return null;
  }
}

export function getZonedIstNow(): {
  dateKey: string;
  hour: number;
  minute: number;
} {
  const s = getShiftedIstDate(Date.now());
  return {
    dateKey: formatShiftedDateKey(s),
    hour: s.getUTCHours(),
    minute: s.getUTCMinutes(),
  };
}
