import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RATCHET_PATH = path.join(ROOT, '.comment-ratchet.json');

const DIRECTIVE_PATTERNS = [
  /^\s*eslint-(?:disable|enable|env)\b/,
  /^\s*(?:global|exported)\b/,
  /^\s*@ts-(?:expect-error|ignore|nocheck|check)\b/,
  /^\/\s*<reference\b/,
  /^\s*deno-(?:lint-ignore|fmt-ignore)\b/,
  /@jest-environment\b/,
  /^\s*(?:istanbul|c8|v8)\s+ignore\b/,
  /^\s*prettier-ignore\b/,
  /^\s*(?:webpackChunkName|webpackIgnore|@vite-ignore|vite-ignore|turbopack)\b/,
  /@jsx(?:ImportSource|Frag|Runtime)?\b/,
  /^\s*shellcheck\s+disable=/,
  /(?:^|\W)(?:SPDX-License-Identifier|Copyright\s+\(c\)|MIT License|Apache License)/i,
];

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return', 'case', 'throw', 'in', 'instanceof', 'typeof', 'void', 'delete',
  'new', 'do', 'else', 'of', 'yield', 'await',
]);

function isDirectiveComment(comment) {
  if (comment.type === 'Shebang') return true;
  return DIRECTIVE_PATTERNS.some(pattern => pattern.test(comment.value));
}

function scanJsComments(source) {
  const comments = [];
  const len = source.length;
  let i = 0;
  let line = 1;
  let col = 0;
  let lastToken = { kind: 'start', value: '' };
  const templateBraceDepths = [];

  function advance() {
    const ch = source[i++];
    if (ch === '\n') {
      line++;
      col = 0;
    } else {
      col++;
    }
    return ch;
  }

  function regexAllowed() {
    if (lastToken.kind === 'start') return true;
    if (lastToken.kind === 'keyword') return REGEX_PRECEDING_KEYWORDS.has(lastToken.value);
    if (lastToken.kind === 'punct') {
      return ![']', ')', '++', '--'].includes(lastToken.value);
    }
    return false;
  }

  function readTemplatePart() {
    while (i < len) {
      const ch = source[i];
      if (ch === '\\') {
        advance();
        if (i < len) advance();
      } else if (ch === '`') {
        advance();
        lastToken = { kind: 'literal', value: '`' };
        return;
      } else if (ch === '$' && source[i + 1] === '{') {
        advance();
        advance();
        templateBraceDepths.push(1);
        lastToken = { kind: 'punct', value: '${' };
        return;
      } else {
        advance();
      }
    }
  }

  if (source.startsWith('#!')) {
    const startLine = line;
    const startCol = col;
    let value = '';
    while (i < len && source[i] !== '\n') value += advance();
    comments.push({ type: 'Shebang', value, startLine, endLine: startLine, startCol });
  }

  while (i < len) {
    const ch = source[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\v') {
      advance();
      continue;
    }

    if (ch === '/' && source[i + 1] === '/') {
      const startLine = line;
      const startCol = col;
      advance();
      advance();
      let value = '';
      while (i < len && source[i] !== '\n') value += advance();
      comments.push({ type: 'Line', value, startLine, endLine: startLine, startCol });
      continue;
    }

    if (ch === '/' && source[i + 1] === '*') {
      const startLine = line;
      const startCol = col;
      advance();
      advance();
      let value = '';
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        value += advance();
      }
      if (i < len) {
        advance();
        advance();
      }
      comments.push({ type: 'Block', value, startLine, endLine: line, startCol });
      continue;
    }

    if (ch === '\'' || ch === '"') {
      const quote = advance();
      while (i < len) {
        const c = advance();
        if (c === '\\' && i < len) advance();
        else if (c === quote) break;
      }
      lastToken = { kind: 'literal', value: quote };
      continue;
    }

    if (ch === '`') {
      advance();
      readTemplatePart();
      continue;
    }

    if (ch === '/' && regexAllowed()) {
      advance();
      let inClass = false;
      while (i < len) {
        const c = advance();
        if (c === '\\' && i < len) advance();
        else if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) break;
      }
      while (i < len && /[a-z]/i.test(source[i])) advance();
      lastToken = { kind: 'literal', value: '/' };
      continue;
    }

    if (ch === '{') {
      advance();
      if (templateBraceDepths.length > 0) {
        templateBraceDepths[templateBraceDepths.length - 1]++;
      }
      lastToken = { kind: 'punct', value: '{' };
      continue;
    }

    if (ch === '}') {
      advance();
      if (templateBraceDepths.length > 0) {
        templateBraceDepths[templateBraceDepths.length - 1]--;
        if (templateBraceDepths[templateBraceDepths.length - 1] === 0) {
          templateBraceDepths.pop();
          readTemplatePart();
          continue;
        }
      }
      lastToken = { kind: 'punct', value: '}' };
      continue;
    }

    if (/[A-Za-z_$]/.test(ch)) {
      let ident = '';
      while (i < len && /[A-Za-z0-9_$]/.test(source[i])) ident += advance();
      const kind = REGEX_PRECEDING_KEYWORDS.has(ident) ? 'keyword' : 'ident';
      lastToken = { kind, value: ident };
      continue;
    }

    if (/[0-9]/.test(ch)) {
      let num = '';
      while (i < len && /[0-9a-fA-FxXoObBn._]/.test(source[i])) num += advance();
      lastToken = { kind: 'literal', value: num };
      continue;
    }

    const two = source.slice(i, i + 2);
    if (two === '++' || two === '--') {
      advance();
      advance();
      lastToken = { kind: 'punct', value: two };
      continue;
    }

    advance();
    lastToken = { kind: 'punct', value: ch };
  }

  return comments;
}

function scanShellComments(source) {
  const comments = [];
  const lines = source.split('\n');
  for (let idx = 0; idx < lines.length; idx++) {
    const text = lines[idx];
    const lineNo = idx + 1;
    if (lineNo === 1 && text.startsWith('#!')) {
      comments.push({ type: 'Shebang', value: text, startLine: 1, endLine: 1, startCol: 0 });
      continue;
    }
    let inSingle = false;
    let inDouble = false;
    for (let j = 0; j < text.length; j++) {
      const ch = text[j];
      if (ch === '\\' && !inSingle) {
        j++;
        continue;
      }
      if (ch === '\'' && !inDouble) {
        inSingle = !inSingle;
        continue;
      }
      if (ch === '"' && !inSingle) {
        inDouble = !inDouble;
        continue;
      }
      if (!inSingle && !inDouble && ch === '#') {
        const prev = j === 0 ? '' : text[j - 1];
        if (j === 0 || /\s/.test(prev)) {
          comments.push({
            type: 'Line',
            value: text.slice(j + 1),
            startLine: lineNo,
            endLine: lineNo,
            startCol: j,
          });
          break;
        }
      }
    }
  }
  return comments;
}

function parseRatchetLimit(entry) {
  if (typeof entry === 'number' && Number.isInteger(entry) && entry >= 0) {
    return { maxComments: entry, maxLines: entry };
  }
  if (Array.isArray(entry) && entry.length === 2 && entry.every(v => Number.isInteger(v) && v >= 0)) {
    return { maxComments: entry[0], maxLines: entry[1] };
  }
  if (entry && typeof entry === 'object') {
    const maxComments = Number(entry.comments ?? 0);
    const maxLines = Number(entry.lines ?? maxComments);
    return { maxComments, maxLines };
  }
  return { maxComments: 0, maxLines: 0 };
}

function countNonDirectiveComments(relPath, source) {
  const all = relPath.endsWith('.sh') ? scanShellComments(source) : scanJsComments(source);
  const nonDirective = all.filter(c => !isDirectiveComment(c));
  const lines = nonDirective.reduce((sum, c) => sum + (c.endLine - c.startLine + 1), 0);
  return { comments: nonDirective.length, lines };
}

function checkSourceAgainstRatchet(relPath, source, ratchetFiles) {
  const { comments, lines } = countNonDirectiveComments(relPath, source);
  if (comments === 0 && lines === 0) return [];
  const { maxComments, maxLines } = parseRatchetLimit(ratchetFiles[relPath] ?? 0);
  const errors = [];
  if (comments > maxComments) {
    errors.push(`${relPath}: ${comments} non-directive comments exceed ratchet limit ${maxComments}`);
  }
  if (lines > maxLines) {
    errors.push(`${relPath}: ${lines} non-directive comment lines exceed ratchet limit ${maxLines}`);
  }
  return errors;
}

function repoCodeFiles(repoRoot = ROOT) {
  const out = execFileSync(
    'git',
    ['-C', repoRoot, 'ls-files', '--cached', '--others', '--exclude-standard', '*.js', '*.mjs', '*.cjs', '*.sh'],
    { encoding: 'utf8' }
  );
  return out
    .split('\n')
    .filter(rel => rel && fs.existsSync(path.join(repoRoot, rel)))
    .sort();
}

function tightenRatchet(repoRoot = ROOT, ratchetPath = RATCHET_PATH) {
  const files = {};
  for (const rel of repoCodeFiles(repoRoot)) {
    const source = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    const { comments, lines } = countNonDirectiveComments(rel, source);
    if (comments === 0 && lines === 0) continue;
    files[rel] = comments === lines ? comments : [comments, lines];
  }
  fs.writeFileSync(ratchetPath, JSON.stringify({ files }, null, 2) + '\n', 'utf8');
}

if (process.argv.includes('--tighten')) {
  tightenRatchet();
  process.exit(0);
}

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS ${name}`);
}

test('repository code files respect .comment-ratchet.json', () => {
  const ratchet = JSON.parse(fs.readFileSync(RATCHET_PATH, 'utf8'));
  const violations = [];
  for (const rel of repoCodeFiles()) {
    const source = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    violations.push(...checkSourceAgainstRatchet(rel, source, ratchet.files || {}));
  }
  assert.deepStrictEqual(violations, []);
});

test('rejects new line and block comments in unlisted files', () => {
  assert.ok(checkSourceAgainstRatchet('new.mjs', 'const x = 1; // tautology\n', {}).length > 0);
  assert.ok(checkSourceAgainstRatchet('new.mjs', '/* banner */\nconst x = 1;\n', {}).length > 0);
  assert.ok(checkSourceAgainstRatchet('new.sh', '#!/bin/bash\n# step 1\necho ok\n', {}).length > 0);
});

test('rejects exceeding comment count and growing one-line records', () => {
  const twoComments = '// one\nconst a = 1;\n// two\nconst b = 2;\n';
  assert.ok(checkSourceAgainstRatchet('mod.mjs', twoComments, { 'mod.mjs': 1 }).some(e => e.includes('comments exceed')));
  const multiLineBlock = '/* line 1\n line 2 */\nconst a = 1;\n';
  assert.ok(checkSourceAgainstRatchet('mod.mjs', multiLineBlock, { 'mod.mjs': 1 }).some(e => e.includes('comment lines exceed')));
});

test('accepts tool directives, URLs, regexes, and template literals', () => {
  const jsSource = [
    '#!/usr/bin/env node',
    '// SPDX-License-Identifier: MIT',
    '// eslint-disable-next-line no-console',
    'const url = "https://example.com//not-a-comment";',
    'const re = /https?:\\/\\/.*/g;',
    'const tpl = `value ${1 + 2} // still string /* nope */`;',
    'const ratio = 10 / 2 / 5;',
  ].join('\n');
  assert.deepStrictEqual(checkSourceAgainstRatchet('mod.mjs', jsSource, {}), []);

  const shSource = [
    '#!/bin/bash',
    '# shellcheck disable=SC2034',
    'COUNT="${#arr[@]}"',
    'echo "https://example.com/#frag"',
  ].join('\n');
  assert.deepStrictEqual(checkSourceAgainstRatchet('mod.sh', shSource, {}), []);
});

test('accepts files within or below their ratchet limit', () => {
  assert.deepStrictEqual(checkSourceAgainstRatchet('mod.mjs', '// kept record\nconst x = 1;\n', { 'mod.mjs': 1 }), []);
  assert.deepStrictEqual(checkSourceAgainstRatchet('mod.mjs', 'const x = 1;\n', { 'mod.mjs': 1 }), []);
});

console.log(`Comment ratchet tests: ${passed} passed, 0 failed`);
