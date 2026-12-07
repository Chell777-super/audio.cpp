import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { formats, timecode } from '../src/export.mjs';
import { padSpeech, restoreTime } from '../src/media.mjs';
import { startTranscriber } from '../src/server.mjs';

test('speech timestamps are restored across removed silence', () => {
  const ranges = padSpeech([
    { start_sample: 10000, end_sample: 30000 },
    { start_sample: 100000, end_sample: 105000 }
  ], 120000);
  assert.deepEqual(ranges, [{ start: 5520, end: 34480 }, { start: 95520, end: 109480 }]);
  ranges[0].offset = 0;
  ranges[1].offset = 28960;
  assert.equal(restoreTime(28960, ranges), 95520);
  assert.equal(restoreTime(28960, ranges, true), 34480);
  assert.equal(restoreTime(30000, ranges), 96560);
});

test('export formats preserve timestamps and escape literal text', () => {
  const rows = [{ start: 0.125, end: 62.340, text: '= "<слово>"' }];
  assert.equal(timecode(3661.021), '01:01:01,021');
  assert.match(formats.srt.encode(rows), /00:00:00,125 --> 00:01:02,340/);
  assert.match(formats.vtt.encode(rows), /00:00:00\.125 --> 00:01:02\.340\n= "&lt;слово>"/);
  assert.match(formats.csv.encode(rows), /"'= ""<слово>"""/);
  assert.deepEqual(JSON.parse(formats.json.encode(rows, {})).segments, rows);
});

test('import, explicit recognition, persistence, and export through the application API', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'audiocpp-transcriber-test-'));
  let received;
  let app;
  try {
    app = await startTranscriber({ dataDir, async runRecognition(project, options, engine) {
      received = { project, options };
      assert.equal(engine.modelDir, join(dataDir, 'models'));
      return [{ start: 0.3, end: 2, text: 'Текст распознавания.' }];
    } });
    const models = await (await fetch(app.url + 'api/models')).json();
    assert.equal(models.whisper.cached, false);
    const data = await readFile(new URL('../public/lecture.mp4', import.meta.url));
    const upload = await fetch(app.url + 'api/projects', {
      method: 'POST', headers: { 'X-File-Name': encodeURIComponent('Лекция тест.mp4') }, body: data
    });
    assert.equal(upload.status, 201);
    const project = await upload.json();
    assert.equal(project.video, true);
    assert.ok(project.duration > 20);
    assert.ok(project.peaks.some(peak => peak > 0));
    assert.equal(received, undefined);
    const url = app.url + 'api/projects/' + project.id;
    const job = await fetch(url + '/job', {
      method: 'POST', body: JSON.stringify({ model: 'whisper', vad: 'off', language: 'ru' })
    });
    assert.equal(job.status, 202);
    await job.json();
    for (let i = 0; i < 50; i++) {
      const current = await (await fetch(url + '/job')).json();
      if (current.status === 'complete') break;
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    assert.equal(received.options.model, 'whisper');
    assert.equal((await (await fetch(url + '/job')).json()).project.segments.length, 1);
    const changed = await fetch(url, { method: 'PATCH', body: JSON.stringify({ edit: { index: 0, text: 'Правка.' } }) });
    assert.equal(changed.status, 200);
    assert.equal((await changed.json()).segments[0].text, 'Правка.');
    const media = await fetch(url + '/media', { headers: { Range: 'bytes=0-31' } });
    assert.equal(media.status, 206);
    assert.equal((await media.arrayBuffer()).byteLength, 32);
    const d = await fetch(url + '/export/srt');
    assert.match(d.headers.get('content-disposition'), /filename\*=UTF-8/);
    assert.match(await d.text(), /00:00:00,300 --> 00:00:02,000\nПравка\./);
    await new Promise(resolve => app.server.close(resolve));
    app = await startTranscriber({ dataDir });
    const saved = await (await fetch(app.url + 'api/projects')).json();
    assert.equal(saved.find(row => row.id === project.id).segments[0].text, 'Правка.');
  } finally {
    if (app) await new Promise(resolve => app.server.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});
