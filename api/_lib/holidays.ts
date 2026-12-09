/**
 * Barcelona working calendar, mirroring the `holded` timesheet project:
 *   1. the city's open-data ICS (official days for the years it publishes),
 *   2. otherwise Catalonia's calendar plus Barcelona's two local holidays,
 *   3. plus the advertising collective agreement days (BOE-A-2016-1290, art. 23).
 */

export interface Holiday {
  day: string; // YYYY-MM-DD
  name: string;
  convention: boolean; // granted by the collective agreement, not the official calendar
}

const ICS_URL =
  'https://opendata-ajuntament.barcelona.cat/data/dataset/bef03e00-942b-443d-b2e6-' +
  'd060f5b03cc3/resource/a012bbcd-e88a-4415-8981-48267a55b4a2/download';
const ICS_MAX_AGE_MS = 24 * 3600 * 1000;
const FRIDAY = 5; // Date#getUTCDay

let icsCache: { at: number; days: Map<string, string> } | null = null;

const isoUTC = (d: Date) => d.toISOString().slice(0, 10);
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86400000);

export function parseIcs(ics: string): Map<string, string> {
  const days = new Map<string, string>();
  for (const event of ics.split('BEGIN:VEVENT').slice(1)) {
    const start = /^DTSTART[^:]*:(\d{4})(\d{2})(\d{2})/m.exec(event);
    if (!start) continue;
    const finish = /^DTEND[^:]*:(\d{4})(\d{2})(\d{2})/m.exec(event);
    const name = /^SUMMARY:(.*)$/m.exec(event)?.[1].trim() || 'Festivo';
    let day = utc(+start[1], +start[2], +start[3]);
    const until = finish ? utc(+finish[1], +finish[2], +finish[3]) : addDays(day, 1);
    for (; day < until; day = addDays(day, 1)) days.set(isoUTC(day), name); // DTEND is exclusive
  }
  return days;
}

/** Official days from the city's open data, cached for a day. Empty if unreachable. */
async function cityHolidays(): Promise<Map<string, string>> {
  if (icsCache && Date.now() - icsCache.at < ICS_MAX_AGE_MS) return icsCache.days;
  try {
    // the open-data portal answers 502 to some default user agents
    const res = await fetch(ICS_URL, { headers: { 'User-Agent': 'curl/8' }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(String(res.status));
    icsCache = { at: Date.now(), days: parseIcs(await res.text()) };
  } catch {
    if (!icsCache) return new Map();
  }
  return icsCache.days;
}

/** Western Easter Sunday (anonymous Gregorian algorithm). */
function easter(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return utc(year, month, day);
}

/** Catalonia's calendar plus Barcelona's local days, for years the city has not published. */
export function fallbackHolidays(year: number): Map<string, string> {
  const e = easter(year);
  const fixed: [number, number, string][] = [
    [1, 1, 'Año Nuevo'],
    [1, 6, 'Reyes'],
    [5, 1, 'Fiesta del Trabajo'],
    [6, 24, 'Sant Joan'],
    [8, 15, 'Asunción'],
    [9, 11, 'Diada de Catalunya'],
    [9, 24, 'La Mercè'],
    [10, 12, 'Fiesta Nacional'],
    [11, 1, 'Todos los Santos'],
    [12, 6, 'Día de la Constitución'],
    [12, 8, 'Inmaculada Concepción'],
    [12, 25, 'Navidad'],
    [12, 26, 'Sant Esteve'],
  ];
  const days = new Map<string, string>(fixed.map(([m, d, n]) => [isoUTC(utc(year, m, d)), n]));
  days.set(isoUTC(addDays(e, -2)), 'Viernes Santo');
  days.set(isoUTC(addDays(e, 1)), 'Lunes de Pascua');
  days.set(isoUTC(addDays(e, 50)), 'Lunes de Pascua Granada');
  return days;
}

/** 25 January, or the first Friday after it; pushed a week on if that Friday is already a holiday. */
export function advertisingDay(year: number, official: Set<string>): string {
  let day = utc(year, 1, 25);
  day = addDays(day, (FRIDAY - day.getUTCDay() + 7) % 7);
  while (official.has(isoUTC(day))) day = addDays(day, 7);
  return isoUTC(day);
}

export async function holidaysFor(year: number): Promise<Holiday[]> {
  const city = await cityHolidays();
  const prefix = `${year}-`;
  let official = new Map([...city].filter(([d]) => d.startsWith(prefix)));
  if (official.size === 0) official = fallbackHolidays(year);

  const result = new Map<string, Holiday>();
  for (const [day, name] of official) result.set(day, { day, name, convention: false });
  const convention: Holiday[] = [
    { day: advertisingDay(year, new Set(official.keys())), name: 'Día de la Publicidad', convention: true },
    { day: `${year}-12-24`, name: 'Nochebuena (permiso de convenio)', convention: true },
    { day: `${year}-12-31`, name: 'Nochevieja (permiso de convenio)', convention: true },
  ];
  for (const h of convention) if (!result.has(h.day)) result.set(h.day, h);
  return [...result.values()].sort((a, b) => a.day.localeCompare(b.day));
}
