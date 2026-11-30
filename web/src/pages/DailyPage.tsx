import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { useStore } from "../store";
import { localDate, localTime, shiftDate } from "../query";
import { Icon } from "../components/Icon";

/**
 * /today makes (or opens) today's daily note. /daily/<date> opens that day's note,
 * or offers to make it.
 */
export function DailyPage() {
  const { date: param } = useParams();
  const nav = useNavigate();
  const { toast, refresh } = useStore();
  const today = localDate();
  const date = param && /^\d{4}-\d{2}-\d{2}$/.test(param) ? param : today;
  const [missing, setMissing] = useState(false);

  const make = async () => {
    try {
      const r = await api.daily(date, date === today ? localTime() : undefined);
      if (r.created) refresh();
      nav(`/n/${r.note.id}`, { replace: true });
    } catch (e) { toast((e as Error).message); }
  };

  useEffect(() => {
    setMissing(false);
    if (date === today) { void make(); return; }
    api.findDaily(date)
      .then((r) => (r.note ? nav(`/n/${r.note.id}`, { replace: true }) : setMissing(true)))
      .catch((e) => toast((e as Error).message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date]);

  const label = new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  return (
    <div className="page">
      <div className="page-head"><h1>{label}</h1></div>
      <DayNav date={date} />
      {missing ? (
        <div className="daily-empty">
          <p className="muted">There's no daily note for this day yet.</p>
          <button className="btn primary" onClick={make}><Icon name="plus" size={15} /> Make it</button>
        </div>
      ) : <p className="muted">Opening…</p>}
    </div>
  );
}

/** Previous day · Today · Next day, for daily notes. */
export function DayNav({ date }: { date: string }) {
  const today = localDate();
  return (
    <nav className="day-nav" aria-label="Days">
      <Link className="btn small" to={`/daily/${shiftDate(date, -1)}`}>← {shiftDate(date, -1)}</Link>
      <span className="grow" />
      {date !== today && <Link className="btn small" to="/today"><Icon name="calendar" size={14} /> Today</Link>}
      <span className="grow" />
      <Link className="btn small" to={`/daily/${shiftDate(date, 1)}`}>{shiftDate(date, 1)} →</Link>
    </nav>
  );
}
