import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const hf = 'https://huggingface.co';
export const weights = {
  gigaam: {
    name: 'GigaAM v4 RNN-T', filename: 'gigaam-v4-rnnt-f16.gguf', bytes: 489270432,
    url: hf + '/amx-community/GigaAM-v4-GGUF/resolve/c5e7b669ab9a1fcddbd9d131b6e3dd2729f5c820/gigaam-v4-rnnt-f16.gguf',
    hash: 'e1f68a83d47b28f9964c88706eaff9a5d8fd0725334acaae0b62b19285925a2c'
  },
  whisper: {
    name: 'Whisper Large-v3', filename: 'whisper-large-v3.bin', bytes: 3095033483,
    url: hf + '/unslothai/whisper-large-v3-GGUF/resolve/7936f98dd65c1d1ae75948911cdcee6b0fa717cb/whisper-large-v3.bin',
    hash: 'e4fb6f478cfec2e2bbd4b271654338b08492550bbf221361a29d890bc22fbe01'
  },
  firered: {
    name: 'FireRedVAD', filename: 'firered-vad-f32.gguf', bytes: 2368640,
    url: hf + '/audio-cpp/audio.cpp-gguf/resolve/6f45df32f8fb283e4cfce3d3e1cb7688986fcbe6/FireRedVAD-GGUF/firered-vad-f32.gguf',
    hash: 'f3019a3b9f8343aa998110bf31d04f086ee75da00f60768c396d1583e3993968'
  }
};

async function cached(path, bytes) {
  const info = await stat(path).catch(() => undefined);
  return Boolean(info?.isFile() && info.size === bytes);
}

export async function weightStatus(root) {
  return Object.fromEntries(await Promise.all(Object.entries(weights).map(async ([id, model]) =>
    [id, { cached: await cached(join(root, model.filename), model.bytes), bytes: model.bytes }]
  )));
}

export async function ensureWeight(id, root, signal, report) {
  const model = weights[id];
  const target = join(root, model.filename);
  if (await cached(target, model.bytes)) return target;
  await mkdir(root, { recursive: true });
  const partial = target + '.part';
  const checksum = createHash('sha256');
  let done = 0;
  let previous = 0;
  report({ stage: 'download', label: model.name, done, total: model.bytes });
  try {
    const response = await fetch(model.url, { signal });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(`Не удалось скачать ${model.name} (HTTP ${response.status}).`);
    }
    const progress = new Transform({
      transform(chunk, _encoding, callback) {
        done += chunk.length;
        if (done > model.bytes) return callback(new Error(`Размер ${model.name} отличается от ожидаемого.`));
        checksum.update(chunk);
        if (Date.now() - previous > 280) {
          previous = Date.now();
          report({ stage: 'download', label: model.name, done, total: model.bytes });
        }
        callback(null, chunk);
      }
    });
    await pipeline(Readable.fromWeb(response.body), progress, createWriteStream(partial), { signal });
    if (done !== model.bytes || checksum.digest('hex') !== model.hash) {
      throw new Error(`Файл ${model.name} повреждён. Повторите скачивание.`);
    }
    signal.throwIfAborted();
    await rename(partial, target);
    return target;
  } finally {
    await rm(partial, { force: true });
  }
}
