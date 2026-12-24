// Round-trip fidelity test on the real model template
// (sdcard/c480x272/TEMPLATES/1.Wizard/1.Plane.yml, 3-space indent, no checksum:
// model YAML files carry none).
//
// Injections (deterministic):
//   - 2 full comment lines prepended at the top
//   - 1 end-of-line comment appended to the first line
//   - 1 comment line + 1 unknown top-level key appended at the end
// Then: parseDocument -> toString({ indent: 3 }) and measure the damage.

import { readFileSync, realpathSync } from 'node:fs';
import assert from 'node:assert/strict';
import { parseDocument } from 'yaml';

const TEMPLATE_PATH =
  process.env.HOME +
  '/workspace/edgetx-research/sdcard/sdcard/c480x272/TEMPLATES/1.Wizard/1.Plane.yml';

const realPath = realpathSync(TEMPLATE_PATH);
const original = readFileSync(realPath, 'utf8');
const originalBytes = Buffer.byteLength(original, 'utf8');

// --- inject ---
const lines = original.split('\n');
lines[0] = `${lines[0]} # spike: injected end-of-line comment`;
const injected = [
  '# spike: injected comment line 1',
  '# spike: injected comment line 2',
  lines.join('\n').replace(/\n$/, ''),
  '# spike: injected comment before unknown key',
  'spikeUnknownKey: 4242',
  '',
].join('\n');
const injectedBytes = Buffer.byteLength(injected, 'utf8');

// --- round trip via the eemeli Document API ---
const doc = parseDocument(injected);
assert.equal(doc.errors.length, 0, `parse errors: ${doc.errors}`);
const output = doc.toString({ indent: 3 });
const outputBytes = Buffer.byteLength(output, 'utf8');

// --- line diff (LCS-based; counts inserted + deleted lines) ---
function diffLineCount(a, b) {
  const A = a.split('\n');
  const B = b.split('\n');
  const dp = Array.from({ length: A.length + 1 }, () => new Uint32Array(B.length + 1));
  for (let i = A.length - 1; i >= 0; i--) {
    for (let j = B.length - 1; j >= 0; j--) {
      dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const lcs = dp[0][0];
  return { deleted: A.length - lcs, inserted: B.length - lcs, total: A.length + B.length - 2 * lcs };
}
const diff = diffLineCount(injected, output);

// --- what survived? ---
const commentLinesIn = (injected.match(/# spike:/g) || []).length;
const commentLinesOut = (output.match(/# spike:/g) || []).length;
const unknownKeyValue = doc.get('spikeUnknownKey');

// Semantic equality: parse both sides to plain JS and deep-compare.
const semIn = parseDocument(injected).toJS();
const semOut = parseDocument(output).toJS();
assert.deepEqual(semOut, semIn);

console.log(`template (resolved): ${realPath}`);
console.log(`original template : ${originalBytes} bytes, ${original.split('\n').length - 1} lines`);
console.log(`injected input    : ${injectedBytes} bytes`);
console.log(`round-trip output : ${outputBytes} bytes`);
console.log(`differing lines   : ${diff.total} (deleted ${diff.deleted} / inserted ${diff.inserted})`);
console.log(`injected comments : ${commentLinesIn} in -> ${commentLinesOut} out`);
console.log(`unknown key       : spikeUnknownKey = ${unknownKeyValue} (survived: ${unknownKeyValue === 4242})`);
console.log('semantic equality : OK (deep-equal after re-parse)');

assert.equal(commentLinesOut, commentLinesIn, 'an injected comment was lost');
assert.equal(unknownKeyValue, 4242, 'unknown key lost or changed');
console.log('ROUND-TRIP ASSERTIONS PASSED');
