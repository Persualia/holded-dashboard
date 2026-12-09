import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useViewYear } from '@/context/ViewYearProvider';
import {
  addDaysIso,
  auditYear,
  isoWeekday,
  ISSUE_LABEL,
  STATE_COLOR,
  STATE_LABEL,
  type AttendanceData,
  type AttendanceDay,
  type DayState,
} from '@/lib/attendance';
import { authFetch } from '@/lib/auth';

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const WEEKDAYS = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
const LEGEND: DayState[] = ['ok', 'holiday', 'time_off', 'sick', 'missing', 'worked_off', 'anomaly', 'pending'];
const CELL = 15;
const GAP = 2;
const NAME_W = 96;

const hm = (minutes: number) => `${Math.floor(minutes / 60)}:${String(Math.round(minutes % 60)).padStart(2, '0')}`;
const time = (dateTime: string) => dateTime.slice(11, 16);
const dayLabel = (day: string) =>
  `${WEEKDAYS[isoWeekday(day) - 1]} ${Number(day.slice(8))} ${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;

function useAttendance(year: number) {
  const [data, setData] = useState<AttendanceData | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError(null);
    authFetch(`/api/attendance?year=${year}`)
      .then(async (res) => {
        if (!res.ok) throw new Error((await res.text()) || `HTTP ${res.status}`);
        return (await res.json()) as AttendanceData;
      })
      .then((d) => !cancelled && setData(d))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [year]);
  return { data, error };
}

function Swatch({ state }: { state: DayState }) {
  return (
    <span
      className="inline-block h-3 w-3 rounded-[3px]"
      style={
        state === 'missing'
          ? { border: '1.5px dashed var(--st-bad)' }
          : state === 'pending'
            ? { background: STATE_COLOR[state], border: '1px solid var(--st-grid)' }
            : { background: STATE_COLOR[state] }
      }
    />
  );
}

function DayTip({ name, day }: { name: string; day: AttendanceDay }) {
  return (
    <div className="space-y-0.5">
      <div className="font-medium">{dayLabel(day.day)}</div>
      <div>
        {name} · {day.label ?? STATE_LABEL[day.state]}
        {day.pending ? ' (pendiente de aprobar)' : ''}
      </div>
      {day.entries.length > 0 && (
        <div className="tabular-nums">
          {day.entries.map((e) => `${time(e.start)}–${e.end ? time(e.end) : '…'}`).join(' · ')}
          {day.minutes > 0 && <> ({hm(day.minutes)} h)</>}
        </div>
      )}
      {day.issues
        .filter((i) => i !== 'missing')
        .map((issue) => (
          <div key={issue}>⚠ {ISSUE_LABEL[issue]}</div>
        ))}
    </div>
  );
}

/** One band per employee, one cell per day: attendance for the whole year at a glance. */
function YearCalendar({ data }: { data: AttendanceData }) {
  const [tip, setTip] = useState<{ x: number; y: number; content: ReactNode } | null>(null);
  const { year } = data;

  const weeks = useMemo(() => {
    const jan1 = `${year}-01-01`;
    const result: string[][] = [];
    for (let monday = addDaysIso(jan1, 1 - isoWeekday(jan1)); monday <= `${year}-12-31`; monday = addDaysIso(monday, 7)) {
      result.push(Array.from({ length: 7 }, (_, i) => addDaysIso(monday, i)));
    }
    return result;
  }, [year]);

  const months = weeks.map((week, i) => {
    const firstOfMonth = week.find((d) => d.endsWith('-01') && d.startsWith(`${year}-`));
    return firstOfMonth ? { i, label: MONTHS[Number(firstOfMonth.slice(5, 7)) - 1] } : null;
  });

  const rows = useMemo(
    () => data.employees.map((employee) => ({ employee, days: auditYear(data, employee) })),
    [data],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
        {LEGEND.map((state) => (
          <span key={state} className="inline-flex items-center gap-1.5">
            <Swatch state={state} /> {STATE_LABEL[state]}
          </span>
        ))}
      </div>
      {rows.length === 0 ? (
        <p className="py-6 text-sm text-muted-foreground">No hay fichajes en {year}.</p>
      ) : (
        <div className="overflow-x-auto pb-1">
          <div style={{ width: weeks.length * (CELL + GAP) + NAME_W }}>
            <div className="relative h-4 text-[10px] text-muted-foreground" style={{ marginLeft: NAME_W }}>
              {months.map(
                (m) =>
                  m && (
                    <span key={m.i} className="absolute" style={{ left: m.i * (CELL + GAP) }}>
                      {m.label}
                    </span>
                  ),
              )}
            </div>
            {rows.map(({ employee, days }) => (
              <div key={employee.id} className="mb-5 flex items-center">
                <span
                  className={`shrink-0 truncate pr-2 text-sm ${employee.active ? '' : 'text-muted-foreground'}`}
                  style={{ width: NAME_W }}
                  title={employee.name}
                >
                  {employee.name}
                </span>
                <div className="flex" style={{ gap: GAP }}>
                  {weeks.map((week) => (
                    <div key={week[0]} className="flex flex-col" style={{ gap: GAP }}>
                      {week.map((date) => {
                        const day = days.get(date);
                        if (!day) return <span key={date} style={{ width: CELL, height: CELL }} />;
                        const { state } = day;
                        return (
                          <span
                            key={date}
                            role="img"
                            aria-label={`${employee.name}, ${date}: ${day.label ?? STATE_LABEL[state]}`}
                            className="rounded-[3px] hover:outline hover:outline-2 hover:outline-offset-1 hover:outline-foreground"
                            style={{
                              width: CELL,
                              height: CELL,
                              background: state === 'missing' ? 'transparent' : STATE_COLOR[state],
                              border:
                                state === 'missing'
                                  ? '1.5px dashed var(--st-bad)'
                                  : state === 'pending'
                                    ? '1px solid var(--st-grid)'
                                    : undefined,
                              opacity: day.pending ? 0.55 : 1,
                            }}
                            onMouseEnter={(e) => {
                              const r = e.currentTarget.getBoundingClientRect();
                              setTip({ x: r.left + r.width / 2, y: r.top, content: <DayTip name={employee.name} day={day} /> });
                            }}
                            onMouseLeave={() => setTip(null)}
                          />
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        Cada columna es una semana (lunes arriba). Los fines de semana solo aparecen si hay fichaje. Las ausencias
        pendientes de aprobar salen atenuadas.
      </p>
      {tip && (
        <div
          className="pointer-events-none fixed z-50 -translate-x-1/2 -translate-y-full rounded-md bg-foreground px-3 py-1.5 text-xs text-background shadow-md"
          style={{ left: tip.x, top: tip.y - 6 }}
        >
          {tip.content}
        </div>
      )}
    </div>
  );
}

export function AttendanceView() {
  const { year } = useViewYear();
  const { data, error } = useAttendance(year);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">Calendario {year}</CardTitle>
        <CardDescription>El estado de cada día de cada empleado, leído de Holded.</CardDescription>
      </CardHeader>
      <CardContent>
        {error ? (
          <p className="text-sm text-destructive">No se ha podido leer la asistencia de Holded: {error}</p>
        ) : !data ? (
          <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Leyendo fichajes de Holded…
          </div>
        ) : (
          <YearCalendar data={data} />
        )}
      </CardContent>
    </Card>
  );
}
