/**
 * Classifies every day of an employee, with the same rules as the `holded`
 * timesheet audit (backend/src/timesheet/domain/audit.py).
 */

export interface AttendanceHoliday {
  day: string;
  name: string;
  convention: boolean;
}

export interface AttendanceEmployee {
  id: string;
  name: string;
  from: string;
  to: string | null;
  active: boolean;
}

export interface AttendanceEntry {
  employeeId: string;
  start: string;
  end: string | null;
}

export interface AttendanceTimeOff {
  employeeId: string;
  start: string;
  end: string;
  type: string;
  pending: boolean;
}

export interface AttendanceData {
  year: number;
  today: string;
  holidays: AttendanceHoliday[];
  employees: AttendanceEmployee[];
  entries: AttendanceEntry[];
  timeOffs: AttendanceTimeOff[];
}

export type DayState = 'ok' | 'holiday' | 'time_off' | 'sick' | 'missing' | 'worked_off' | 'anomaly' | 'pending';

export type Issue =
  | 'missing'
  | 'worked_holiday'
  | 'worked_weekend'
  | 'worked_time_off'
  | 'too_short'
  | 'too_long'
  | 'overlap'
  | 'open';

export interface AttendanceDay {
  day: string;
  state: DayState;
  label: string | null;
  pending: boolean;
  minutes: number;
  entries: AttendanceEntry[];
  issues: Issue[];
}

export const STATE_LABEL: Record<DayState, string> = {
  ok: 'Correcto',
  holiday: 'Festivo',
  time_off: 'Ausencia pedida',
  sick: 'Baja u hospitalización',
  missing: 'Sin fichar',
  worked_off: 'Trabajado en festivo o ausencia',
  anomaly: 'Fichaje anómalo',
  pending: 'Por venir',
};

export const STATE_COLOR: Record<DayState, string> = {
  ok: 'var(--st-ok)',
  holiday: 'var(--st-holiday)',
  time_off: 'var(--st-off)',
  sick: 'var(--st-sick)',
  missing: 'var(--st-bad)',
  worked_off: 'var(--st-warn)',
  anomaly: 'var(--st-bad)',
  pending: 'var(--st-future)',
};

export const ISSUE_LABEL: Record<Issue, string> = {
  missing: 'Sin fichar',
  worked_holiday: 'Trabajado en festivo',
  worked_weekend: 'Trabajado en fin de semana',
  worked_time_off: 'Trabajado en ausencia pedida',
  too_short: 'Jornada muy corta',
  too_long: 'Jornada muy larga',
  overlap: 'Fichajes solapados',
  open: 'Sin hora de salida',
};

const SHORT_MINUTES = 300;
const LONG_MINUTES = 600;
const WORKED_OFF: Issue[] = ['worked_holiday', 'worked_weekend', 'worked_time_off'];

/** Sick leave ("Baixa mèdica (IT)") and leave for a relative's hospitalisation
 *  ("Permís per hospitalització o malaltia greu de familiar") share a colour. */
export const isSickLeave = (type: string) => /\bbaix|\bbaja\b|hospitali/i.test(type);

const minutesBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 60000;

export function addDaysIso(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** ISO weekday, 1 = Monday … 7 = Sunday. */
export const isoWeekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay() || 7;

function overlaps(entries: AttendanceEntry[]): boolean {
  const closed = entries.filter((e) => e.end).sort((a, b) => a.start.localeCompare(b.start));
  return closed.some((e, i) => i > 0 && e.start < closed[i - 1].end!);
}

/** One day per date of the year inside the employee's audited window. */
export function auditYear(data: AttendanceData, employee: AttendanceEmployee): Map<string, AttendanceDay> {
  const { year, today } = data;
  const holidays = new Map(data.holidays.map((h) => [h.day, h]));

  const byDay = new Map<string, AttendanceEntry[]>();
  for (const e of data.entries) {
    if (e.employeeId !== employee.id) continue;
    const day = e.start.slice(0, 10);
    byDay.set(day, [...(byDay.get(day) ?? []), e]);
  }

  const off = new Map<string, AttendanceTimeOff>();
  for (const t of data.timeOffs) {
    if (t.employeeId !== employee.id) continue;
    for (let d = t.start; d <= t.end; d = addDaysIso(d, 1)) {
      // an accepted absence wins over a pending one on the same date
      if (!off.has(d) || off.get(d)!.pending) off.set(d, t);
    }
  }

  const first = employee.from > `${year}-01-01` ? employee.from : `${year}-01-01`;
  const last = employee.to && employee.to < `${year}-12-31` ? employee.to : `${year}-12-31`;
  const days = new Map<string, AttendanceDay>();
  for (let day = first; day <= last; day = addDaysIso(day, 1)) {
    const entries = byDay.get(day) ?? [];
    const holiday = holidays.get(day);
    const weekend = isoWeekday(day) >= 6;
    const timeOff = off.get(day);
    const kind = holiday ? 'holiday' : weekend ? 'weekend' : timeOff ? 'time_off' : 'workday';
    const minutes = entries.reduce((sum, e) => sum + (e.end ? minutesBetween(e.start, e.end) : 0), 0);

    const issues: Issue[] = [];
    if (entries.length) {
      if (kind === 'holiday') issues.push('worked_holiday');
      else if (kind === 'weekend') issues.push('worked_weekend');
      else if (kind === 'time_off') issues.push('worked_time_off');
      const open = entries.some((e) => !e.end);
      if (open && day < today) issues.push('open');
      if (overlaps(entries)) issues.push('overlap');
      if (minutes > LONG_MINUTES) issues.push('too_long');
      else if (kind === 'workday' && !open && minutes < SHORT_MINUTES) issues.push('too_short');
    } else if (kind === 'workday' && day < today) {
      issues.push('missing');
    }

    if (weekend && !entries.length) continue; // weekends only show when someone clocked in

    let state: DayState;
    if (issues.includes('missing')) state = 'missing';
    else if (issues.some((i) => WORKED_OFF.includes(i))) state = 'worked_off';
    else if (issues.length) state = 'anomaly';
    else if (kind === 'holiday') state = 'holiday';
    else if (kind === 'time_off') state = isSickLeave(timeOff!.type) ? 'sick' : 'time_off';
    else state = minutes ? 'ok' : 'pending';

    days.set(day, {
      day,
      state,
      label: holiday?.name ?? (kind === 'time_off' ? timeOff!.type : null),
      pending: kind === 'time_off' && timeOff!.pending,
      minutes,
      entries: [...entries].sort((a, b) => a.start.localeCompare(b.start)),
      issues,
    });
  }
  return days;
}
