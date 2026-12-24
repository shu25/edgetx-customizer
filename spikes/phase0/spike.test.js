import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseDocument } from 'yaml';
import { crc16ccittFalse, crc16Update } from './crc16.js';
import { verifyRadioYaml, writeRadioYaml } from './radioYaml.js';

const TEMPLATE_URL = new URL(
  '../../../edgetx-research/sdcard/sdcard/c480x272/TEMPLATES/1.Wizard/1.Plane.yml',
  import.meta.url,
);

// ---------- 1. CRC-16/CCITT-FALSE ----------

test('crc16: standard check value "123456789" -> 0x29B1', () => {
  assert.equal(crc16ccittFalse('123456789'), 0x29b1);
  assert.equal(crc16ccittFalse(Buffer.from('123456789', 'ascii')), 0x29b1);
});

test('crc16: empty input returns the init value', () => {
  assert.equal(crc16ccittFalse(new Uint8Array(0)), 0xffff);
});

test('crc16: chunked computation matches one-shot on the real template bytes', () => {
  const bytes = readFileSync(TEMPLATE_URL);
  const oneShot = crc16ccittFalse(bytes);
  for (const chunkSize of [31, 1, 2, 3, 7, 64, 1024]) {
    let crc = 0xffff;
    for (let off = 0; off < bytes.length; off += chunkSize) {
      crc = crc16Update(crc, bytes.subarray(off, off + chunkSize));
    }
    assert.equal(crc, oneShot, `chunk size ${chunkSize}`);
  }
});

// ---------- 2. radio.yml write / edit / verify ----------

const SYNTHETIC_RADIO_YML = `\
semver: 2.12.0
board: tx16s
volume: 14
backlightMode: 2
backlightBright: 80
contrast: 25
countryCode: jp
imperial: 0
switchWarning: 1
`;

function writtenFile() {
  const doc = parseDocument(SYNTHETIC_RADIO_YML);
  return { doc, out: writeRadioYaml(doc) };
}

test('write: output starts with a CRLF-terminated checksum line and verifies ok', () => {
  const { out } = writtenFile();
  const text = out.bytes.toString('utf8');
  assert.match(text, /^checksum: \d+\r\n/);
  const v = verifyRadioYaml(out.bytes);
  assert.equal(v.status, 'ok');
  assert.equal(v.fileChecksum, out.checksum);
  assert.equal(v.calculatedChecksum, out.checksum);
  assert.ok(out.bytes.length > 25);
});

test('edit: changing one value via the Document API and re-writing still verifies ok', () => {
  const { doc, out: before } = writtenFile();
  doc.set('volume', 20);
  const after = writeRadioYaml(doc);
  const v = verifyRadioYaml(after.bytes);
  assert.equal(v.status, 'ok');
  assert.equal(v.fileChecksum, after.checksum);
  assert.notEqual(after.checksum, before.checksum);
  assert.match(after.bytes.toString('utf8'), /volume: 20/);
  // Untouched content survives the round trip.
  assert.match(after.bytes.toString('utf8'), /countryCode: jp/);
});

test('corrupt: flipping one body byte makes verification fail', () => {
  const { out } = writtenFile();
  const bad = Buffer.from(out.bytes);
  bad[bad.length - 3] ^= 0x01; // inside the body, away from the header
  const v = verifyRadioYaml(bad);
  assert.equal(v.status, 'failed');
  assert.notEqual(v.calculatedChecksum, v.fileChecksum);
});

test('corrupt: tampering with the declared checksum makes verification fail', () => {
  const { out } = writtenFile();
  const tamperedValue = (out.checksum % 65535) + 1; // != checksum, never 0
  const text = out.bytes.toString('utf8').replace(/^checksum: \d+/, `checksum: ${tamperedValue}`);
  const v = verifyRadioYaml(Buffer.from(text, 'utf8'));
  assert.equal(v.status, 'failed');
  assert.equal(v.fileChecksum, tamperedValue);
});

test('header: an LF-only checksum line is also accepted (CR/LF run skip)', () => {
  const { out } = writtenFile();
  const lfOnly = Buffer.from(out.bytes.toString('utf8').replace('\r\n', '\n'), 'utf8');
  assert.equal(verifyRadioYaml(lfOnly).status, 'ok');
});

// ---------- legacy acceptance (firmware "old file" rule) ----------

test('legacy: a >25-byte file with no checksum line is accepted as an old file', () => {
  const plain = Buffer.from(SYNTHETIC_RADIO_YML, 'utf8');
  assert.ok(plain.length > 25);
  const v = verifyRadioYaml(plain);
  assert.equal(v.status, 'ok-legacy');
  assert.equal(v.fileChecksum, 0);
});

test('legacy quirk: a literal "checksum: 0" also passes via the old-file rule', () => {
  const body = Buffer.from('volume: 99\nthis body does not match crc 0 at all\n', 'utf8');
  const file = Buffer.concat([Buffer.from('checksum: 0\r\n', 'latin1'), body]);
  assert.ok(file.length > 25);
  assert.equal(verifyRadioYaml(file).status, 'ok-legacy');
});

test('legacy boundary: a <=25-byte file with no checksum line does NOT get legacy acceptance', () => {
  const tiny = Buffer.from('a: 1\n', 'utf8'); // 5 bytes, fileChecksum stays 0
  const v = verifyRadioYaml(tiny);
  assert.equal(v.status, 'failed'); // falls through to CRC comparison vs 0
});

test('header: a checksum value not terminated within the first 31 bytes errors out', () => {
  const file = Buffer.from(`checksum: ${'1'.repeat(30)}\nvolume: 1\n`, 'utf8');
  assert.equal(verifyRadioYaml(file).status, 'error');
});
