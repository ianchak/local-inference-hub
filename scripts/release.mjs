import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function stableVersion(value) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)) {
    throw new Error('Expected a stable major.minor.patch version');
  }
  const numbers = value.split('.').map(Number);
  if (!numbers.every(Number.isSafeInteger)) throw new Error('Version number exceeds safe integer range');
  return numbers;
}
export function releaseVersion(base, runNumber) {
  const [major, minor, patch] = stableVersion(base);
  if (!/^[1-9]\d*$/.test(String(runNumber))) throw new Error('Invalid workflow run number');
  const next = patch + Number(runNumber);
  if (!Number.isSafeInteger(next)) throw new Error('Invalid release patch version');
  return [major, minor, next].join('.');
}
export function compareVersions(first, second) {
  const a = stableVersion(first), b = stableVersion(second);
  for (let i=0; i<3; i++) if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  return 0;
}
export function distTag(version, latest, runNumber) {
  if (!/^[1-9]\d*$/.test(String(runNumber))) throw new Error('Invalid workflow run number');
  stableVersion(version);
  // npm reserves this placeholder for a newly staged/trusted package with no public release.
  return latest === '' || latest === '0.0.0-stage' || compareVersions(version, latest) >= 0 ? 'latest' : 'build-' + runNumber;
}
export function integrity(file) {
  return 'sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64');
}
export function prepareVersion(runNumber, sha) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Invalid release source commit SHA');
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  if (pkg.name !== 'local-inference-hub' || lock.name !== pkg.name || lock.version !== pkg.version || lock.packages[''].version !== pkg.version)
    throw new Error('Package and lockfile version mismatch');
  const version = releaseVersion(pkg.version, runNumber);
  pkg.version = version;
  pkg.gitHead = sha;
  lock.version = version;
  lock.packages[''].version = version;
  writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n');
  writeFileSync('package-lock.json', JSON.stringify(lock, null, 2) + '\n');
  return version;
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'prepare' && args.length === 2) console.log(prepareVersion(...args));
  else if (command === 'tag' && args.length === 3) console.log(distTag(...args));
  else if (command === 'integrity' && args.length === 1) console.log(integrity(args[0]));
  else throw new Error('Invalid release command');
}
