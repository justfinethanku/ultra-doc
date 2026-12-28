import assert from 'assert';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const script = fileURLToPath(new URL('../skills/ultra-doc/scripts/generate-changelog.mjs', import.meta.url));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-doc-changelog-'));
const env = {
  PATH: process.env.PATH, HOME: root, XDG_CONFIG_HOME: root, TMPDIR: root,
  GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: ''
};
const run = (command, ...args) => execFileSync(command, args, { cwd: root, env, stdio: 'pipe' });
const git = (...args) => run('git', ...args);
const write = (file, text) => fs.writeFileSync(path.join(root, file), text);

try {
  git('init', '-q', '--template=');
  git('config', 'core.hooksPath', path.join(root, '.git', 'no-hooks'));
  fs.mkdirSync(path.join(root, 'context_for_llms'));
  fs.mkdirSync(path.join(root, 'context_for_humans'));
  const tracked = 'context_for_llms/café guide.md';
  const untracked = 'context_for_humans/日本語.md';
  write(tracked, 'before\n');
  git('add', '--', tracked);
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Baseline');
  write(tracked, 'after\n');
  write(untracked, 'new\n');
  write('unrelated.md', 'outside documentation\n');

  const expected = [tracked, untracked];
  if (process.platform !== 'win32') {
    write('context_for_humans/行\r\n- extra.md', 'one file\n');
    write('context_for_humans/行\\r\\n- extra.md', 'literal backslashes\n');
    expected.push('context_for_humans/行\\r\\n- extra.md', 'context_for_humans/行\\\\r\\\\n- extra.md');
  }
  if (process.platform === 'linux') {
    const prefix = 'context_for_llms/raw-';
    const raw = Buffer.concat([Buffer.from(path.join(root, prefix)), Buffer.of(0xff), Buffer.from('.md')]);
    fs.writeFileSync(raw, 'non-UTF-8 byte\n');
    write(prefix + '\uFFFD.md', 'replacement character\n');
    write(prefix + '\\xff.md', 'literal backslash\n');
    expected.push(prefix + '\\\\xff.md', prefix + '\uFFFD.md', prefix + '\\xff.md');
  }

  const dir = path.join(root, 'changelog');
  const generate = () => {
    run(process.execPath, script);
    const name = fs.readdirSync(dir).sort().pop();
    return { name, text: fs.readFileSync(path.join(dir, name), 'utf8') };
  };
  let first = generate();
  let second = generate();
  if (first.name !== second.name) {
    first = second;
    second = generate();
  }
  assert.strictEqual(second.name, first.name);
  const bullets = expected.map(file => '- `' + file + '`').join('\n');
  assert.strictEqual(first.text.split('**Files Changed:**\n')[1], bullets + '\n\n---\n');

  assert(second.text.startsWith(first.text + '\n## Update at '));
  assert.strictEqual(second.text.split('**Files Changed:**\n')[2], bullets + '\n\n---\n');
  console.log('PASS changelog preserves Unicode paths, single-line bullets and same-day appends');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
