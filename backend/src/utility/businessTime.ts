// The shop operates in Bangladesh (UTC+6, no daylight saving). Timestamps are
// stored in UTC, so "today", "this month" and per-day buckets must be computed
// in Dhaka time; otherwise orders placed between 00:00 and 06:00 local time
// are counted on the previous day.
export const BUSINESS_UTC_OFFSET_HOURS = 6;
const offsetMs = BUSINESS_UTC_OFFSET_HOURS * 60 * 60 * 1000;
const dayMs = 24 * 60 * 60 * 1000;

// Shift a UTC instant so its UTC fields read as Dhaka wall-clock fields.
const toLocal = (date: Date) => new Date(date.getTime() + offsetMs);
const fromLocal = (date: Date) => new Date(date.getTime() - offsetMs);

export const startOfBusinessDay = (date: Date = new Date()) => {
    const local = toLocal(date);
    return fromLocal(new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate())));
};

export const startOfBusinessMonth = (date: Date = new Date()) => {
    const local = toLocal(date);
    return fromLocal(new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1)));
};

export const addDays = (date: Date, days: number) => new Date(date.getTime() + days * dayMs);

// "YYYY-MM-DD" in Dhaka time.
export const businessDateKey = (date: Date) => toLocal(date).toISOString().slice(0, 10);

// "YYYY-MM" in Dhaka time.
export const businessMonthKey = (date: Date) => toLocal(date).toISOString().slice(0, 7);

// A "YYYY-MM-DD" string from a date picker means that whole Dhaka day.
const parseBusinessDate = (value: string) => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) {
        const parsed = new Date(value);
        return Number.isNaN(parsed.getTime()) ? undefined : parsed;
    }

    return fromLocal(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))));
};

// Inclusive date-picker range → half-open [gte, lt) instant range. endDate
// "2026-11-29" includes all of the 29th (before, `lte` midnight dropped it).
export const buildBusinessDateRange = (startDate?: string | Date, endDate?: string | Date) => {
    const toDate = (value: string | Date) => value instanceof Date ? value : parseBusinessDate(value);
    const start = typeof startDate === "undefined" ? undefined : toDate(startDate);
    const end = typeof endDate === "undefined" ? undefined : toDate(endDate);

    const range: { gte?: Date; lt?: Date } = {};
    if (start) {
        range.gte = startOfBusinessDay(start);
    }
    if (end) {
        range.lt = addDays(startOfBusinessDay(end), 1);
    }

    return range;
};
