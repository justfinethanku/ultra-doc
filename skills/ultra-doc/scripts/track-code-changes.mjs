#!/usr/bin/env node

import fs from 'fs';
import projectFs from './project-fs.mjs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DOCS_DIR = path.join(process.cwd(), 'context_for_llms');
const CODE_POINTERS_FILE = path.join(DOCS_DIR, 'CODE_POINTERS.json');
const DOC_STATE_FILE = path.join(DOCS_DIR, 'DOC_STATE.json');

function isGitRepo() {
  try {
    execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function getFileChanges(since = '7 days ago') {
  try {
    const output = execFileSync('git',
      ['log', `--since=${since}`, '--name-only', '--no-renames', '-z', '--format=%x00%H%x00%at%x00%s'],
      { encoding: 'utf-8' }
    );

    const changes = new Map();
    const fields = output.split('\0');
    let currentCommit = null;
    let firstPath = false;

    for (let i = 0; i < fields.length; i++) {
      const field = fields[i];
      if (field === '' && i + 3 < fields.length) {
        const hash = fields[++i];
        const timestamp = fields[++i];
        const message = fields[++i];
        currentCommit = {
          hash,
          timestamp: Number(timestamp) * 1000,
          message
        };
        firstPath = true;
      } else if (field && currentCommit) {
        // Git inserts one newline between the commit header and its first path.
        const file = firstPath ? field.slice(1) : field;
        firstPath = false;
        if (!changes.has(file)) {
          changes.set(file, []);
        }
        changes.get(file).push(currentCommit);
      }
    }

    return changes;
  } catch (error) {
    console.error('Error getting git changes:', error.message);
    return new Map();
  }
}

function analyzeChangeImpact(filePath, commits) {
  try {
    const firstCommit = commits[0].hash;
    const lastCommit = commits[commits.length - 1].hash;

    const diff = execFileSync('git',
      ['--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', lastCommit, firstCommit, '--', filePath],
      { encoding: 'utf-8' }
    );

    const linesAdded = (diff.match(/^\+[^+]/gm) || []).length;
    const linesRemoved = (diff.match(/^-[^-]/gm) || []).length;
    const totalLines = linesAdded + linesRemoved;

    let changeType = 'modified';
    if (linesAdded > 0 && linesRemoved === 0) changeType = 'added';
    if (linesRemoved > 0 && linesAdded === 0) changeType = 'deleted';

    let impact = 'low';
    if (totalLines > 100) impact = 'high';
    else if (totalLines > 20) impact = 'medium';

    const hasBreakingChange = diff.match(/export|function.*\(|class\s+\w+|interface\s+\w+/) !== null;
    if (hasBreakingChange) impact = 'high';

    return {
      changeType,
      linesAdded,
      linesRemoved,
      totalLines,
      impact,
      hasBreakingChange
    };
  } catch (error) {
    return {
      changeType: 'modified',
      linesAdded: 0,
      linesRemoved: 0,
      totalLines: 0,
      impact: 'unknown'
    };
  }
}

function trackCodeChanges() {
  console.log('📊 Tracking code changes...\n');

  if (!isGitRepo()) {
    console.log('⚠️  Not a git repository. Using file modification times instead.');
    return trackViaFileTimes();
  }

  let codePointers = {};
  if (fs.existsSync(CODE_POINTERS_FILE)) {
    const overlay = JSON.parse(projectFs.readFileSync(CODE_POINTERS_FILE, 'utf-8'));
    codePointers = overlay.pointers || overlay;
  }

  let docState = { files: {} };
  if (fs.existsSync(DOC_STATE_FILE)) {
    docState = JSON.parse(projectFs.readFileSync(DOC_STATE_FILE, 'utf-8'));
  }

  const changes = getFileChanges('30 days ago');

  const docsBySource = new Map();
  for (const [key, value] of Object.entries(codePointers)) {
    if (!Array.isArray(value.files)) continue;
    const docFile = key.split('#')[0];
    for (const codeFile of value.files) {
      if (!changes.has(codeFile)) continue;
      if (!docsBySource.has(codeFile)) docsBySource.set(codeFile, new Set());
      docsBySource.get(codeFile).add(docFile);
    }
  }

  const report = {
    generated: new Date().toISOString(),
    changes_since: '30 days ago',
    total_code_changes: changes.size,
    affected_docs: []
  };

  for (const [filePath, commits] of changes) {
    const affectedDocs = docsBySource.get(filePath);

    if (affectedDocs) {
      const analysis = analyzeChangeImpact(filePath, commits);

      report.affected_docs.push({
        code_file: filePath,
        change_type: analysis.changeType,
        lines_changed: analysis.totalLines,
        affected_documentation: Array.from(affectedDocs),
        impact: analysis.impact,
        breaking_change: analysis.hasBreakingChange,
        most_recent_commit: {
          hash: commits[0].hash.substring(0, 7),
          message: commits[0].message,
          timestamp: new Date(commits[0].timestamp).toISOString()
        }
      });

      for (const docFile of affectedDocs) {
        const docPath = `context_for_llms/${docFile}`;
        if (docState.files[docPath]) {
          docState.files[docPath].validationNeeded = true;
          docState.files[docPath].lastCodeChange = new Date(commits[0].timestamp).toISOString();
          docState.files[docPath].status = 'stale';
        }
      }
    }
  }

  const impactOrder = { high: 0, medium: 1, low: 2, unknown: 3 };
  report.affected_docs.sort((a, b) => impactOrder[a.impact] - impactOrder[b.impact]);

  if (Object.keys(docState.files).length > 0) {
    projectFs.writeFileSync(DOC_STATE_FILE, JSON.stringify(docState, null, 2));
    console.log('✓ Updated DOC_STATE.json with validation flags');
  }

  const reportPath = path.join(DOCS_DIR, 'CODE_CHANGES.json');
  projectFs.writeFileSync(reportPath, JSON.stringify(report, null, 2));

  console.log(`✓ Tracked ${changes.size} code file changes`);
  console.log(`✓ Found ${report.affected_docs.length} documentation files affected`);
  console.log(`\n✓ CODE_CHANGES.json generated: ${reportPath}`);

  if (report.affected_docs.length > 0) {
    console.log('\n⚠️  Documentation may need updating for:');
    for (const item of report.affected_docs.slice(0, 5)) {
      console.log(`  - ${item.code_file} (${item.impact} impact)`);
    }
  }
}

function trackViaFileTimes() {
  console.log('Using file modification times for tracking...\n');

  let codePointers = {};
  if (fs.existsSync(CODE_POINTERS_FILE)) {
    const overlay = JSON.parse(projectFs.readFileSync(CODE_POINTERS_FILE, 'utf-8'));
    codePointers = overlay.pointers || overlay;
  }

  let docState = { files: {} };
  if (fs.existsSync(DOC_STATE_FILE)) {
    docState = JSON.parse(projectFs.readFileSync(DOC_STATE_FILE, 'utf-8'));
  }

  let changesFound = 0;

  for (const [key, value] of Object.entries(codePointers)) {
    if (!value.files) continue;

    const docFile = key.split('#')[0];
    const docPath = `context_for_llms/${docFile}`;

    for (const codeFile of value.files) {
      const fullPath = path.join(process.cwd(), codeFile);

      if (fs.existsSync(fullPath)) {
        const codeStats = projectFs.statSync(fullPath);
        const codeModTime = codeStats.mtime;

        const docFullPath = path.join(process.cwd(), docPath);
        if (fs.existsSync(docFullPath)) {
          const docStats = projectFs.statSync(docFullPath);
          const docModTime = docStats.mtime;

          if (codeModTime > docModTime) {
            if (docState.files[docPath]) {
              docState.files[docPath].validationNeeded = true;
              docState.files[docPath].lastCodeChange = codeModTime.toISOString();
              docState.files[docPath].status = 'stale';
              changesFound++;
            }
          }
        }
      }
    }
  }

  if (changesFound > 0) {
    projectFs.writeFileSync(DOC_STATE_FILE, JSON.stringify(docState, null, 2));
    console.log(`✓ Found ${changesFound} potentially stale documentation files`);
    console.log('✓ Updated DOC_STATE.json');
  } else {
    console.log('✓ No stale documentation detected');
  }
}

try {
  trackCodeChanges();
} catch (error) {
  console.error('❌ Error tracking code changes:', error.message);
  process.exit(1);
}
