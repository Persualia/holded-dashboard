import { checkAuth } from './_lib/auth.js';
import { holidaysFor } from './_lib/holidays.js';
import { toNodeHandler } from './_lib/node-adapter.js';

const HOLDED_URL = 'https://api.holded.com/api/v2/';
const TIMEZONE = 'Europe/Madrid';
const CACHE_TTL_MS = 60 * 1000;
const INACTIVE_AFTER_DAYS = 60;
const IGNORED_TIME_OFF = new Set(['rejected', 'declined', 'denied', 'cancelled', 'canceled']);

type Raw = Record<string, unknown>;

interface Entry {
  employeeId: string;
  start: string; // local wall-clock YYYY-MM-DDTHH:mm:ss
  end: string | null;
}

interface TimeOff {
  employeeId: string;
  start: string;
  end: string;
  type: string;
  pending: boolean;
}

interface AttendanceEmployee {
  id: string;
  name: string;
  /** Audited window: from the first clock-in read (before 1 January when they were
   *  already clocking in) to the termination date, or to the last clock-in if they
   *  stopped clocking long ago; open-ended otherwise. */
  from: string;
  to: string | null;
  active: boolean;
}

const localFmt = new Intl.DateTimeFormat('sv-SE', {
  timeZone: TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});
const toLocal = (d: Date) => localFmt.format(d).replace(' ', 'T');
const localIso = (value: string | null | undefined) => (value ? toLocal(new Date(value)) : null);
const daysBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86400000;

/** Every page of a Holded list, or until `done(page)` says the rest is not needed. */
async function holdedAll(
  path: string,
  params: Record<string, string> = {},
  done: (page: Raw[]) => boolean = () => false,
): Promise<Raw[]> {
  const key = process.env.HOLDED_API_KEY?.trim();
  if (!key) throw new Error('HOLDED_API_KEY env var not configured');
  const items: Raw[] = [];
  let cursor: string | null = null;
  for (;;) {
    const url = new URL(path, HOLDED_URL);
    for (const [k, v] of Object.entries({ ...params, limit: '100', ...(cursor ? { cursor } : {}) })) {
      url.searchParams.set(k, v);
    }
    const res = await fetch(url, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Holded ${path}: ${res.status}`);
    const page = (await res.json()) as { items: Raw[]; has_more?: boolean; cursor?: string };
    items.push(...page.items);
    if (!page.has_more || !page.cursor || done(page.items)) return items;
    cursor = page.cursor;
  }
}

async function build(year: number) {
  const today = toLocal(new Date()).slice(0, 10);
  // also read the whole previous year (1 Jan – 31 Dec): anyone clocking in then was
  // already there before this year, so their calendar starts on 1 January
  const cutoff = `${year - 1}-01-01`;
  const [rawEmployees, rawEntries, rawTimeOffs, holidays] = await Promise.all([
    holdedAll('employees'),
    // ignores date filters and always pages the full history, newest first:
    // stop once a page reaches back before the previous year
    holdedAll('employee-times', {}, (page) => {
      const oldest = page[page.length - 1]?.start_at;
      return typeof oldest === 'string' && localIso(oldest)! < cutoff;
    }),
    holdedAll('employees/time-offs', { start_date_from: `${year - 1}-01-01`, start_date_to: `${year}-12-31` }),
    holidaysFor(year),
  ]);

  const entries: Entry[] = rawEntries
    .map((e) => ({
      employeeId: String(e.employee_id),
      start: localIso(e.start_at as string)!,
      end: localIso(e.end_at as string | null),
    }))
    .sort((a, b) => a.start.localeCompare(b.start));

  const span = new Map<string, { first: string; last: string }>();
  for (const e of entries) {
    const day = e.start.slice(0, 10);
    const s = span.get(e.employeeId);
    if (s) s.last = day;
    else span.set(e.employeeId, { first: day, last: day });
  }

  const known = new Map(rawEmployees.map((e) => [String(e.id), e]));
  const employees: AttendanceEmployee[] = [];
  for (const [id, { first, last }] of span) {
    const raw = known.get(id);
    const name = String(raw?.name || raw?.full_name || id).trim();
    const terminated = typeof raw?.terminated === 'number' ? toLocal(new Date(raw.terminated * 1000)).slice(0, 10) : null;
    let to: string | null = null;
    if (terminated) to = terminated > last ? terminated : last;
    else if (daysBetween(last, today) > INACTIVE_AFTER_DAYS) to = last; // stopped clocking without a termination date
    const visible = first <= `${year}-12-31` && (to == null || to >= `${year}-01-01`);
    if (visible) employees.push({ id, name, from: first, to, active: to == null || to >= today });
  }
  employees.sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, 'es'));

  const timeOffs: TimeOff[] = rawTimeOffs
    .filter((t) => !IGNORED_TIME_OFF.has(String(t.status)))
    .map((t) => ({
      employeeId: String(t.employee_id),
      start: String(t.start_date),
      end: String(t.end_date || t.start_date),
      type: String(t.time_off_type_name || 'Ausencia').trim(),
      pending: t.status !== 'accepted',
    }));

  const ids = new Set(employees.map((e) => e.id));
  const inYear = (e: Entry) => e.start.startsWith(`${year}-`) && ids.has(e.employeeId);
  return {
    year,
    today,
    holidays,
    employees,
    entries: entries.filter(inYear),
    timeOffs: timeOffs.filter((t) => ids.has(t.employeeId) && t.end >= `${year}-01-01`),
  };
}

const cache = new Map<number, { at: number; data: Promise<Awaited<ReturnType<typeof build>>> }>();

/**
 * /api/attendance?year=YYYY — the year's clock-ins, time off and holidays,
 * read live from Holded. Any logged-in user. Cached per instance for a minute.
 */
async function handle(req: Request): Promise<Response> {
  const auth = checkAuth(req);
  if (auth instanceof Response) return auth;
  if (req.method !== 'GET') return new Response('Method not allowed', { status: 405 });

  const raw = new URL(req.url).searchParams.get('year') ?? '';
  if (!/^\d{4}$/.test(raw)) return new Response('Invalid year', { status: 400 });
  const year = Number(raw);

  let hit = cache.get(year);
  if (!hit || Date.now() - hit.at > CACHE_TTL_MS) {
    hit = { at: Date.now(), data: build(year) };
    cache.set(year, hit);
  }
  try {
    return Response.json(await hit.data, { headers: { 'cache-control': 'private, no-store' } });
  } catch (e) {
    cache.delete(year);
    return new Response((e as Error).message, { status: 502 });
  }
}

export default toNodeHandler(handle);
