import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../skills/ultra-doc/scripts');
let failures = 0;

function test(name, check) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-doc-sync-'));
  try {
    fs.mkdirSync(path.join(root, 'context_for_llms'));
    fs.mkdirSync(path.join(root, 'reports'));
    fs.writeFileSync(path.join(root, 'context_for_llms/guide.md'), '# Guide  \n\n### Usage  \n\nUse this guide.  \n');
    check(root);
    console.log(`PASS ${name}`);
  } catch (error) {
    failures++;
    console.error(`FAIL ${name}: ${error.message}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function run(script, root, env = {}) {
  const result = spawnSync(process.execPath, [script], {
    cwd: root, encoding: 'utf8', timeout: 20000, env: { ...process.env, ...env }
  });
  assert.ifError(result.error);
  return result;
}

function install(root) {
  const target = path.join(root, 'plugin');
  fs.mkdirSync(target);
  for (const file of fs.readdirSync(scripts).filter(file => file.endsWith('.mjs'))) {
    fs.copyFileSync(path.join(scripts, file), path.join(target, file));
  }
  return target;
}

test('the humanizer ignores fenced comments when finding headings', root => {
  const docs = path.join(root, 'context_for_llms');
  const human = path.join(root, 'context_for_humans');
  const example = '```sh\r\n# shell comment\r\necho ok\r\n```';
  const guide = [example, '# Guide', '~~~sh', '## shell note', '~~~', '## Usage', 'Done.'].join('\r\n');
  fs.writeFileSync(path.join(docs, 'example.md'), example);
  fs.writeFileSync(path.join(docs, 'guide.md'), guide);

  const result = run(path.join(scripts, 'generate-human-doc.mjs'), root);
  assert.strictEqual(result.status, 0, result.stderr);
  assert.deepStrictEqual(fs.readFileSync(path.join(human, 'example.md')), Buffer.from(example));
  const overview = fs.readFileSync(path.join(human, 'guide.md'), 'utf8');
  assert.deepStrictEqual(overview.match(/^#{1,6} .+$/gm), ['# Guide – Human Overview', '## Usage']);
});

test('the humanizer converts CRLF guides and preserves heading-free imports', root => {
  const docs = path.join(root, 'context_for_llms');
  const human = file => fs.readFileSync(path.join(root, 'context_for_humans', file), 'utf8');
  const guide = '# Guide\r\n\r\nStart here.\r\n\r\n## Usage\r\n\r\nSee `src/example.js`.\r\n';
  fs.writeFileSync(path.join(docs, 'guide.md'), guide);
  fs.writeFileSync(path.join(docs, 'CLAUDE.md'), '@../AGENTS.md\r\n');
  const result = run(path.join(scripts, 'generate-human-doc.mjs'), root);
  assert.strictEqual(result.status, 0, result.stderr);
  assert.strictEqual(human('CLAUDE.md'), '@../AGENTS.md\r\n');
  const overview = human('guide.md');
  assert(overview.includes('# Guide – Human Overview\n\n> Start here.'), 'missing CRLF title or summary');
  assert(overview.includes('**Key files referenced:** `src/example.js`'), 'missing section file callout');
});

test('the section index keeps fenced headings in the enclosing section', root => {
  const docs = path.join(root, 'context_for_llms');
  const guide = ['# Guide', '```sh', '# shell comment', 'echo ok', '```'].join('\r\n');
  const example = [
    '## Example', '   ~~~~md', '~~~', '# shorter fence', '````', '## wrong marker',
    '~~~~ more', '# still fenced', ' ~~~~~\t', 'After the fence.'
  ].join('\r\n');
  const next = '## Next\r\nDone.';
  fs.writeFileSync(path.join(docs, 'guide.md'), [guide, example, next].join('\r\n'));

  const result = run(path.join(scripts, 'generate-section-index.mjs'), root);
  assert.strictEqual(result.status, 0, result.stderr);
  const { sections } = JSON.parse(fs.readFileSync(path.join(docs, 'SECTIONS.json')));
  assert.deepStrictEqual(sections.map(s => [s.heading, s.line, s.lines, s.content]), [
    ['Guide', 1, 5, guide],
    ['Example', 6, 10, example],
    ['Next', 16, 2, next]
  ]);
});

test('an unclosed example stops at the file boundary', root => {
  const docs = path.join(root, 'context_for_llms');
  const example = '# Intro\n````sh\n```\n# Not a heading';
  fs.writeFileSync(path.join(docs, 'example.md'), example);
  fs.writeFileSync(path.join(docs, 'guide.md'), '# Guide');
  const result = run(path.join(scripts, 'generate-section-index.mjs'), root);
  assert.strictEqual(result.status, 0, result.stderr);
  const { sections } = JSON.parse(fs.readFileSync(path.join(docs, 'SECTIONS.json')));
  assert.deepStrictEqual(sections.map(s => s.content).sort(), ['# Guide', example]);
});

test('navigation, pointers and lint use the same headings outside code fences', root => {
  const docs = path.join(root, 'context_for_llms');
  const guide = path.join(docs, 'guide.md');
  const text = [
    '~~~sh', '# Comment', '~~~', '# Guide', '## Usage',
    '```sh', '#### Wrong level', '## Usage', '#', '```', 'See `src/example.js`.'
  ];
  fs.writeFileSync(guide, text.join('\r\n'));
  for (const script of ['generate-code-pointers', 'generate-llm-index', 'lint-documentation']) {
    const result = run(path.join(scripts, script + '.mjs'), root, { ULTRA_DOC_SKIP_PARITY: '1' });
    assert.strictEqual(result.status, 0, result.stdout + result.stderr);
    assert(!/\[(heading-structure|duplicate-headings|empty-headings)\]/.test(result.stdout));
  }
  const index = fs.readFileSync(path.join(docs, 'INDEX.md'), 'utf8');
  assert(index.includes('**Description:** Guide\n'));
  const { pointers } = JSON.parse(fs.readFileSync(path.join(docs, 'CODE_POINTERS.json')));
  assert.deepStrictEqual(Object.keys(pointers), ['guide.md#Usage']);
  assert.strictEqual(pointers['guide.md#Usage'].startLine, 5);
  assert.deepStrictEqual(pointers['guide.md#Usage'].files, ['src/example.js']);

  fs.appendFileSync(guide, '\n#### Skip\n## Usage\n#\n');
  const lint = run(path.join(scripts, 'lint-documentation.mjs'), root, { ULTRA_DOC_SKIP_PARITY: '1' });
  assert.strictEqual(lint.status, 1);
  assert(lint.stdout.includes('Line 12: Heading level skipped'));
  assert(lint.stdout.includes('Line 13: Duplicate heading'));
  assert(lint.stdout.includes('Line 14: Empty heading'));
});

test('one sync indexes the final autofixed content and new lint digest', root => {
  const result = run(path.join(scripts, 'sync-doc-metadata.mjs'), root);
  assert.strictEqual(result.status, 0, result.stderr);
  const docs = path.join(root, 'context_for_llms');
  const guide = fs.readFileSync(path.join(docs, 'guide.md'), 'utf8');
  assert(guide.includes('## Usage'), 'fixture must exercise heading autofix');
  const overlay = JSON.parse(fs.readFileSync(path.join(docs, 'SECTIONS.json')));
  for (const file of ['guide.md', 'LINT_WARNINGS.md']) {
    const content = fs.readFileSync(path.join(docs, file), 'utf8');
    const sections = overlay.sections.filter(section => section.file === file);
    assert(sections.length > 0, `${file} must be indexed during its first sync`);
    for (const section of sections) {
      const source = content.split('\n').slice(section.line - 1, section.line - 1 + section.lines).join('\n').trim();
      assert.strictEqual(section.content, source, `${file}: overlay must match final content and line numbers`);
    }
  }
  const index = fs.readFileSync(path.join(docs, 'INDEX.md'), 'utf8');
  assert(index.includes('### LINT_WARNINGS.md'), 'navigation must include new digest');
  assert(index.includes('### CODE_POINTERS.json'), 'navigation must include overlays generated this run');
});

test('language checks distinguish closing fences from unlabeled openings', root => {
  const docs = path.join(root, 'context_for_llms');
  const guide = path.join(docs, 'guide.md');
  const control = path.join(docs, 'control.md');
  const tagged = [
    '```js', 'let answer = 42;', '```', '', 'npm is a package manager.', '',
    '```python', 'print(42)', '```', '',
    '````md', '```', 'npm test', '```', '````', ''
  ].join('\n');
  fs.writeFileSync(guide, tagged);
  fs.writeFileSync(control, '```\nnpm test\n```\n');

  const lint = run(path.join(scripts, 'lint-documentation.mjs'), root, { ULTRA_DOC_SKIP_PARITY: '1' });
  assert.strictEqual(lint.status, 0, lint.stderr);
  const fix = run(path.join(scripts, 'autofix-linting.mjs'), root);
  assert.strictEqual(fix.status, 0, fix.stderr);
  assert.strictEqual(fs.readFileSync(control, 'utf8'), '```bash\nnpm test\n```\n');
  assert.strictEqual(fs.readFileSync(guide, 'utf8'), tagged);
  assert.deepStrictEqual(lint.stdout.match(/Line \d+: .*\[code-block-language\]/g), [
    'Line 1: Code block missing language identifier [code-block-language]'
  ]);
});

test('language inference keeps list and BOM closers separate from the next tagged block', root => {
  const guide = path.join(root, 'context_for_llms/guide.md');
  const next = ['', '```bash', 'npm test', '```', ''];
  for (const [lines, opening] of [
    [['- Demo', '', '    ```', '    const a = 1;', '  ```'], 2],
    [['- ```', '  const a = 1;', '  ```'], 0],
    [['1. Outer', '   - Child', '     ```', '     const a = 1;', '     ````'], 2],
    [['-\t```', '\tconst a = 1;', '\t```'], 0],
    [['\uFEFF```', 'const a = 1;', '```'], 0]
  ]) {
    fs.writeFileSync(guide, [...lines, ...next].join('\n'));
    const lint = run(path.join(scripts, 'lint-documentation.mjs'), root, { ULTRA_DOC_SKIP_PARITY: '1' });
    assert.strictEqual(lint.status, 0, lint.stderr);
    assert.deepStrictEqual(lint.stdout.match(/Line \d+: .*\[code-block-language\]/g), [
      `Line ${opening + 1}: Code block missing language identifier [code-block-language]`
    ]);
    const fix = run(path.join(scripts, 'autofix-linting.mjs'), root);
    assert.strictEqual(fix.status, 0, fix.stderr);
    lines[opening] += 'javascript';
    assert.strictEqual(fs.readFileSync(guide, 'utf8'), [...lines, ...next].join('\n'));
  }
});

test('an unclosed list fence does not borrow the next block or swallow a heading', root => {
  const guide = path.join(root, 'context_for_llms/guide.md');
  const guideText = [
    '- ```', '  const a = 1;', '', '# Outside', '',
    '```bash', 'npm test', '```', '', '- ```', '  npm test', '  ```'
  ];
  fs.writeFileSync(guide, guideText.join('\n'));
  const fix = run(path.join(scripts, 'autofix-linting.mjs'), root);
  assert.strictEqual(fix.status, 0, fix.stderr);
  guideText[9] = '- ```bash';
  assert.strictEqual(fs.readFileSync(guide, 'utf8'), guideText.join('\n'));
});

test('language autofix keeps CRLF and leaves unfinished examples untouched', root => {
  const guide = path.join(root, 'context_for_llms/guide.md');
  const lines = ['  ```', 'npm test', '  ```', '', '```', 'npm test'];
  fs.writeFileSync(guide, lines.join('\r\n'));
  const fix = run(path.join(scripts, 'autofix-linting.mjs'), root);
  assert.strictEqual(fix.status, 0, fix.stderr);
  lines[0] = '  ```bash';
  assert.strictEqual(fs.readFileSync(guide, 'utf8'), lines.join('\r\n'));
});

test('heading autofixes ignore fenced examples and resume after the closing fence', root => {
  const guide = path.join(root, 'context_for_llms/guide.md');
  const examples = [
    '```sh', '# comment', 'echo ok', '```',
    '~~~~md', '### File Structure', '**Example:**', '~~~~'
  ].join('\n');
  fs.writeFileSync(guide, [
    '# Guide', '', examples, '### Usage', '### File Structure', '', '**Notes:**', ''
  ].join('\n'));

  const result = run(path.join(scripts, 'autofix-linting.mjs'), root);
  assert.strictEqual(result.status, 0, result.stderr);
  assert.strictEqual(fs.readFileSync(guide, 'utf8'), [
    '# Guide', '', examples, '', '## Usage (Section)', '', '### Usage', '', '## File Structure', '', '## Notes', ''
  ].join('\n'));
});

test('list autofix counts and rewrites only prose markers around fenced YAML', root => {
  const docs = path.join(root, 'context_for_llms');
  const guide = path.join(docs, 'guide.md');
  const example = [
    '* one', '* two', '* three', '', '```yaml', 'steps:', '  - build',
    'text: |-', '  -   keep spaces', '  -', '  next line', '```', ''
  ].join('\r\n');
  fs.writeFileSync(guide, example);

  const other = path.join(docs, 'other.md');
  const scalar = '~~~yaml\ntext: |-\n  *   literal\n~~~';
  fs.writeFileSync(other, `- one\n\n${scalar}\n\n  *   two\n*\n  next line`);

  const result = run(path.join(scripts, 'autofix-linting.mjs'), root);
  assert.strictEqual(result.status, 0, result.stderr);
  assert.strictEqual(fs.readFileSync(guide, 'utf8'), example);
  assert.strictEqual(fs.readFileSync(other, 'utf8'), `- one\n\n${scalar}\n\n  - two\n*\n  next line`);
  const report = JSON.parse(fs.readFileSync(path.join(docs, 'AUTOFIX_REPORT.json')));
  assert.deepStrictEqual(report.fixDetails.map(fix => [fix.type, fix.count]), [['list-markers', 1]]);

  const repeat = run(path.join(scripts, 'autofix-linting.mjs'), root);
  assert.strictEqual(repeat.status, 0, repeat.stderr);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(docs, 'AUTOFIX_REPORT.json'))).totalFixes, 0);
});

test('changing a list marker keeps code and literal YAML indentation', root => {
  const docs = path.join(root, 'context_for_llms');
  const prefix = '* turn\n* signal\n* coast\n\n~~~yaml\nroutes:\n  - east\n  - west\n~~~\n\n';
  const items = [
    '     echo **north**  ',
    '\t\techo **north**',
    '   Execute\n\n        echo north\n        - literal  ',
    ' ~~~yaml\n  - one\n  - two\n  ~~~',
    '   ~~~yaml\n    body: |-\n      - literal\n      next\n    ~~~'
  ];
  items.forEach((item, i) => fs.writeFileSync(path.join(docs, i + '.md'), prefix + '-' + item));
  const code = prefix + '    - retain verbatim  \n\t- literal';
  fs.writeFileSync(path.join(docs, 'guide.md'), code);

  const result = run(path.join(scripts, 'autofix-linting.mjs'), root);
  assert.strictEqual(result.status, 0, result.stderr);
  items.forEach((item, i) => {
    assert.strictEqual(fs.readFileSync(path.join(docs, i + '.md'), 'utf8'), prefix + '*' + item);
  });
  assert.strictEqual(fs.readFileSync(path.join(docs, 'guide.md'), 'utf8'), code);
});

test('whitespace cleanup preserves trailing spaces in fenced literal values', root => {
  const guide = path.join(root, 'context_for_llms/guide.md');
  const block = '~~~yaml\r\nbody: |-\r\n  - keep these spaces  \r\n  next line\r\n~~~';
  fs.writeFileSync(guide, `Before  \r\n${block}\r\nAfter\t`);
  const result = run(path.join(scripts, 'autofix-linting.mjs'), root);
  assert.strictEqual(result.status, 0, result.stderr);
  assert.strictEqual(fs.readFileSync(guide, 'utf8'), `Before\r\n${block}\r\nAfter`);
});

test('a failed generator stops sync and propagates through the orchestrator', root => {
  const target = install(root);
  fs.writeFileSync(path.join(target, 'generate-section-index.mjs'), 'process.exit(23);\n');
  fs.writeFileSync(path.join(root, '.ultra-doc.config.json'), '{}');
  const result = run(path.join(target, 'orchestrator.mjs'), root, { ULTRA_DOC_AUTO_ACTION: 'sync' });
  assert.notStrictEqual(result.status, 0, 'child failure must reach caller');
  assert(!result.stdout.includes('Sync Complete'), 'failed sync must not claim success');
  assert(!fs.existsSync(path.join(root, 'reports/ultra-doc-summary.md')), 'reporting must not run after failed prerequisites');
});

test('a missing required generator fails the standalone sync', root => {
  const target = install(root);
  fs.unlinkSync(path.join(target, 'generate-section-index.mjs'));
  const result = run(path.join(target, 'sync-doc-metadata.mjs'), root);
  assert.notStrictEqual(result.status, 0, 'missing script must fail sync');
  assert(!result.stdout.includes('Sync Complete'));
});

if (failures) process.exitCode = 1;
