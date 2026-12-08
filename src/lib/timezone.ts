export const APP_TIMEZONE = 'Africa/Lusaka';
export const APP_TIMEZONE_ABBR = 'CAT';
export const APP_TIMEZONE_LABEL = 'Zambia · CAT (UTC+2)';

export function getZambiaDateParts(timestamp: number): {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number; // 0-23
  minute: number;
  second: number;
} {
  const d = new Date(timestamp);
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: APP_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });

  const parts = formatter.formatToParts(d);
  const lookup: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      lookup[part.type] = part.value;
    }
  }

  return {
    year: Number(lookup.year),
    month: Number(lookup.month),
    day: Number(lookup.day),
    hour: Number(lookup.hour) % 24,
    minute: Number(lookup.minute),
    second: Number(lookup.second),
  };
}

export function toZambiaDateKey(timestamp: number): string {
  const { year, month, day } = getZambiaDateParts(timestamp);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function getCurrentZambiaMonthYear(nowMs: number = Date.now()): {
  year: number;
  month: number; // 0-11
} {
  const parts = getZambiaDateParts(nowMs);
  return {
    year: parts.year,
    month: parts.month - 1,
  };
}

export function formatZambiaTime(
  timestamp: number,
  options: { includeSeconds?: boolean; includeZone?: boolean } = {}
): string {
  const { includeSeconds = true, includeZone = true } = options;
  const formatted = new Date(timestamp).toLocaleTimeString('en-US', {
    timeZone: APP_TIMEZONE,
    hour: 'numeric',
    minute: '2-digit',
    ...(includeSeconds ? { second: '2-digit' } : {}),
  });
  return includeZone ? `${formatted} ${APP_TIMEZONE_ABBR}` : formatted;
}

export function formatZambiaDateTime(
  timestamp: number,
  options: { includeSeconds?: boolean; includeZone?: boolean } = {}
): string {
  const { includeSeconds = true, includeZone = true } = options;
  const formatted = new Date(timestamp).toLocaleString('en-US', {
    timeZone: APP_TIMEZONE,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(includeSeconds ? { second: '2-digit' } : {}),
  });
  return includeZone ? `${formatted} ${APP_TIMEZONE_ABBR}` : formatted;
}

export function formatZambiaShortTimestamp(timestamp: number): string {
  const formatted = new Date(timestamp).toLocaleString('en-US', {
    timeZone: APP_TIMEZONE,
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  return `${formatted} ${APP_TIMEZONE_ABBR}`;
}

export function formatZambiaDateHeader(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString('en-US', {
    timeZone: APP_TIMEZONE,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function formatZambiaShortDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString('en-US', {
    timeZone: APP_TIMEZONE,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function formatZambiaMonthYear(year: number, monthZeroIndexed: number): string {
  const midMonthUtc = Date.UTC(year, monthZeroIndexed, 15, 12, 0, 0);
  return new Date(midMonthUtc).toLocaleDateString('en-US', {
    timeZone: APP_TIMEZONE,
    month: 'long',
    year: 'numeric',
  });
}
