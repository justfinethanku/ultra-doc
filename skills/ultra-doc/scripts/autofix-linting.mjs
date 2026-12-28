#!/usr/bin/env node

import fs from 'fs';
import projectFs from './project-fs.mjs';
import { markdownLines } from './markdown-fence.mjs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DOCS_DIR = path.join(process.cwd(), 'context_for_llms');

const fixes = {
  filesModified: [],
  totalFixes: 0,
  fixDetails: []
};

function fixHeadingStructure(content) {
  const lines = content.split('\n');
  const fixedLines = [];
  let lastLevel = 0;
  let madeChanges = false;

  for (const { index: i, line, fenced } of markdownLines(lines)) {
    const headingMatch = !fenced && line.match(/^(#{1,6})\s+(.+)$/);

    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2];

      if (level > lastLevel + 1 && lastLevel > 0) {
        const intermediateLevel = lastLevel + 1;
        const intermediateLine = '#'.repeat(intermediateLevel) + ' ' + text + ' (Section)';

        fixes.fixDetails.push({
          type: 'heading-structure',
          line: i + 1,
          before: line,
          after: `${intermediateLine}\n${line}`,
          description: 'Added missing intermediate heading level'
        });

        fixedLines.push(intermediateLine);
        madeChanges = true;
      }

      lastLevel = level;
    }

    fixedLines.push(line);
  }

  return madeChanges ? fixedLines.join('\n') : content;
}

function addCodeBlockLanguages(content) {
  const lines = content.split('\n');
  let start = null;

  for (const { index, openingMarker, unlabeledBackticks, closesFence } of markdownLines(lines)) {
    if (openingMarker) start = unlabeledBackticks ? { index, marker: openingMarker } : null;
    if (!closesFence || start === null) continue;

    const detectedLang = detectLanguage(lines.slice(start.index + 1, index).join('\n').trimStart());
    if (detectedLang) {
      const { marker } = start;
      lines[start.index] = lines[start.index].replace(marker, marker + detectedLang);
      fixes.fixDetails.push({
        type: 'code-block-language',
        description: `Added language tag: ${detectedLang}`,
        before: marker,
        after: marker + detectedLang
      });
    }
    start = null;
  }

  return lines.join('\n');
}

function detectLanguage(code) {
  if (code.match(/\b(const|let|var|function|=>|import|require|export)\b/)) {
    if (code.includes('interface ') || code.includes(': ')) {
      return 'typescript';
    }
    return 'javascript';
  }

  if (code.match(/\b(def|class|import|from|if __name__|print\()\b/)) {
    return 'python';
  }

  if (code.match(/^(npm|yarn|pnpm|git|cd|ls|mkdir|rm|cp|mv|chmod)/m)) {
    return 'bash';
  }

  if (code.trim().startsWith('{') && code.includes('"')) {
    try {
      JSON.parse(code);
      return 'json';
    } catch {
    }
  }

  if (code.match(/^\w+:\s*$/m) && !code.includes('{')) {
    return 'yaml';
  }

  if (code.match(/\b(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|FROM|WHERE)\b/i)) {
    return 'sql';
  }

  return null;
}

function fixTrailingWhitespace(content) {
  const lines = content.split('\n');
  for (const { index, line, fenced } of markdownLines(lines)) {
    if (fenced || /^(?: {4}| {0,3}\t)/.test(line)) continue;
    if (/^ {0,3}(?:[-+*]|\d{1,9}[.)])(?: {5}|[ \t]*\t)/.test(line)) continue;
    lines[index] = line.replace(/[ \t]+(?=\r?$)/, '');
  }
  return lines.join('\n');
}

function hasIndentedContinuation(lines, index) {
  let next = index + 1;
  while (next < lines.length && !lines[next].trim()) next++;
  return /^[ \t]/.test(lines[next] || '');
}

function normalizeListMarkers(content) {
  const lines = content.split('\n');
  const markers = { '-': [], '*': [] };
  const pattern = /^( {0,3})([-*])([ \t]+)(?=\S)/;
  for (const { index, line, fenced, openingMarker } of markdownLines(lines)) {
    if (fenced && !openingMarker) continue;
    const match = line.match(pattern);
    if (match) markers[match[2]].push({ index, indent: match[1], gap: match[3] });
  }

  const preferredMarker = markers['-'].length >= markers['*'].length ? '-' : '*';
  const changes = markers[preferredMarker === '-' ? '*' : '-'];
  if (!changes.length) return content;

  for (const { index, indent, gap } of changes) {
    const preserve = gap.length > 4 || gap.includes('\t') || hasIndentedContinuation(lines, index);
    const rest = lines[index].slice(indent.length + 1 + gap.length);
    lines[index] = indent + preferredMarker + (preserve ? gap : ' ') + rest;
  }
  fixes.fixDetails.push({
    type: 'list-markers',
    description: `Normalized list markers to ${preferredMarker}`,
    count: changes.length
  });
  return lines.join('\n');
}

function fixHeadingSpacing(content) {
  const lines = content.split('\n');
  const spaced = [];
  for (const { index, line, fenced } of markdownLines(lines)) {
    if (!fenced && /^#{1,6}[ \t]+/.test(line) && index && lines[index - 1].trim()) {
      spaced.push(lines[index - 1].endsWith('\r') ? '\r' : '');
    }
    spaced.push(line);
  }
  return spaced.join('\n');
}

function fixHeadingNormalization(content) {
  const lines = content.split('\n');
  const fixedLines = [];
  let madeChanges = false;

  for (const { index: i, line, fenced } of markdownLines(lines)) {
    let newLine = line;

    const boldMatch = !fenced && line.match(/^\*\*([A-Za-z ]+):\*\*$/);
    if (boldMatch) {
      newLine = `## ${boldMatch[1]}`;
      fixes.fixDetails.push({
        type: 'heading-normalization',
        line: i + 1,
        before: line,
        after: newLine,
        description: 'Normalized bold text to H2 heading'
      });
      madeChanges = true;
    }

    const h3Match = !fenced && line.match(/^###\s+(.*File Structure.*)$/);
    if (h3Match) {
      newLine = `## ${h3Match[1]}`;
      fixes.fixDetails.push({
        type: 'heading-normalization',
        line: i + 1,
        before: line,
        after: newLine,
        description: 'Promoted H3 File Structure to H2'
      });
      madeChanges = true;
    }

    fixedLines.push(newLine);
  }

  return madeChanges ? fixedLines.join('\n') : content;
}

function processFile(filePath) {
  console.log(`Processing: ${path.basename(filePath)}`);

  let content = projectFs.readFileSync(filePath, 'utf-8');
  const originalContent = content;
  let fileFixCount = 0;

  const fixedHeadingStructure = fixHeadingStructure(content);
  if (fixedHeadingStructure !== content) {
    content = fixedHeadingStructure;
    fileFixCount++;
  }

  const fixedCodeBlocks = addCodeBlockLanguages(content);
  if (fixedCodeBlocks !== content) {
    content = fixedCodeBlocks;
    fileFixCount++;
  }

  const fixedWhitespace = fixTrailingWhitespace(content);
  if (fixedWhitespace !== content) {
    content = fixedWhitespace;
    fileFixCount++;
  }

  const fixedLists = normalizeListMarkers(content);
  if (fixedLists !== content) {
    content = fixedLists;
    fileFixCount++;
  }

  const fixedSpacing = fixHeadingSpacing(content);
  if (fixedSpacing !== content) {
    content = fixedSpacing;
    fileFixCount++;
  }

  const fixedNormalization = fixHeadingNormalization(content);
  if (fixedNormalization !== content) {
    content = fixedNormalization;
    fileFixCount++;
  }

  if (content !== originalContent) {
    projectFs.writeFileSync(filePath, content);
    fixes.filesModified.push(path.relative(process.cwd(), filePath));
    fixes.totalFixes += fileFixCount;
    console.log(`  ✓ Fixed ${fileFixCount} issues`);
  } else {
    console.log(`  ✓ No fixes needed`);
  }
}

function autofixLinting() {
  console.log('🔧 Auto-fixing documentation linting issues...\n');

  if (!fs.existsSync(DOCS_DIR)) {
    console.error(`❌ Documentation directory not found: ${DOCS_DIR}`);
    process.exit(1);
  }

  const files = projectFs.readdirSync(DOCS_DIR)
    .filter(f => f.endsWith('.md'))
    .map(f => path.join(DOCS_DIR, f));

  if (files.length === 0) {
    console.log('No markdown files found to fix.');
    return;
  }

  for (const file of files) {
    processFile(file);
  }

  console.log(`\n✓ Auto-fix Complete:`);
  console.log(`  Files modified: ${fixes.filesModified.length}`);
  console.log(`  Total fixes applied: ${fixes.totalFixes}`);

  if (fixes.filesModified.length > 0) {
    console.log(`\n  Modified files:`);
    for (const file of fixes.filesModified) {
      console.log(`    - ${file}`);
    }
  }

  const reportPath = path.join(DOCS_DIR, 'AUTOFIX_REPORT.json');
  projectFs.writeFileSync(reportPath, JSON.stringify(fixes, null, 2));
  console.log(`\n✓ Fix report saved: ${reportPath}`);
}

try {
  autofixLinting();
} catch (error) {
  console.error('❌ Error during auto-fix:', error.message);
  process.exit(1);
}
