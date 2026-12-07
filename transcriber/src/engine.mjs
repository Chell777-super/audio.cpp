import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { command, compactSpeech, rate, restoreTime } from './media.mjs';
import { ensureWeight } from './models.mjs';

export const defaults = { model: 'gigaam', vad: 'firered', language: 'auto' };
export const languages = new Set('auto ru en de fr es it pt uk be kk pl hy ar zh ja ko tr nl sv fi cs id vi he el ro hu hi'.split(' '));

export function recognizeOptions(input) {
  const { model, vad, language } = { ...defaults, ...input };
  if (!['gigaam', 'whisper'].includes(model) || !['firered', 'off'].includes(vad)) {
    throw new Error('Выберите модель и детектор речи.');
  }
  if (!languages.has(language) || (model === 'gigaam' && !['ru', 'en', 'auto'].includes(language))) {
    throw new Error('Выбранная модель не поддерживает этот язык.');
  }
  return { model, vad, language: model === 'gigaam' ? 'auto' : language };
}

async function jsonOrEmpty(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

function wordRows(words) {
  const rows = [];
  let row;
  for (const word of words) {
    const text = word.word?.trim();
    if (!text) continue;
    if (!row || row.text.length + text.length > 95 ||
        word.end_sample - row.start_sample > 8 * rate ||
        word.start_sample - row.end_sample > 0.75 * rate ||
        /[.!?…][»"]?$/.test(row.text)) {
      row = { start_sample: word.start_sample, end_sample: word.end_sample, text };
      rows.push(row);
      continue;
    }
    row.end_sample = word.end_sample;
    row.text += (/^[.,!?:;…»)]/.test(text) ? '' : ' ') + text;
  }
  return rows;
}

export async function transcribe(project, options, engine, work, signal, report) {
  const locate = id => ensureWeight(id, engine.modelDir, signal, report);
  const audiocpp = (task, family, path, input, extras = []) => command(engine.audioCli,
    ['--task', task, '--family', family, '--backend', engine.backend, '--threads', String(engine.threads),
      '--model', path, '--audio', input, ...extras], { signal });
  let input = project.audio;
  let ranges;
  if (options.vad === 'firered') {
    const model = await locate('firered');
    report({ stage: 'vad', label: 'FireRedVAD' });
    const output = join(work, 'speech.json');
    await audiocpp('vad', 'firered_vad', model, input, ['--segments-out', output,
      '--request-option', 'speech_pad_ms=120', '--request-option', 'merge_silence_duration_ms=300']);
    const compacted = join(work, 'speech.wav');
    ranges = await compactSpeech(input, compacted, await jsonOrEmpty(output), signal);
    if (!ranges.length) return [];
    input = compacted;
  }

  const model = await locate(options.model);
  report({ stage: 'recognize' });
  let rows;
  if (options.model === 'gigaam') {
    const words = join(work, 'words.json');
    const segments = join(work, 'segments.json');
    const text = join(work, 'transcript.txt');
    await audiocpp('asr', 'gigaam_asr', model, input, ['--text-out', text, '--words-out', words,
      '--segments-out', segments, '--session-option', 'gigaam_asr.head=e2e']);
    rows = wordRows(await jsonOrEmpty(words));
    if (!rows.length) rows = (await jsonOrEmpty(segments)).filter(row => row.text);
    if (!rows.length) {
      const fallback = (await readFile(text, 'utf8').catch(error => {
        if (error.code === 'ENOENT') return '';
        throw error;
      })).trim();
      if (fallback) rows = [{ text: fallback, start_sample: 0,
        end_sample: ranges ? ranges.at(-1).offset + ranges.at(-1).end - ranges.at(-1).start : project.duration * rate }];
    }
  } else {
    const out = join(work, 'whisper');
    await command(engine.whisperCli, ['-m', model, '-f', input, '-l', options.language,
      '-t', String(engine.threads), '-oj', '-of', out, '-pp', '-sow', '-ml', '90',
      ...(engine.backend === 'cpu' ? ['-ng'] : [])], {
      signal,
      onProgress(chunk) {
        const match = /progress\s*=\s*(\d+)%/.exec(chunk);
        if (match) report({ stage: 'recognize', done: Number(match[1]), total: 100 });
      }
    });
    const result = JSON.parse(await readFile(out + '.json', 'utf8'));
    rows = result.transcription.map(row => ({ text: row.text,
      start_sample: row.offsets.from * rate / 1000, end_sample: row.offsets.to * rate / 1000 }));
  }

  return rows.filter(row => row.text?.trim() && Number.isFinite(row.start_sample) && Number.isFinite(row.end_sample))
    .map(row => {
      const start = Math.max(0, Math.min(project.duration, restoreTime(row.start_sample, ranges) / rate));
      const end = Math.min(project.duration, Math.max(start, restoreTime(row.end_sample, ranges, true) / rate));
      return { start, end, text: row.text.trim() };
    });
}
