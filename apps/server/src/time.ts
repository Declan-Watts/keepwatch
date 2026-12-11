export const MINUTE = 60;
export const HOUR = 3600;
export const DAY = 86400;
export const epoch = (date: Date) => Math.floor(date.getTime() / 1000);
export const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
export const bucket = (seconds: number, step: number) => Math.floor(seconds / step) * step;

export function calendarDay(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function recentDays(date: Date, timeZone: string, count: number): string[] {
  const today = Date.parse(calendarDay(date, timeZone)) / 1000;
  return Array.from({ length: count }, (_, i) => iso(today - DAY * (count - 1 - i)).slice(0, 10));
}
