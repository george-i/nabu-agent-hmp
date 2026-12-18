#!/usr/bin/env node
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, readdir } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));

function installRoot() {
  if (process.env.npm_config_global === 'true') return;
  // npm runs dependency scripts inside the package, not in the consuming app.
  const modules = dirname(packageRoot);
  if (basename(modules) === 'node_modules') {
    const root = dirname(modules);
    if (root.split(/[\\/]/).includes('node_modules')) return;
    return root;
  }
  // Local directory installs can be symlinked to the framework source.
  const prefix = process.env.npm_config_local_prefix || process.env.INIT_CWD;
  if (prefix && resolve(prefix) !== resolve(packageRoot)) return resolve(prefix);
}

async function populate(source, destination) {
  try {
    await mkdir(destination);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (!(await lstat(destination)).isDirectory()) {
      throw new Error(`Expected a directory, not a file or link: ${destination}`);
    }
  }

  let created = 0;
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(destination, entry.name);
    if (entry.isDirectory()) {
      created += await populate(from, to);
    } else if (entry.isFile()) {
      try {
        await copyFile(from, to, constants.COPYFILE_EXCL);
        created++;
      } catch (error) {
        if (error.code !== 'EEXIST' || !(await lstat(to)).isFile()) throw error;
      }
    }
  }
  return created;
}

const command = process.argv[2];
if (command === 'init' || command === '--install') {
  const root = command === 'init' ? process.cwd() : installRoot();
  if (root) {
    const destination = join(root, 'nabu-agent-hmp');
    const count = await populate(join(packageRoot, 'defaults', 'project'), destination);
    console.log(`Nabu Agent HMP: created ${count} files in ${destination}; preserved existing files.`);
  }
} else {
  console.error('Usage: nabu-agent-hmp init');
  process.exitCode = 1;
}
