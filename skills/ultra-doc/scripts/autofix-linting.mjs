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
  let fixed = content;
  let madeChanges = false;

  const pattern = /```\n([\s\S]*?)```/g;
  const matches = [];
  let match;

  while ((match = pattern.exec(content)) !== null) {
    matches.push({
      fullMatch: match[0],
      code: match[1],
      index: match.index
    });
  }

  for (const m of matches.reverse()) {
    const detectedLang = detectLanguage(m.code);

    if (detectedLang) {
      const replacement = `\`\`\`${detectedLang}\n${m.code}\`\`\``;
      fixed = fixed.substring(0, m.index) + replacement + fixed.substring(m.index + m.fullMatch.length);

      fixes.fixDetails.push({
        type: 'code-block-language',
        description: `Added language tag: ${detectedLang}`,
        before: '```',
        after: `\`\`\`${detectedLang}`
      });

      madeChanges = true;
    }
  }

  return madeChanges ? fixed : content;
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
    if (!fenced) lines[index] = line.replace(/[ \t]+(?=\r?$)/, '');
  }
  return lines.join('\n');
}

function normalizeListMarkers(content) {
  const lines = content.split('\n');
  const markers = { '-': [], '*': [] };
  const pattern = /^([ \t]*)([-*])[ \t]+(?=\S)/;
  for (const { index, line, fenced } of markdownLines(lines)) {
    if (fenced) continue;
    const match = line.match(pattern);
    if (match) markers[match[2]].push(index);
  }

  const preferredMarker = markers['-'].length >= markers['*'].length ? '-' : '*';
  const changes = markers[preferredMarker === '-' ? '*' : '-'];
  if (!changes.length) return content;

  for (const index of changes) {
    lines[index] = lines[index].replace(pattern, `$1${preferredMarker} `);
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
