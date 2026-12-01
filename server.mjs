import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { notice, stops } from './data/timetable.mjs';
import { QueryError, defaultDate, planCampusTrip } from './planner.mjs';
import { ModelUnavailable, parseLocally, parseWithDeepSeek, resolveApiKey } from './assistant.mjs';

const config = {
  host: process.env.HOST || '127.0.0.1',
  port: Number(process.env.PORT || 4173),
  apiKey: process.env.DEEPSEEK_API_KEY?.trim(),
  model: process.env.DEEPSEEK_MODEL || 'deepseek-flash',
  tianditu: process.env.TIANDITU_TOKEN?.trim() || '',
};
const files = {
  '/': new URL('./public/index.html', import.meta.url),
  '/app.js': new URL('./public/app.js', import.meta.url),
  '/map.js': new URL('./public/map.js', import.meta.url),
  '/style.css': new URL('./public/style.css', import.meta.url),
  '/route-shape.json': new URL('./data/route-shape.json', import.meta.url),
  '/vendor/leaflet.js': new URL('./node_modules/leaflet/dist/leaflet.js', import.meta.url),
  '/vendor/leaflet.css': new URL('./node_modules/leaflet/dist/leaflet.css', import.meta.url),
  '/vendor/lucide.js': new URL('./node_modules/lucide/dist/umd/lucide.min.js', import.meta.url),
};
const contentTypes = { html: 'text/html', js: 'text/javascript', css: 'text/css', json: 'application/geo+json' };

function json(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(data));
}

async function readQuestion(request) {
  if (!request.headers['content-type']?.toLowerCase().startsWith('application/json')) {
    request.resume();
    throw new QueryError('请使用 JSON 提交查询。');
  }
  let received = 0;
  const parts = [];
  for await (const part of request) {
    received += part.length;
    if (received <= 4096) parts.push(part);
  }
  if (received > 4096) throw new QueryError('查询内容过长。');
  let body;
  try { body = JSON.parse(Buffer.concat(parts).toString('utf8')); }
  catch { throw new QueryError('查询格式有误。'); }
  const question = typeof body?.question === 'string' ? body.question.trim() : '';
  if (!question || question.length > 300) throw new QueryError('请输入 1 至 300 字的乘车问题。');
  return question;
}

const server = createServer(async (request, response) => {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    const url = new URL(request.url, 'http://localhost');
    const { pathname } = url;
    if (request.method === 'GET' && pathname === '/api/config') {
      return json(response, 200, {
        stops, notice, date: defaultDate(), aiEnabled: Boolean(config.apiKey), tianditu: config.tianditu,
      });
    }
    if (request.method === 'GET' && pathname === '/api/trips') {
      const filters = Object.fromEntries(url.searchParams);
      return json(response, 200, planCampusTrip(filters, filters.page));
    }
    if (request.method === 'POST' && pathname === '/api/assistant') {
      const question = await readQuestion(request);
      const apiKey = resolveApiKey(request.headers.authorization, config.apiKey);
      let source = 'local';
      let warning = '';
      let filters;
      if (apiKey) {
        try {
          filters = await parseWithDeepSeek(question, { apiKey, model: config.model });
          source = 'deepseek';
        } catch (error) {
          if (!(error instanceof ModelUnavailable)) throw error;
          warning = error.message;
        }
      }
      filters ??= parseLocally(question);
      return json(response, 200, { ...planCampusTrip(filters), source, warning });
    }
    if (request.method === 'GET' && Object.hasOwn(files, pathname)) {
      const file = files[pathname];
      const body = await readFile(file);
      response.writeHead(200, { 'Content-Type': `${contentTypes[file.pathname.split('.').pop()]}; charset=utf-8` });
      return response.end(body);
    }
    return json(response, 404, { error: '找不到这个地址。' });
  } catch (error) {
    if (error instanceof QueryError) return json(response, 400, { error: error.message });
    console.error(error);
    return json(response, 500, { error: '查询暂时不可用，请稍后再试。' });
  }
});

server.listen(config.port, config.host, () => {
  console.log(`海大赶课  http://${config.host}:${config.port}`);
});
