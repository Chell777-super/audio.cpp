const { chmod, lstat, readdir } = require('node:fs/promises');
const { join } = require('node:path');

async function normalize(path) {
  const info = await lstat(path);
  if (info.isDirectory()) {
    await chmod(path, 0o755);
    for (const child of await readdir(path)) await normalize(join(path, child));
  } else if (info.isFile()) {
    const executable = (info.mode & 0o111) !== 0;
    await chmod(path, (info.mode & 0o7000) | (executable ? 0o755 : 0o644));
  }
}

exports.default = ({ appOutDir, electronPlatformName }) => {
  if (electronPlatformName === 'linux') return normalize(appOutDir);
};
