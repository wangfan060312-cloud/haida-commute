import { defaultDate, QueryError } from './planner.mjs';

export class ModelUnavailable extends Error {}

export function resolveApiKey(authorization, defaultKey) {
  if (authorization === undefined) return defaultKey;
  const match = /^Bearer ([!-~]{1,512})$/i.exec(authorization);
  if (!match) throw new QueryError('API Key 格式有误，请在「API 设置」中重新填写。');
  return match[1];
}

const tool = {
  type: 'function',
  function: {
    name: 'plan_campus_trip',
    description: '查询苍梧校区与通灌校区之间的通勤车，并可计算晚到后的班次。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['from', 'to'],
      properties: {
        from: { type: 'string', enum: ['cw1', 'cw2', 'tg', 'tgs'], description: '出发地' },
        to: { type: 'string', enum: ['cw1', 'cw2', 'tg', 'tgs'], description: '最终目的地' },
        after: { type: 'string', description: '出发时间或出发时段起点，HH:MM' },
        until: { type: 'string', description: '出发时段结束，如 12:30–12:50 的 12:50' },
        deadline: { type: 'string', description: '抵达最终目的地的时间限制，HH:MM' },
        deadlineStrict: { type: 'boolean', description: '用户明确说某时刻前到达时为 true' },
        maxMinutes: { type: 'integer', description: '从出发到最终到达的时长上限，如 1 小时内对应 60' },
        date: { type: 'string', description: '乘车日期，YYYY-MM-DD' },
        delay: { type: 'integer', description: '在原上车站到达时间基础上晚到几分钟，有对比要求才传' },
      },
    },
  },
};

export async function parseWithDeepSeek(question, { apiKey, model, fetcher = fetch }) {
  const today = defaultDate();
  const prompt = [
    '你是江苏海洋大学校车查询的参数提取助手。只处理苍梧与通灌之间的乘车查询。',
    'cw1 是苍梧1号门，cw2 是苍梧2号门，tg 是通灌西门，tgs 是通灌南门（后端计算换乘步行）。只说苍梧用 cw1，只说通灌用 tg。明确指定的门不可替换。',
    `当前查询基准日是 ${today}，时区 Asia/Shanghai。保留用户明确给出的日期和时间。`,
    '用户问可乘班次时调用 plan_campus_trip 一次。从哪里出发就是 from，先提到的地点也可能是终点。出发时间与抵达时间分开，出发时段用 after 和 until，晚到对比用 delay。',
    '方向缺失、校区不支持或任务无关时不要调用工具。班次和到站时间由工具计算。',
  ].join('\n');

  let response;
  try {
    const result = await fetcher('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        thinking: { type: 'disabled' },
        messages: [{ role: 'system', content: prompt }, { role: 'user', content: question }],
        tools: [tool],
        tool_choice: 'auto',
        max_tokens: 500,
      }),
      signal: AbortSignal.timeout(12000),
    });
    if (result.status === 401 || result.status === 403) {
      throw new ModelUnavailable('DeepSeek 拒绝了当前 Key。请检查 Key，已切换到本地查询。');
    }
    if (result.status === 402 || result.status === 429) {
      throw new ModelUnavailable('DeepSeek 余额不足或请求受限，已切换到本地查询。');
    }
    if (!result.ok) throw new Error(`HTTP ${result.status}`);
    response = await result.json();
  } catch (error) {
    if (error instanceof ModelUnavailable) throw error;
    throw new ModelUnavailable('DeepSeek 暂未响应，已切换到本地查询。');
  }

  const message = response.choices?.[0]?.message;
  if (!message) throw new ModelUnavailable('DeepSeek 未返回查询结果，已切换到本地查询。');
  const call = message.tool_calls?.find((item) => item.function?.name === tool.function.name);
  if (!call) throw new QueryError('请说明上车校区和下车校区，例如「12点后从苍梧去通灌」。');
  try {
    const args = JSON.parse(call.function.arguments);
    if (!args || Array.isArray(args) || typeof args !== 'object') throw new Error('Invalid arguments');
    return args;
  } catch {
    throw new ModelUnavailable('DeepSeek 返回的参数无法读取，已切换到本地查询。');
  }
}

const timePattern = /(?:(凌晨|早上|上午|中午|下午|傍晚|晚上)\s*)?(\d{1,2})\s*(?:[:：]\s*(\d{1,2})|(?:点|时)(?:\s*(半|\d{1,2})\s*分?)?)/g;

function readTime(match, previousPeriod) {
  const [, period, hourText, colonMinute, spokenMinute] = match;
  let hour = Number(hourText);
  if (['中午', '下午', '傍晚', '晚上'].includes(period ?? previousPeriod) && hour < 12) hour += 12;
  const minute = spokenMinute === '半' ? 30 : Number(colonMinute ?? spokenMinute ?? 0);
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function parseLocally(question) {
  const places = [...question.matchAll(/(苍梧|通灌)(?:\s*校区)?(?:\s*([0-9一二三四五六七八九十]+\s*号门|[东西南北](?:大)?门))?/g)];
  const fromPlace = places.find((place) => /(?:从|由)\s*$/.test(question.slice(0, place.index))) ?? places[0];
  const toPlace = places.find((place) => place[1] !== fromPlace?.[1]);
  if (!fromPlace || !toPlace) {
    throw new QueryError('本地查询需要明确两个校区。可以试试「12点后从苍梧去通灌」，或使用班表表单。');
  }

  function toStop([, campus, gate]) {
    const name = gate?.replace(/\s+|大/g, '');
    if (campus === '通灌') {
      if (!name || name === '西门') return 'tg';
      if (name === '南门') return 'tgs';
    } else {
      if (!name || /^(?:1|一)号门$/.test(name)) return 'cw1';
      if (/^(?:2|二)号门$/.test(name)) return 'cw2';
    }
    throw new QueryError(`当前班表暂无${campus}${name}的行程数据。支持苍梧1、2号门和通灌西门，通灌南门可步行接驳。`);
  }

  const tokens = [...question.matchAll(timePattern)];
  const beforeTime = (token) => question.slice(0, token.index);
  const afterTime = (token) => question.slice(token.index + token[0].length);
  const strictDeadline = (token) => /^\s*(?:之前|以前|前)(?=\s*(?:要|需|得|到|抵达|赶|能|可以|就|，|,|。|$))/.test(afterTime(token));
  const deadlineMatch = tokens.find((token) => strictDeadline(token) || /(?:最晚(?:在)?|不晚于|必须在|要求在)\s*$/.test(beforeTime(token)));
  const departureTimes = tokens.filter((token) => token !== deadlineMatch);
  const first = departureTimes[0];
  const second = departureTimes[1];
  const withinRange = first && second && /^\s*(?:-|–|—|~|～|至|到)\s*$/.test(
    question.slice(first.index + first[0].length, second.index),
  );
  const delayMatch = question.match(/晚(?:到|出发)?\s*(\d{1,3})\s*分/);
  const date = question.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
  const duration = question.match(/(\d+(?:\.\d+)?|[一二两三四五六七八九十半])\s*(?:个)?\s*(小时|钟头|分钟)\s*(内|以内)/);
  const chineseNumbers = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 半: 0.5 };
  const maxMinutes = duration ? Math.round((chineseNumbers[duration[1]] ?? Number(duration[1])) * (duration[2] === '分钟' ? 1 : 60)) : 0;
  return {
    from: toStop(fromPlace), to: toStop(toPlace), date,
    after: first ? readTime(first) : undefined,
    until: withinRange ? readTime(second, first[1]) : undefined,
    deadline: deadlineMatch ? readTime(deadlineMatch) : undefined,
    deadlineStrict: Boolean(deadlineMatch && strictDeadline(deadlineMatch)),
    maxMinutes,
    delay: Number(delayMatch?.[1] ?? 0),
  };
}
