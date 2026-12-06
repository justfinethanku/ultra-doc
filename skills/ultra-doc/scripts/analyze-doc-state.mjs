#!/usr/bin/env node

import fs from 'fs';
import projectFs from './project-fs.mjs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ROOT_DIR = process.cwd();
const DOCS_DIR = path.join(ROOT_DIR, 'context_for_llms');
const CODE_POINTERS_FILE = path.join(DOCS_DIR, 'CODE_POINTERS.json');
const RELATIONSHIPS_FILE = path.join(DOCS_DIR, 'RELATIONSHIPS.json');
const OUTPUT_FILE = path.join(DOCS_DIR, 'DOC_STATE.json');

function getFileModTime(filePath) {
  try {
    const stats = projectFs.statSync(filePath);
    return stats.mtime.toISOString();
  } catch (error) {
    return null;
  }
}

function daysBetween(date1, date2) {
  const d1 = new Date(date1);
  const d2 = new Date(date2);
  const diffTime = Math.abs(d2 - d1);
  return Math.ceil(diffTime / (1000 * 60 * 60 * 24));
}

function analyzeMarkdownFile(filePath) {
  const content = projectFs.readFileSync(filePath, 'utf-8');
  const lines = content.split('\n');

  const headings = lines.filter(line => line.trim().startsWith('#'));
  const sectionCount = headings.length;

  const wordCount = content.split(/\s+/).length;
  const codeBlocks = (content.match(/```/g) || []).length / 2;

  let completeness = 0;
  if (sectionCount > 0) completeness += 0.3;
  if (wordCount > 200) completeness += 0.3;
  if (codeBlocks > 0) completeness += 0.2;
  if (wordCount > 500) completeness += 0.2;

  return {
    sectionCount,
    wordCount,
    codeBlockCount: codeBlocks,
    completeness: Math.min(1.0, completeness)
  };
}

function calculateStaleRisk(docUpdateTime, codeChangeTime) {
  if (!codeChangeTime) return 'none';

  const docDate = new Date(docUpdateTime);
  const codeDate = new Date(codeChangeTime);

  if (docDate >= codeDate) return 'none';

  const daysSinceCodeChange = daysBetween(codeDate, new Date());
  const daysSinceDocUpdate = daysBetween(docUpdateTime, codeChangeTime);

  if (daysSinceDocUpdate > 30) return 'critical';
  if (daysSinceDocUpdate > 7) return 'high';
  if (daysSinceDocUpdate > 3) return 'medium';
  return 'low';
}

function analyzeDocState() {
  console.log('📊 Analyzing documentation state...\n');

  if (!fs.existsSync(DOCS_DIR)) {
    console.error(`❌ Documentation directory not found: ${DOCS_DIR}`);
    process.exit(1);
  }

  let codePointers = {};
  if (fs.existsSync(CODE_POINTERS_FILE)) {
    codePointers = JSON.parse(projectFs.readFileSync(CODE_POINTERS_FILE, 'utf-8'));
  }
  const pointerEntries = codePointers.pointers || codePointers;

  let relationships = { nodes: [], edges: [] };
  if (fs.existsSync(RELATIONSHIPS_FILE)) {
    relationships = JSON.parse(projectFs.readFileSync(RELATIONSHIPS_FILE, 'utf-8'));
  }

  const docToSources = {};
  for (const [key, data] of Object.entries(pointerEntries)) {
    const [docFile] = key.split('#');
    if (!docToSources[docFile]) docToSources[docFile] = [];
    if (Array.isArray(data.files)) {
      docToSources[docFile].push(...data.files);
    }
  }

  const files = projectFs.readdirSync(DOCS_DIR)
    .filter(f => f.endsWith('.md') && f !== 'INDEX.md')
    .map(f => path.join(DOCS_DIR, f));

  const state = {
    generated: new Date().toISOString(),
    version: '2.0.0',
    files: {},
    metrics: {
      total_docs: files.length,
      complete_docs: 0,
      incomplete_docs: 0,
      stale_docs: 0,
      accuracy_score: 1.0,
      coverage_percentage: 0,
      total_relationships: relationships.edges.length
    },
    priorities: []
  };

  for (const filePath of files) {
    const relativePath = path.relative(ROOT_DIR, filePath);
    const fileName = path.basename(filePath);

    const lastUpdated = getFileModTime(filePath);
    const analysis = analyzeMarkdownFile(filePath);

    const linkedFiles = docToSources[fileName] || [];
    let lastCodeChange = null;

    for (const codeFile of linkedFiles) {
      const codeFilePath = path.join(ROOT_DIR, codeFile);
      const modTime = getFileModTime(codeFilePath);
      if (modTime && (!lastCodeChange || modTime > lastCodeChange)) {
        lastCodeChange = modTime;
      }
    }

    const staleRisk = calculateStaleRisk(lastUpdated, lastCodeChange);
    const status = staleRisk === 'none' || staleRisk === 'low' ? 'current' : 'stale';

    if (analysis.completeness >= 0.7) {
      state.metrics.complete_docs++;
    } else {
      state.metrics.incomplete_docs++;
    }

    if (status === 'stale') {
      state.metrics.stale_docs++;
    }

    state.files[relativePath] = {
      status,
      completeness: analysis.completeness,
      lastUpdated,
      linkedFiles,
      lastCodeChange,
      validationNeeded: status === 'stale',
      sectionCount: analysis.sectionCount,
      wordCount: analysis.wordCount,
      codeBlockCount: analysis.codeBlockCount,
      staleRisk
    };

    if (analysis.completeness < 0.7) {
      state.priorities.push({
        file: relativePath,
        action: 'enhance',
        reason: `Low completeness score (${Math.round(analysis.completeness * 100)}%)`,
        impact: analysis.completeness < 0.4 ? 'high' : 'medium'
      });
    }

    if (staleRisk === 'critical' || staleRisk === 'high') {
      state.priorities.push({
        file: relativePath,
        action: 'update',
        reason: `Stale documentation (code changed ${lastCodeChange})`,
        impact: staleRisk
      });
    }
  }

  const docsWithPointers = Object.keys(docToSources).length;
  state.metrics.coverage_percentage = files.length > 0
    ? Math.round((docsWithPointers / files.length) * 100)
    : 0;

  const impactOrder = { critical: 0, high: 1, medium: 2, low: 3 };
  state.priorities.sort((a, b) => impactOrder[a.impact] - impactOrder[b.impact]);

  projectFs.writeFileSync(OUTPUT_FILE, JSON.stringify(state, null, 2));

  console.log(`✓ Analyzed ${files.length} documentation files`);
  console.log(`  Complete: ${state.metrics.complete_docs}`);
  console.log(`  Incomplete: ${state.metrics.incomplete_docs}`);
  console.log(`  Stale: ${state.metrics.stale_docs}`);
  console.log(`  Coverage: ${state.metrics.coverage_percentage}%`);
  console.log(`  Relationships: ${state.metrics.total_relationships}`);
  console.log(`\n✓ DOC_STATE.json generated: ${OUTPUT_FILE}`);
}

try {
  analyzeDocState();
} catch (error) {
  console.error('❌ Error analyzing documentation state:', error.message);
  process.exit(1);
}
