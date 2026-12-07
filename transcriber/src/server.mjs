import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { availableParallelism, homedir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { defaults, recognizeOptions, transcribe } from './engine.mjs';
import { formats } from './export.mjs';
import { prepareMedia } from './media.mjs';
import { weightStatus } from './models.mjs';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const assetTypes = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.jpg': 'image/jpeg', '.png': 'image/png',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska',
  '.m4v': 'video/mp4', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac', '.aac': 'audio/aac'
};

class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const json = (res, value, status = 200) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
};

async function jsonBody(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 1024 * 1024) throw new RequestError(413, 'Слишком большой запрос.');
  }
  try { return JSON.parse(body); }
  catch { throw new RequestError(400, 'Не удалось прочитать запрос.'); }
}

async function file(req, res, path, type = assetTypes[extname(path)] || 'application/octet-stream') {
  const { size } = await stat(path);
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff' };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  let start = 0;
  let end = size - 1;
  if (range) {
    start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    if (range[1] && range[2]) end = Math.min(end, Number(range[2]));
    if (!Number.isSafeInteger(start) || start < 0 || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
      return;
    }
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  res.writeHead(range ? 206 : 200, { ...headers, 'Content-Length': Math.max(0, end + 1 - start) });
  if (req.method === 'HEAD' || !size) return res.end();
  await pipeline(createReadStream(path, { start, end }), res);
}

function safeName(name) {
  return name.replace(/[\\/\u0000-\u001f]/g, '_').trim().slice(0, 200) || 'Аудиозапись';
}

function attachment(name) {
  return `attachment; filename*=UTF-8''${encodeURIComponent(name).replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16))}`;
}

export async function startTranscriber({
  host = '127.0.0.1', port = 0, dataDir = join(homedir(), '.audiocpp-transcriber'),
  modelDir = join(dataDir, 'models'), audioCli = process.env.AUDIOCPP_CLI || 'audiocpp_cli',
  whisperCli = process.env.WHISPER_CLI || 'whisper-cli', backend = process.env.AUDIOCPP_BACKEND || 'cpu',
  ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg', threads = Math.max(1, Math.min(8, availableParallelism() - 1)),
  installerDir, demoMedia = join(publicDir, 'lecture.mp4'), runRecognition = transcribe
} = {}) {
  const records = new Map();
  const projectsDir = join(dataDir, 'projects');
  await mkdir(projectsDir, { recursive: true });

  const folder = id => join(projectsDir, id);
  const manifest = id => join(folder(id), 'project.json');
  const publicProject = item => {
    const { source, ...project } = item;
    return project;
  };
  async function save(item) {
    const tmp = manifest(item.id) + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(tmp, JSON.stringify(item));
      await rename(tmp, manifest(item.id));
      records.set(item.id, item);
    } finally { await rm(tmp, { force: true }); }
    return item;
  }

  for (const name of await readdir(projectsDir, { withFileTypes: true })) {
    if (!name.isDirectory() || !/^(?:demo|[\da-f-]{36})$/.test(name.name)) continue;
    try {
      const project = JSON.parse(await readFile(manifest(name.name), 'utf8'));
      records.set(name.name, project);
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
  }
  if (!records.has('demo')) {
    const demo = JSON.parse(await readFile(join(publicDir, 'demo.json'), 'utf8'));
    const created = new Date();
    await mkdir(folder('demo'), { recursive: true });
    const metadata = await prepareMedia(ffmpeg, demoMedia, join(folder('demo'), 'audio.wav'));
    await save({ ...demo, ...metadata, id: 'demo', demo: true, source: 'lecture.mp4',
      created, updated: created, settings: defaults, trashed: false });
  }

  let active;
  const engine = { audioCli, whisperCli, backend, modelDir, threads };
  const jobs = new Map();

  async function importProject(req) {
    const id = randomUUID();
    let name;
    try { name = safeName(decodeURIComponent(req.headers['x-file-name'] || 'Аудиозапись')); }
    catch { throw new RequestError(400, 'Некорректное имя файла.'); }
    const ext = /^\.[a-z0-9]{1,6}$/i.test(extname(name)) ? extname(name).toLowerCase() : '.media';
    const source = 'source' + ext;
    const directory = folder(id);
    await mkdir(directory);
    const signal = new AbortController();
    req.once('aborted', () => signal.abort());
    try {
      const upload = join(directory, source);
      let uploaded = 0;
      const limit = new Transform({
        transform(chunk, _encoding, callback) {
          uploaded += chunk.length;
          if (uploaded > 8 * 1024 ** 3) return callback(new RequestError(413, 'Файл превышает 8 ГБ.'));
          callback(null, chunk);
        }
      });
      await pipeline(req, limit, createWriteStream(upload), { signal: signal.signal });
      if (!uploaded) throw new RequestError(400, 'Файл пуст.');
      let metadata;
      try { metadata = await prepareMedia(ffmpeg, upload, join(directory, 'audio.wav'), signal.signal); }
      catch (error) { throw new RequestError(422, 'Не удалось прочитать аудиодорожку. ' + error.message); }
      const created = new Date();
      return await save({ id, name, source, ...metadata, created, updated: created,
        segments: [], settings: defaults, trashed: false });
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
  }

  function startJob(project, options) {
    if (active) throw new RequestError(409, 'Дождитесь окончания текущего распознавания.');
    const controller = new AbortController();
    const job = { status: 'running', stage: 'prepare' };
    const report = progress => {
      const { stage, label, done, total } = progress;
      Object.assign(job, { status: 'running', stage, label, done, total });
    };
    active = { id: project.id, controller };
    jobs.set(project.id, job);
    (async () => {
      let work;
      let outcome = 'complete';
      try {
        work = await mkdtemp(join(folder(project.id), 'job-'));
        const segments = await runRecognition({ ...project, audio: join(folder(project.id), 'audio.wav') },
          options, engine, work, controller.signal, report);
        controller.signal.throwIfAborted();
        await save({ ...records.get(project.id), settings: options, recognition: options, segments, updated: new Date() });
      } catch (error) {
        outcome = controller.signal.aborted ? 'cancelled' : 'error';
        if (outcome === 'error') job.error = error.message || 'Распознавание завершилось ошибкой.';
      } finally {
        if (work) await rm(work, { recursive: true, force: true }).catch(console.error);
        active = undefined;
        job.status = outcome;
      }
    })();
    return job;
  }

  const server = createServer({ requestTimeout: 0 }, async (req, res) => {
    try {
      const { pathname } = new URL(req.url, 'http://localhost');
      const method = req.method;
      if (!['GET', 'HEAD'].includes(method) && req.headers['sec-fetch-site'] === 'cross-site') {
        throw new RequestError(403, 'Откройте приложение, чтобы выполнить запрос.');
      }
      if (pathname === '/api/projects' && method === 'GET') {
        return json(res, [...records.values()].map(publicProject).sort((a, b) => new Date(b.created) - new Date(a.created)));
      }
      if (pathname === '/api/projects' && method === 'POST') return json(res, publicProject(await importProject(req)), 201);
      if (pathname === '/api/models' && method === 'GET') return json(res, await weightStatus(modelDir));

      const projectRoute = /^\/api\/projects\/(demo|[a-f0-9-]{36})(?:\/(audio|media|job|export\/(txt|srt|vtt|csv|json)))?$/.exec(pathname);
      if (projectRoute) {
        const [, id, action, format] = projectRoute;
        const project = records.get(id);
        if (!project) throw new RequestError(404, 'Проект не найден.');
        if ((action === 'audio' || action === 'media') && ['GET', 'HEAD'].includes(method)) {
          const path = action === 'audio' ? join(folder(id), 'audio.wav')
            : project.demo ? demoMedia : join(folder(id), project.source);
          return await file(req, res, path);
        }
        if (action === 'job') {
          if (method === 'GET') return json(res, { ...jobs.get(id), status: jobs.get(id)?.status || 'idle',
            ...(jobs.get(id)?.status === 'complete' ? { project: publicProject(project) } : {}) });
          if (method === 'POST') {
            if (project.trashed) throw new RequestError(409, 'Сначала восстановите проект из корзины.');
            let options;
            try { options = recognizeOptions(await jsonBody(req)); }
            catch (error) { throw new RequestError(400, error.message); }
            return json(res, startJob(project, options), 202);
          }
          if (method === 'DELETE') {
            if (active?.id === id && jobs.get(id)?.status === 'running') active.controller.abort();
            return json(res, { stopping: true });
          }
        }
        if (format && method === 'GET') {
          if (!project.segments.length) throw new RequestError(409, 'В проекте пока нет расшифровки.');
          const { mime, encode } = formats[format];
          const name = project.name.slice(0, project.name.length - extname(project.name).length);
          res.writeHead(200, {
            'Content-Type': mime + '; charset=utf-8', 'Content-Disposition': attachment(name + '.' + format)
          });
          return res.end(encode(project.segments, project));
        }
        if (!action && method === 'PATCH') {
          if (active?.id === id) throw new RequestError(409, 'Проект открыт на распознавание.');
          const change = await jsonBody(req);
          const current = records.get(id);
          const next = { ...current, updated: new Date() };
          if (typeof change.trashed === 'boolean') next.trashed = change.trashed;
          if (change.settings) {
            try { next.settings = recognizeOptions(change.settings); }
            catch (error) { throw new RequestError(400, error.message); }
          }
          if (change.edit) {
            const { index, text } = change.edit;
            if (!Number.isInteger(index) || !current.segments[index] || typeof text !== 'string' || text.length > 1800) {
              throw new RequestError(400, 'Некорректное изменение строки.');
            }
            next.segments = current.segments.map((row, i) => i === index ? { ...row, text: text.trim() } : row);
          }
          return json(res, publicProject(await save(next)));
        }
      }

      if (installerDir && /^\/installers\/[a-zA-Z0-9_.-]+\.(?:deb|dmg|exe|zip)$/.test(pathname) && method === 'GET') {
        const name = pathname.split('/').at(-1);
        res.setHeader('Content-Disposition', attachment(name));
        return await file(req, res, join(installerDir, name), 'application/octet-stream');
      }
      const asset = pathname === '/' ? 'index.html' : pathname.slice(1);
      if (['GET', 'HEAD'].includes(method) && /^(?:index\.html|app\.mjs|style\.css|icons\.mjs|figure\.jpg|icon\.png)$/.test(asset)) {
        res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
        return await file(req, res, join(publicDir, asset));
      }
      throw new RequestError(404, 'Страница не найдена.');
    } catch (error) {
      if (res.headersSent || res.destroyed) return;
      const status = error.status || (error.code === 'ENOENT' ? 404 : 500);
      if (status === 500) console.error(error);
      json(res, { error: status === 500 ? 'Произошла ошибка приложения.' : (error.message || 'Файл не найден.') }, status);
    }
  });
  await new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(port, host, ok);
  });
  return { server, url: `http://${host}:${server.address().port}/`, abort: () => active?.controller.abort() };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const app = await startTranscriber({
    host: process.env.TRANSCRIBER_HOST || '127.0.0.1', port: Number(process.env.PORT || 3000),
    dataDir: process.env.TRANSCRIBER_DATA, modelDir: process.env.TRANSCRIBER_MODELS,
    installerDir: process.env.TRANSCRIBER_INSTALLERS
  });
  console.log(app.url);
  process.once('SIGTERM', () => { app.abort(); app.server.close(); });
}
