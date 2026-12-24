import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseDocument } from 'yaml';
import { crc16ccittFalse, crc16Update } from './crc16';
import { verifyRadioYaml, writeRadioYaml } from './radioYaml';

// Ported 1:1 from spikes/phase0/spike.test.js (node:test) to Vitest.
// The real-template fixture is a copy of the official SD card template
// (EdgeTX/edgetx-sdcard: c480x272/TEMPLATES/1.Wizard/1.Plane.yml).

const TEMPLATE_BYTES = new Uint8Array(
  readFileSync(new URL('./fixtures/1.Plane.yml', import.meta.url)),
);

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const enc = (s: string): Uint8Array => textEncoder.encode(s);
const dec = (b: Uint8Array): string => textDecoder.decode(b);

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

// ---------- 1. CRC-16/CCITT-FALSE ----------

describe('crc16', () => {
  test('standard check value "123456789" -> 0x29B1', () => {
    expect(crc16ccittFalse('123456789')).toBe(0x29b1);
    expect(crc16ccittFalse(enc('123456789'))).toBe(0x29b1);
  });

  test('empty input returns the init value', () => {
    expect(crc16ccittFalse(new Uint8Array(0))).toBe(0xffff);
  });

  test('chunked computation matches one-shot on the real template bytes', () => {
    const oneShot = crc16ccittFalse(TEMPLATE_BYTES);
    for (const chunkSize of [31, 1, 2, 3, 7, 64, 1024]) {
      let crc = 0xffff;
      for (let off = 0; off < TEMPLATE_BYTES.length; off += chunkSize) {
        crc = crc16Update(crc, TEMPLATE_BYTES.subarray(off, off + chunkSize));
      }
      expect(crc, `chunk size ${chunkSize}`).toBe(oneShot);
    }
  });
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

describe('radioYaml write/edit/verify', () => {
  test('write: output starts with a CRLF-terminated checksum line and verifies ok', () => {
    const { out } = writtenFile();
    expect(dec(out.bytes)).toMatch(/^checksum: \d+\r\n/);
    const v = verifyRadioYaml(out.bytes);
    expect(v.status).toBe('ok');
    expect(v.fileChecksum).toBe(out.checksum);
    expect(v.calculatedChecksum).toBe(out.checksum);
    expect(out.bytes.length).toBeGreaterThan(25);
  });

  test('edit: changing one value via the Document API and re-writing still verifies ok', () => {
    const { doc, out: before } = writtenFile();
    doc.set('volume', 20);
    const after = writeRadioYaml(doc);
    const v = verifyRadioYaml(after.bytes);
    expect(v.status).toBe('ok');
    expect(v.fileChecksum).toBe(after.checksum);
    expect(after.checksum).not.toBe(before.checksum);
    expect(dec(after.bytes)).toMatch(/volume: 20/);
    // Untouched content survives the round trip.
    expect(dec(after.bytes)).toMatch(/countryCode: jp/);
  });

  test('corrupt: flipping one body byte makes verification fail', () => {
    const { out } = writtenFile();
    const bad = new Uint8Array(out.bytes);
    bad[bad.length - 3] ^= 0x01; // inside the body, away from the header
    const v = verifyRadioYaml(bad);
    expect(v.status).toBe('failed');
    expect(v.calculatedChecksum).not.toBe(v.fileChecksum);
  });

  test('corrupt: tampering with the declared checksum makes verification fail', () => {
    const { out } = writtenFile();
    const tamperedValue = (out.checksum % 65535) + 1; // != checksum, never 0
    const text = dec(out.bytes).replace(/^checksum: \d+/, `checksum: ${tamperedValue}`);
    const v = verifyRadioYaml(enc(text));
    expect(v.status).toBe('failed');
    expect(v.fileChecksum).toBe(tamperedValue);
  });

  test('header: an LF-only checksum line is also accepted (CR/LF run skip)', () => {
    const { out } = writtenFile();
    const lfOnly = enc(dec(out.bytes).replace('\r\n', '\n'));
    expect(verifyRadioYaml(lfOnly).status).toBe('ok');
  });
});

// ---------- legacy acceptance (firmware "old file" rule) ----------

describe('radioYaml legacy acceptance', () => {
  test('legacy: a >25-byte file with no checksum line is accepted as an old file', () => {
    const plain = enc(SYNTHETIC_RADIO_YML);
    expect(plain.length).toBeGreaterThan(25);
    const v = verifyRadioYaml(plain);
    expect(v.status).toBe('ok-legacy');
    expect(v.fileChecksum).toBe(0);
  });

  test('legacy quirk: a literal "checksum: 0" also passes via the old-file rule', () => {
    const body = enc('volume: 99\nthis body does not match crc 0 at all\n');
    const file = concat(enc('checksum: 0\r\n'), body);
    expect(file.length).toBeGreaterThan(25);
    expect(verifyRadioYaml(file).status).toBe('ok-legacy');
  });

  test('legacy boundary: a <=25-byte file with no checksum line does NOT get legacy acceptance', () => {
    const tiny = enc('a: 1\n'); // 5 bytes, fileChecksum stays 0
    const v = verifyRadioYaml(tiny);
    expect(v.status).toBe('failed'); // falls through to CRC comparison vs 0
  });

  test('header: a checksum value not terminated within the first 31 bytes errors out', () => {
    const file = enc(`checksum: ${'1'.repeat(30)}\nvolume: 1\n`);
    expect(verifyRadioYaml(file).status).toBe('error');
  });
});
