import { spawn } from 'node:child_process';
import { open } from 'node:fs/promises';

export const rate = 16000;

export function command(binary, args, { signal, onProgress } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { windowsHide: true, signal, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let launchError;
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout = (stdout + chunk).slice(-1_000_000); });
    child.stderr.setEncoding('utf8').on('data', chunk => {
      stderr = (stderr + chunk).slice(-16000);
      onProgress?.(chunk);
    });
    child.on('error', error => { launchError = error; });
    child.on('close', code => {
      if (signal?.aborted) return reject(signal.reason);
      if (launchError?.code === 'ENOENT') return reject(new Error(`Компонент не найден — ${binary}.`));
      if (launchError) return reject(launchError);
      if (code !== 0) return reject(new Error(stderr.trim().split('\n').at(-1)?.trim() || `Процесс завершился с кодом ${code}.`));
      resolve(stdout);
    });
  });
}

export async function prepareMedia(ffmpeg, input, audio, signal) {
  const streams = [];
  let format = '';
  await command(ffmpeg, ['-hide_banner', '-nostdin', '-y', '-i', input, '-vn', '-ac', '1',
    '-ar', String(rate), '-c:a', 'pcm_s16le', audio], {
    signal,
    onProgress(chunk) {
      for (const line of chunk.split('\n')) {
        const stream = /Stream .*?:\s+(Video|Audio):\s+([^,\s]+)/.exec(line);
        if (stream) streams.push({ kind: stream[1], codec: stream[2] });
        const inputFormat = /^Input #0, (.*), from /.exec(line);
        if (inputFormat) format = inputFormat[1].split(',')[0].toUpperCase();
      }
    }
  });
  const video = streams.find(stream => stream.kind === 'Video');
  const sound = streams.find(stream => stream.kind === 'Audio');
  const wav = await wavInfo(audio);
  return { duration: wav.samples / rate, video: Boolean(video), format,
    codecs: [video?.codec, sound?.codec].filter(Boolean).map(codec => codec.toUpperCase()),
    peaks: await readPeaks(audio, wav, signal) };
}

async function wavInfo(path) {
  const file = await open(path, 'r');
  try {
    const h = Buffer.alloc(65536);
    const { bytesRead } = await file.read(h, 0, h.length, 0);
    if (h.toString('ascii', 0, 4) !== 'RIFF' || h.toString('ascii', 8, 12) !== 'WAVE') {
      throw new Error('Не удалось подготовить WAV.');
    }
    for (let i = 12; i + 8 <= bytesRead;) {
      const length = h.readUInt32LE(i + 4);
      if (h.toString('ascii', i, i + 4) === 'data') return { offset: i + 8, samples: Math.floor(length / 2) };
      i += 8 + length + (length % 2);
    }
    throw new Error('В источнике нет читаемой аудиодорожки.');
  } finally {
    await file.close();
  }
}

async function readPeaks(path, { samples, offset }, signal) {
  const file = await open(path, 'r');
  const peaks = new Array(960).fill(0);
  const buffer = Buffer.alloc(128 * 1024);
  try {
    for (let at = 0; at < samples;) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, (samples - at) * 2), offset + at * 2);
      if (!bytesRead) break;
      for (let i = 0; i + 1 < bytesRead; i += 8) {
        const bin = Math.floor((at + i / 2) * peaks.length / samples);
        peaks[bin] = Math.max(peaks[bin], Math.abs(buffer.readInt16LE(i)));
      }
      at += Math.floor(bytesRead / 2);
    }
    return peaks.map(value => +(value / 32768).toFixed(4));
  } finally {
    await file.close();
  }
}

export function padSpeech(segments, length) {
  const merged = [];
  const pad = 0.28 * rate;
  for (const { start_sample, end_sample } of segments) {
    const start = Math.max(0, Math.min(length, start_sample - pad));
    const end = Math.max(start, Math.min(length, end_sample + pad));
    if (end === start) continue;
    const previous = merged.at(-1);
    if (previous && start <= previous.end + rate * 0.55) previous.end = Math.max(previous.end, end);
    else merged.push({ start, end });
  }
  return merged;
}

function wavHeader(samples) {
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(36 + samples * 2, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(samples * 2, 40);
  return header;
}

export async function compactSpeech(source, target, segments, signal) {
  const wav = await wavInfo(source);
  const ranges = padSpeech(segments, wav.samples);
  if (!ranges.length) return ranges;
  const length = ranges.reduce((sum, range) => sum + range.end - range.start, 0);
  const sourceFile = await open(source, 'r');
  try {
    const output = await open(target, 'w');
    try {
      await output.writeFile(wavHeader(length));
      const buffer = Buffer.alloc(128 * 1024);
      let compacted = 0;
      for (const range of ranges) {
        range.offset = compacted;
        for (let at = range.start; at < range.end;) {
          signal.throwIfAborted();
          const bytes = Math.min(buffer.length, (range.end - at) * 2);
          const { bytesRead } = await sourceFile.read(buffer, 0, bytes, wav.offset + at * 2);
          if (!bytesRead) throw new Error('Аудиофайл повреждён.');
          await output.writeFile(buffer.subarray(0, bytesRead));
          at += Math.floor(bytesRead / 2);
        }
        compacted += range.end - range.start;
      }
    } finally { await output.close(); }
  } finally { await sourceFile.close(); }
  return ranges;
}

export function restoreTime(sample, ranges, end = false) {
  if (!ranges) return sample;
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi + 1) / 2);
    if (sample > ranges[mid].offset || (!end && sample === ranges[mid].offset)) lo = mid;
    else hi = mid - 1;
  }
  const span = ranges[lo];
  return Math.min(span.end, span.start + Math.max(0, sample - span.offset));
}
