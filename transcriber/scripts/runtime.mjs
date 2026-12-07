import { createWriteStream } from 'node:fs';
import { chmod, copyFile, cp, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { command } from '../src/media.mjs';

const require = createRequire(import.meta.url);
const windows = process.platform === 'win32';
const mac = process.platform === 'darwin';
const suffix = windows ? '.exe' : '';
const version = 'v0.9.7';
const whisperVersion = 'v1.9.6';
const root = fileURLToPath(new URL('../build/runtime/', import.meta.url));
const work = await mkdtemp(join(tmpdir(), 'audiocpp-distribution-'));

async function find(directory, name) {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) if (entry.isFile() && entry.name === name) return join(directory, entry.name);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const match = await find(join(directory, entry.name), name);
    if (match) return match;
  }
}

async function download(url, path) {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status} · ${url}`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(path));
}

async function installAudio() {
  let directory = process.env.AUDIOCPP_RUNTIME;
  if (!directory) {
    const platform = mac ? `macos-${process.arch}-metal`
      : windows ? 'windows-x64-cpu-portable' : 'ubuntu-x64-cpu-portable';
    const name = `audio-${version}-bin-${platform}.${windows ? 'zip' : 'tar.gz'}`;
    const archive = join(work, name);
    await download(`https://github.com/0xShug0/audio.cpp/releases/download/${version}/${name}`, archive);
    const extracted = join(work, 'audio');
    await mkdir(extracted);
    await command('tar', ['-xf', archive, '-C', extracted]);
    const binary = await find(extracted, 'audiocpp_cli' + suffix);
    if (!binary) throw new Error('В выпуске audio.cpp отсутствует audiocpp_cli.');
    directory = dirname(binary);
  }
  const output = join(root, 'audio');
  await mkdir(output, { recursive: true });
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (/^(audiocpp_cli(?:\.exe)?|LICENSE|model_specs)$|\.(dll|dylib|so(?:\.\d+)*)$/i.test(entry.name)) {
      await cp(join(directory, entry.name), join(output, entry.name), { recursive: true, dereference: true });
    }
  }
  if (!windows) await chmod(join(output, 'audiocpp_cli'), 0o755);
}

async function installWhisper() {
  let binary = process.env.WHISPER_RUNTIME;
  let source;
  if (!binary) {
    source = join(work, 'whisper.cpp');
    const build = join(work, 'whisper-build');
    await command('git', ['clone', '--depth', '1', '--branch', whisperVersion,
      'https://github.com/ggml-org/whisper.cpp.git', source]);
    await command('cmake', ['-S', source, '-B', build, '-DCMAKE_BUILD_TYPE=Release', '-DBUILD_SHARED_LIBS=OFF',
      '-DGGML_NATIVE=OFF', '-DGGML_OPENMP=OFF', '-DWHISPER_BUILD_TESTS=OFF', '-DWHISPER_BUILD_SERVER=OFF']);
    await command('cmake', ['--build', build, '--config', 'Release', '--target', 'whisper-cli', '--parallel', '3']);
    binary = await find(join(build, 'bin'), 'whisper-cli' + suffix);
  }
  const output = join(root, 'whisper');
  await mkdir(output, { recursive: true });
  const target = join(output, 'whisper-cli' + suffix);
  await copyFile(resolve(binary), target);
  if (!windows) await chmod(target, 0o755);
  if (source || process.env.WHISPER_LICENSE) {
    await copyFile(process.env.WHISPER_LICENSE || join(source, 'LICENSE'), join(output, 'LICENSE'));
  }
}

async function installFFmpeg() {
  if (!mac && !windows) return;
  const ffmpeg = require('@ffmpeg-installer/ffmpeg');
  const output = join(root, 'media');
  await mkdir(output, { recursive: true });
  const target = join(output, 'ffmpeg' + suffix);
  await copyFile(ffmpeg.path, target);
  if (!windows) await chmod(target, 0o755);
  const notices = await readdir(dirname(ffmpeg.path));
  for (const name of notices.filter(line => /^(license|readme|package\.json)/i.test(line))) {
    await copyFile(join(dirname(ffmpeg.path), name), join(output, name));
  }
}

try {
  await mkdir(root, { recursive: true });
  await Promise.all([installAudio(), installWhisper(), installFFmpeg()]);
  console.log('Runtime files staged in', root);
} finally {
  await rm(work, { recursive: true, force: true });
}
