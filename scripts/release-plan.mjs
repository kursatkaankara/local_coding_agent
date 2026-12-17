// Decides whether this CI run publishes a GitHub Release, and with which version.
//
//  - push of a tag vX.Y.Z                      → release X.Y.Z
//  - manual run with a release_tag input       → release that tag
//  - push (or manual run) on the default branch → release automatically when app files changed
//    since the latest release: version = package.json version if it is newer than the latest
//    release, otherwise the latest release with the patch number + 1.
//  - anything else (other branches, pull requests) → no release
//
// Writes release/version/tag/prev to $GITHUB_OUTPUT when set, and prints a summary.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

/** Files that end up in the app or its packaging; docs and CI-only changes do not make a release. */
export const APP_PATHS = [
  'src', 'build', 'package.json', 'package-lock.json', 'electron-builder.yml',
  'scripts/build.mjs', 'scripts/install-mac.sh', 'vite.config.mts', 'tsconfig.json',
];

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)$/;

export function cmp(a, b) {
  const x = SEMVER.exec(a).slice(1).map(Number);
  const y = SEMVER.exec(b).slice(1).map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

export function bumpPatch(v) {
  const [, a, b, c] = SEMVER.exec(v).map(Number);
  return `${a}.${b}.${c + 1}`;
}

/** Pure decision, so it can be tested without git. */
export function plan({ event, ref, defaultBranch, inputTag, tags, pkgVersion, changedSince }) {
  const releaseTags = tags.filter((t) => /^v\d+\.\d+\.\d+$/.test(t)).sort((a, b) => cmp(b, a));
  const last = releaseTags[0] ?? '';
  const prevOf = (version) => releaseTags.find((t) => cmp(t, version) < 0) ?? '';
  const out = (release, version, reason) => ({ release, version, tag: version ? `v${version}` : '', prev: version ? prevOf(version) : last, reason });

  if (ref.startsWith('refs/tags/v') && SEMVER.test(ref.slice(10))) {
    const version = ref.slice(11);
    return out(true, version, 'tag push');
  }
  if (event === 'workflow_dispatch' && inputTag) {
    if (!SEMVER.test(inputTag)) return out(false, '', `invalid release_tag "${inputTag}"`);
    return out(true, inputTag.replace(/^v/, ''), 'manual run with release_tag');
  }
  if ((event === 'push' || event === 'workflow_dispatch') && ref === `refs/heads/${defaultBranch}`) {
    if (last && !changedSince(last)) return out(false, '', `no app changes since ${last}`);
    const version = !last || cmp(pkgVersion, last) > 0 ? pkgVersion : bumpPatch(last);
    if (releaseTags.includes(`v${version}`)) return out(false, '', `v${version} already exists`);
    return out(true, version, last ? `app changed since ${last}` : 'first release');
  }
  return out(false, '', `no release for ${event} on ${ref}`);
}

function main() {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const env = process.env;
  const result = plan({
    event: env.GITHUB_EVENT_NAME ?? '',
    ref: env.GITHUB_REF ?? '',
    defaultBranch: env.DEFAULT_BRANCH ?? '',
    inputTag: (env.INPUT_TAG ?? '').trim(),
    tags: git('tag', '-l', 'v*').split('\n').filter(Boolean),
    pkgVersion: JSON.parse(fs.readFileSync('package.json', 'utf8')).version,
    changedSince: (tag) => git('diff', '--name-only', tag, 'HEAD', '--', ...APP_PATHS) !== '',
  });
  console.log(`release=${result.release} version=${result.version || '-'} prev=${result.prev || '-'} (${result.reason})`);
  if (env.GITHUB_OUTPUT) {
    fs.appendFileSync(env.GITHUB_OUTPUT, Object.entries(result).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
