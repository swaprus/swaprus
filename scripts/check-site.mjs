import { readdir, readFile, stat } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const root = process.cwd();
const entries = await readdir(root, { withFileTypes: true });
const htmlFiles = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.html')).map((entry) => entry.name);
const errors = [];

for (const file of htmlFiles) {
  const html = await readFile(path.join(root, file), 'utf8');
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  for (let i = 0; i < scripts.length; i += 1) {
    const attrs = scripts[i][1];
    const source = scripts[i][2].trim();
    if (!source || /\bsrc\s*=/.test(attrs)) continue;
    const result = spawnSync(process.execPath, ['--check', '--input-type=module'], { input: source, encoding: 'utf8' });
    if (result.status !== 0) errors.push(file + ': inline script ' + (i + 1) + ': ' + (result.stderr.trim() || result.stdout.trim()));
  }
}

async function walk(dir) {
  const out = [];
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await walk(full));
    else out.push(full);
  }
  return out;
}

for (const file of await walk(path.join(root, 'js'))) {
  if (!file.endsWith('.js')) continue;
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) errors.push(path.relative(root, file) + ': ' + (result.stderr.trim() || result.stdout.trim()));
}

for (const file of htmlFiles) {
  const html = await readFile(path.join(root, file), 'utf8');
  for (const [, attr, value] of html.matchAll(/\b(href|src)="([^"]+)"/gi)) {
    if (!value.startsWith('/') || value.startsWith('//')) continue;
    const target = value.split(/[?#]/, 1)[0].slice(1);
    if (!target) continue;
    const targetPath = path.join(root, target);
    try {
      if (!(await stat(targetPath)).isFile()) errors.push(file + ': ' + attr + ' target is not a file: ' + value);
    } catch {
      errors.push(file + ': ' + attr + ' target is missing: ' + value);
    }
  }
}

if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log('SwapRus checks passed: ' + htmlFiles.length + ' HTML pages and JavaScript modules validated.');
