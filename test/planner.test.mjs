import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planCampusTrip } from '../planner.mjs';
import { parseLocally, parseWithDeepSeek, resolveApiKey } from '../assistant.mjs';

const date = '2026-11-24';
const south = { from: 'cw1', to: 'tg', date, after: '12:00' };

test('query pages partition the same filtered result without duplicates', () => {
  const pages = [1, 2, 3].map((page) => planCampusTrip(south, page));
  assert.deepEqual(pages.map((result) => result.items.length), [3, 3, 2]);
  assert.deepEqual(pages.map((result) => result.pagination.page), [1, 2, 3]);
  for (const result of pages) assert.equal(result.pagination.total, 8);
  const ids = pages.flatMap((page) => page.items.map((trip) => trip.id));
  assert.equal(new Set(ids).size, 8);
  assert.equal(planCampusTrip(south, 99).pagination.page, 3);
  assert.equal(planCampusTrip(south, -1).pagination.page, 1);
});

test('late boarding compares the next officially scheduled trips', () => {
  const filters = parseLocally('我12:02到苍梧1号门，13:00前要到通灌西门。如果晚到7分钟呢？');
  const result = planCampusTrip({ ...filters, date });
  assert.equal(result.comparison.first.arrive, '12:23');
  assert.equal(result.comparison.first.onTime, true);
  assert.equal(result.comparison.delayed.arrive, '13:48');
  assert.equal(result.comparison.delayed.onTime, false);
});

test('reverse trips stop at the chosen gate and no-result pagination is empty', () => {
  const reverse = planCampusTrip({ from: 'tg', to: 'cw2', date });
  assert.equal(reverse.pagination.total, 11);
  assert.equal(reverse.items[0].arrive, '07:30');
  assert.equal(reverse.items[0].calls.length, 2);
  assert.equal(planCampusTrip({ ...south, after: '23:59' }).pagination.totalPages, 0);
});

test('vehicle and terminal identify each scheduled trip and can be searched', () => {
  const outbound = planCampusTrip(south);
  assert.deepEqual(outbound.items.map(({ vehicle, terminal }) => [vehicle, terminal]), [
    ['苏G6660E', '通灌西门'], ['苏G6669E', '通灌西门'], ['苏G6660E', '通灌西门'],
  ]);

  const reverse = { from: 'tg', to: 'cw2', date };
  const shortTurns = planCampusTrip({ ...reverse, keyword: '淮海花园' });
  assert.deepEqual(shortTurns.items.map(({ depart, vehicle }) => [depart, vehicle]), [
    ['11:50', '苏G6669E'], ['18:35', '苏G6669E'],
  ]);
  const nightTrip = planCampusTrip({ ...south, keyword: '苏g·l2713' });
  assert.equal(nightTrip.items[0].depart, '21:07');
});

test('departure window and one-hour trip limit distinguish departure from waiting', () => {
  const question = '12点30-12点50左右出发，能在1小时内从通灌到达苍梧吗？';
  const result = planCampusTrip({ ...parseLocally(question), date });
  assert.equal(result.filters.until, '12:50');
  assert.equal(result.filters.maxMinutes, 60);
  assert.equal(result.pagination.total, 0);
  assert.equal(result.answer.trip.depart, '13:15');
  assert.equal(result.answer.trip.arrivalAt, '13:31');
  assert.match(result.answer.details[1], /12:31–12:50/);
  assert.match(result.answer.details[1], /61 分钟/);
});

test('arrival-first question recommends a specific vehicle and estimates walking to the south gate', () => {
  const question = '我想在10点前到达通灌南门，建议我坐哪一路车，需要几点从苍梧二号门出发？';
  const filters = { ...parseLocally(question), date };
  assert.equal(filters.from, 'cw2');
  assert.equal(filters.to, 'tgs');
  assert.equal(filters.deadlineStrict, true);
  const result = planCampusTrip(filters);
  assert.equal(result.items[0].id, 'TG-2');
  assert.equal(result.answer.trip.vehicle, '苏G6660E');
  assert.equal(result.answer.trip.depart, '09:28');
  assert.equal(result.answer.trip.arrive, '09:43');
  assert.equal(result.answer.trip.arrivalAt, '09:48');
  assert.equal(result.answer.trip.calls.at(-1).stop, 'tg');
  assert.equal(planCampusTrip({ ...filters, deadline: '09:48' }).onTimeCount, 1);
  assert.equal(planCampusTrip(result.filters, 2).answer.trip.id, result.answer.trip.id);
});

test('invalid stations, times and dates have actionable errors', () => {
  assert.throws(() => planCampusTrip({ ...south, to: 'cw2' }), /不同校区/);
  assert.throws(() => planCampusTrip({ ...south, after: '25:00' }), /24 小时制/);
  assert.throws(() => planCampusTrip({ ...south, date: '2027-02-30' }), /有效/);
  assert.throws(() => planCampusTrip({ ...south, date: '2027-05-01' }), /班表适用于/);
  assert.throws(() => parseLocally('15点从苍梧三号门到通灌南门'), /暂无苍梧三号门/);
});

test('DeepSeek asks for a planner tool call and the plan uses its structured filters', async () => {
  const apiKey = resolveApiKey('Bearer browser-test-fixture', 'server-test-fixture');
  assert.equal(resolveApiKey(undefined, 'server-test-fixture'), 'server-test-fixture');
  assert.throws(() => resolveApiKey('Bearer has space', 'server-test-fixture'), /格式有误/);
  const parsed = await parseWithDeepSeek('中午后从苍梧去通灌', {
    apiKey,
    model: 'deepseek-flash',
    fetcher: async (url, request) => {
      assert.equal(new URL(url).hostname, 'api.deepseek.com');
      assert.equal(request.headers.Authorization, 'Bearer browser-test-fixture');
      const payload = JSON.parse(request.body);
      assert.equal(payload.model, 'deepseek-flash');
      assert.equal(payload.tools[0].function.name, 'plan_campus_trip');
      return Response.json({
        choices: [{ message: { tool_calls: [{ function: {
          name: 'plan_campus_trip',
          arguments: JSON.stringify(south),
        } }] } }],
      });
    },
  });
  assert.equal(planCampusTrip(parsed, 2).pagination.total, 8);
});

test('DeepSeek authentication errors produce a safe fallback message', async () => {
  await assert.rejects(() => parseWithDeepSeek('苍梧到通灌', {
    apiKey: 'test-fixture',
    model: 'deepseek-flash',
    fetcher: async () => new Response('upstream error contents', { status: 401 }),
  }), /DeepSeek 拒绝了当前 Key/);
});
