import { notice, stops, tongguanWalk, trips } from './data/timetable.mjs';

export class QueryError extends Error {}

export const pageSize = 3;

export function shanghaiDate() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format();
}

export function defaultDate() {
  const today = shanghaiDate();
  return today >= notice.from && today <= notice.through ? today : notice.from;
}

const validTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const clock = (value) => {
  const time = Math.max(0, value);
  return `${String(Math.floor(time / 60)).padStart(2, '0')}:${String(time % 60).padStart(2, '0')}`;
};

function normalize(input) {
  const { from, to } = input;
  const date = input.date || defaultDate();
  const after = input.after || '00:00';
  const until = input.until || '';
  const deadline = input.deadline || '';
  const delay = Number(input.delay ?? 0);
  const maxMinutes = Number(input.maxMinutes ?? 0);
  const deadlineStrict = input.deadlineStrict === true || input.deadlineStrict === 'true';
  const keyword = String(input.keyword ?? '').trim();

  if (!Object.hasOwn(stops, from) || !Object.hasOwn(stops, to) || stops[from].campus === stops[to].campus) {
    throw new QueryError('请选择不同校区的上车站和下车站。');
  }
  const day = new Date(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== date) {
    throw new QueryError('请选择有效的乘车日期。');
  }
  if (date < notice.from || date > notice.through) {
    throw new QueryError(`本班表适用于 ${notice.from} 至 ${notice.through}，请选择范围内的日期。`);
  }
  if (!validTime.test(after) || (deadline && !validTime.test(deadline)) || (until && !validTime.test(until))) {
    throw new QueryError('时间请输入 24 小时制，例如 12:02。');
  }
  if (until && until < after) throw new QueryError('出发时段的结束时间应晚于或等于开始时间。');
  if (!Number.isInteger(delay) || delay < 0 || delay > 180) {
    throw new QueryError('对比延迟须为 0 至 180 分钟。');
  }
  if (!Number.isInteger(maxMinutes) || maxMinutes < 0 || maxMinutes > 1440) {
    throw new QueryError('行程时限须为 0 至 1440 分钟。');
  }
  if (keyword.length > 30) throw new QueryError('关键词最多 30 个字。');
  return { from, to, date, after, until, deadline, deadlineStrict, delay, maxMinutes, keyword };
}

function candidateTrips(filters, availableAt) {
  const walkBefore = filters.from === tongguanWalk.destination;
  const walkAfter = filters.to === tongguanWalk.destination;
  const from = walkBefore ? tongguanWalk.stop : filters.from;
  const to = walkAfter ? tongguanWalk.stop : filters.to;
  const walking = walkBefore || walkAfter ? { ...tongguanWalk, before: walkBefore } : null;
  return trips.flatMap((trip) => {
    const start = trip.calls.findIndex((call) => call.stop === from);
    const end = trip.calls.findIndex((call) => call.stop === to);
    if (start < 0 || end <= start) return [];

    const depart = trip.calls[start].time;
    const arrive = trip.calls[end].time;
    const walkStart = minutes(depart) - (walkBefore ? tongguanWalk.minutes : 0);
    const arrival = minutes(arrive) + (walkAfter ? tongguanWalk.minutes : 0);
    const waiting = walkStart - availableAt;
    if (waiting < 0) return [];

    const deadlineMet = !filters.deadline || (filters.deadlineStrict ? clock(arrival) < filters.deadline : clock(arrival) <= filters.deadline);
    const lastStart = filters.until ? Math.min(minutes(filters.until), walkStart) : availableAt;
    const durationMet = !filters.maxMinutes || arrival - lastStart <= filters.maxMinutes;
    return [{
      id: trip.id, vehicle: trip.vehicle, terminal: trip.terminal, depart, arrive, waiting,
      duration: minutes(arrive) - minutes(depart),
      leaveAt: clock(walkStart),
      arrivalAt: clock(arrival),
      totalMinutes: arrival - availableAt,
      walking,
      onTime: filters.deadline || filters.maxMinutes ? deadlineMet && durationMet : null,
      calls: trip.calls.slice(start, end + 1),
      unusual: trip.unusual,
    }];
  }).sort((first, second) => first.depart.localeCompare(second.depart));
}

export function planCampusTrip(input, requestedPage = 1) {
  const filters = normalize(input);
  const availableAt = minutes(filters.after);
  const firstScenario = candidateTrips(filters, availableAt);
  const query = filters.keyword.replace(/[\s·]/g, '').toUpperCase();
  const matching = query ? firstScenario.filter((trip) => {
    const fields = [trip.vehicle, trip.terminal, ...trip.calls.flatMap(({ stop, time }) => (
      [stops[stop].name, stops[stop].campus, time]
    ))];
    return fields.some((value) => value.replace(/\s+/g, '').includes(query));
  }) : firstScenario;
  const withinWindow = matching.filter((trip) => !filters.until || trip.leaveAt <= filters.until);
  const candidates = filters.deadline ? [...withinWindow].sort((first, second) => {
    if (first.onTime !== second.onTime) return Number(second.onTime) - Number(first.onTime);
    return first.onTime ? second.depart.localeCompare(first.depart) : first.depart.localeCompare(second.depart);
  }) : withinWindow;
  const total = candidates.length;
  const totalPages = Math.ceil(total / pageSize);
  const page = Math.min(Math.max(1, Math.trunc(Number(requestedPage)) || 1), totalPages || 1);
  const start = (page - 1) * pageSize;
  const delayedCandidates = filters.delay ? candidateTrips(filters, availableAt + filters.delay) : [];
  return {
    filters,
    items: candidates.slice(start, start + pageSize),
    pagination: { page, pageSize, total, totalPages },
    onTimeCount: candidates.filter((trip) => trip.onTime).length,
    comparison: filters.delay ? { delay: filters.delay, first: firstScenario[0] ?? null, delayed: delayedCandidates[0] ?? null } : null,
    answer: answerTrip(filters, candidates, matching),
  };
}

function describeTrip(trip) {
  const from = stops[trip.calls[0].stop].name;
  const to = stops[trip.calls.at(-1).stop].name;
  const bus = `${from} ${trip.depart} 上车，${trip.arrive} 到${to}。`;
  if (!trip.walking) return bus;
  const walk = `步行约 ${trip.walking.distance} 米（约 ${trip.walking.minutes} 分钟）`;
  if (trip.walking.before) return `${trip.leaveAt} 从通灌南门${walk}到西门乘车。${bus}`;
  return `${bus}下车后${walk}到通灌南门，预计 ${trip.arrivalAt} 到。`;
}

function answerTrip(filters, candidates, matching) {
  const { after, until, deadline, maxMinutes } = filters;
  if (!candidates.length) {
    const next = until ? matching.find((trip) => trip.leaveAt > until) : null;
    if (!next) return { title: '没有符合条件的班车', details: ['可尝试调整上车时间或选择其他上车站。'] };

    const details = [`下一班是 ${next.vehicle}。${describeTrip(next)}`];
    if (maxMinutes) {
      const earliest = Math.max(minutes(after), minutes(next.arrivalAt) - maxMinutes);
      const canWait = earliest <= minutes(until) && (!deadline || (filters.deadlineStrict ? next.arrivalAt < deadline : next.arrivalAt <= deadline));
      details.push(canWait
        ? `如果这段时间指开始候车，${clock(earliest)}–${until} 到起点，按班表可在 ${maxMinutes} 分钟内到达。从 ${after} 算起则需 ${next.totalMinutes} 分钟。`
        : `即使在 ${until} 开始候车，乘这班车也无法同时满足你的到达限制。`);
    }
    return { title: `${after}–${until} 没有班车发车`, details, trip: next };
  }

  const feasible = candidates.find((trip) => trip.onTime !== false);
  const best = feasible ?? [...candidates].sort((first, second) => first.arrivalAt.localeCompare(second.arrivalAt))[0];
  const title = feasible
    ? `${deadline ? '最晚可搭' : '建议搭乘'} ${best.vehicle}`
    : deadline ? `班车无法在 ${deadline} ${filters.deadlineStrict ? '前' : '或之前'}到达` : `班车无法在 ${maxMinutes} 分钟内到达`;
  const details = [describeTrip(best)];
  if (feasible && deadline) {
    const before = best.walking?.before ? best.leaveAt : best.depart;
    details.push(`建议 ${clock(minutes(before) - 5)} 前到${stops[filters.from].name}，预留 5 分钟。`);
  } else if (maxMinutes && after !== '00:00') {
    details.push(`从 ${after} 开始计时，含候车共约 ${best.totalMinutes} 分钟。`);
  }
  return { title, details, trip: best };
}
