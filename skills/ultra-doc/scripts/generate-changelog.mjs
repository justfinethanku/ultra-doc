#!/usr/bin/env node

import fs from 'fs';
import projectFs from './project-fs.mjs';
import path from 'path';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CHANGELOG_DIR = path.join(process.cwd(), 'changelog');

if (!fs.existsSync(CHANGELOG_DIR)) {
    projectFs.mkdirSync(CHANGELOG_DIR, { recursive: true });
}

function formatGitPath(byteString) {
    const bytes = Buffer.from(byteString, 'latin1');
    const name = bytes.toString('utf8');
    if (Buffer.from(name, 'utf8').equals(bytes)) {
        return JSON.stringify(name).slice(1, -1);
    }
    return JSON.stringify(byteString).slice(1, -1)
        .replace(/[\x80-\xff]/g, byte => '\\x' + byte.charCodeAt(0).toString(16));
}

function getChangedFiles() {
    try {
        const tracked = execSync('git diff --name-only -z HEAD', { encoding: 'latin1' })
            .split('\0')
            .filter(Boolean);
        const untracked = execSync('git ls-files --others --exclude-standard -z', { encoding: 'latin1' })
            .split('\0')
            .filter(Boolean);

        return [...new Set([...tracked, ...untracked])]
            .filter(line => line.includes('context_for_llms/') || line.includes('context_for_humans/'));
    } catch (error) {
        return [];
    }
}

function generateChangelog() {
    console.log('📜 Generating Changelog Entry...\n');

    const changedFiles = getChangedFiles();

    if (changedFiles.length === 0) {
        console.log('  No documentation changes detected.');
        return;
    }

    const today = new Date().toISOString().split('T')[0];
    const changelogFile = path.join(CHANGELOG_DIR, `docs-${today}.md`);

    let content = '';
    if (!fs.existsSync(changelogFile)) {
        content = `# Documentation Changelog: ${today}\n\n`;
    } else {
        content = projectFs.readFileSync(changelogFile, 'utf-8') + '\n';
    }

    const timestamp = new Date().toLocaleTimeString();
    content += `## Update at ${timestamp}\n\n`;
    content += `**Files Changed:**\n`;

    for (const file of changedFiles) {
        const displayPath = formatGitPath(file);
        content += `- \`${displayPath}\`\n`;
    }

    content += '\n---\n';

    projectFs.writeFileSync(changelogFile, content, 'utf-8');
    console.log(`  ✓ Changelog updated: ${path.relative(process.cwd(), changelogFile)}`);
}

generateChangelog();
