import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions, releaseVersion, distTag } from '../scripts/release.mjs';

test('release versions are deterministic per push and increase with run number', () => {
  assert.equal(releaseVersion('0.4.0', '1'), '0.4.1');
  assert.equal(releaseVersion('0.4.0', '19'), '0.4.19');
  assert.equal(releaseVersion('1.0.2', '19'), '1.0.21');
  assert.equal(releaseVersion('0.4.0', '19'), releaseVersion('0.4.0', '19'));
  for (const bad of ['0','-1','1.2','abc','999999999999999999999']) assert.throws(() => releaseVersion('0.4.0', bad));
  for (const bad of ['0.4','0.4.0-beta.1','01.4.0','9.0.999999999999999999999']) assert.throws(() => releaseVersion(bad, '1'));
});
test('a late or retried older build cannot move latest backward', () => {
  assert.equal(compareVersions('0.4.10', '0.4.9'), 1);
  assert.equal(compareVersions('1.0.0', '0.8.99'), 1);
  assert.equal(distTag('0.4.2', '0.4.3', '2'), 'build-2');
  assert.equal(distTag('0.4.3', '0.4.2', '3'), 'latest');
  assert.equal(distTag('0.4.3', '0.4.3', '3'), 'latest');
  assert.equal(distTag('0.4.1', '', '1'), 'latest');
  assert.equal(distTag('0.4.1', '0.0.0-stage', '1'), 'latest');
});
