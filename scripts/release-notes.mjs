// Builds the GitHub Release text:
//   node scripts/release-notes.mjs <version> [previous tag]
// = the CHANGELOG.md section for <version> (if any)
// + the commits since the previous release
// + RELEASE_NOTES.md (download and install instructions).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

export function changelogSection(changelog, version) {
  const lines = changelog.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^##\\s+v?${version.replace(/\./g, '\\.')}\\b`).test(l));
  if (start < 0) return '';
  let end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
  if (end < 0) end = lines.length;
  return lines.slice(start + 1, end).join('\n').trim();
}

export function commitList(log) {
  return log
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^- (Release \d|Merge |probe)/i.test(l))
    .join('\n');
}

function main() {
  const [version, prev] = process.argv.slice(2);
  if (!version) throw new Error('usage: release-notes.mjs <version> [previous tag]');
  const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
  const parts = [];

  const section = changelogSection(read('CHANGELOG.md'), version);
  if (section) parts.push(`## v${version} — yenilikler\n\n${section}`);

  const range = prev ? [`${prev}..HEAD`] : ['-n', '30', 'HEAD'];
  const log = execFileSync('git', ['log', '--no-merges', '--pretty=- %s (%h)', ...range], { encoding: 'utf8' });
  const commits = commitList(log);
  if (commits) parts.push(`### Değişiklikler${prev ? ` (${prev} sürümünden bu yana)` : ''}\n\n${commits}`);

  parts.push(read('RELEASE_NOTES.md').trim());
  process.stdout.write(parts.filter(Boolean).join('\n\n---\n\n') + '\n');
}

if (import.meta.url === `file://${process.argv[1]}`) main();
