// Firmware-faithful simulator of the EdgeTX radio.yml checksum read path
// (radio/src/storage/sdcard_yaml.cpp, readYamlFile) plus a writer that mirrors
// writeFileYaml's on-disk format: "checksum: <decimal>\r\n" followed by the body.
//
// Read-side rules replicated from the firmware:
//  - The file is consumed in 31-byte blocks; the checksum header is only
//    recognised at the very start of the first block.
//  - If the file starts with "checksum: ", the value runs to the first CR or LF,
//    and the whole trailing CR/LF run is skipped. The CRC (init 0xFFFF) covers
//    every remaining raw byte. If no CR/LF terminates the value inside the
//    first 31-byte block, the firmware errors out (FR_INT_ERR) -> status 'error'.
//  - Acceptance: if the declared checksum is 0 AND the file is longer than
//    25 bytes, the file is accepted as a legacy "old file" (this covers files
//    with no checksum line at all, and quirkily also a literal "checksum: 0").
//    Otherwise the calculated CRC must equal the declared checksum.
//  - Not modelled: the attemptLoad() "manuallyEdited" rescue path, which needs
//    radio state (g_eeGeneral) and is not a file-format property.
//
// Ported from spikes/phase0/radioYaml.js (Phase 0 verification, all tests passing).
// Buffer is replaced by Uint8Array/TextEncoder so the same code runs in the browser.

import { Document } from 'yaml';
import { crc16ccittFalse } from './crc16';

const HEADER_PREFIX = 'checksum: ';
const FIRST_BLOCK = 31; // firmware reads into char buffer[32] with sizeof-1 bytes
const LEGACY_MIN_SIZE = 25;

export type RadioYamlStatus = 'ok' | 'ok-legacy' | 'failed' | 'error';

export interface RadioYamlVerification {
  status: RadioYamlStatus;
  /** Error description when status === 'error'. */
  error?: string;
  /** Checksum value declared in the file header (0 when absent). */
  fileChecksum: number;
  /** CRC-16/CCITT-FALSE calculated over the body bytes. */
  calculatedChecksum: number;
  /** Raw bytes after the checksum header (the whole file when no header). */
  body: Uint8Array;
}

export interface RadioYamlWriteResult {
  /** Complete file bytes, including the checksum header when one is emitted. */
  bytes: Uint8Array;
  /** CRC of the body. A body whose CRC is 0 gets no checksum line (firmware behaviour). */
  checksum: number;
  body: Uint8Array;
}

function startsWithAscii(bytes: Uint8Array, prefix: string): boolean {
  if (bytes.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[i] !== prefix.charCodeAt(i)) return false;
  }
  return true;
}

function asciiSlice(bytes: Uint8Array, from: number, to: number): string {
  let out = '';
  for (let i = from; i < to; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

export function verifyRadioYaml(bytes: Uint8Array): RadioYamlVerification {
  const buf = bytes;
  let fileChecksum = 0;
  let skip = 0;

  if (startsWithAscii(buf, HEADER_PREFIX)) {
    // Advance through the value: first CR or LF ends it (must be in block 1).
    let end = HEADER_PREFIX.length;
    const scanLimit = Math.min(buf.length, FIRST_BLOCK);
    while (end < scanLimit && buf[end] !== 0x0d && buf[end] !== 0x0a) end++;
    if (end >= scanLimit && buf.length > end && end === FIRST_BLOCK) {
      return {
        status: 'error',
        error: 'checksum value not terminated within first 31-byte block',
        fileChecksum: 0,
        calculatedChecksum: 0,
        body: buf,
      };
    }
    if (end >= buf.length) {
      return {
        status: 'error',
        error: 'checksum value runs to EOF with no newline',
        fileChecksum: 0,
        calculatedChecksum: 0,
        body: buf,
      };
    }
    fileChecksum = parseInt(asciiSlice(buf, HEADER_PREFIX.length, end), 10) || 0;
    // Skip the trailing CR/LF run as well (firmware zeroes/skips all of it).
    while (end < buf.length && (buf[end] === 0x0d || buf[end] === 0x0a)) end++;
    skip = end;
  }

  const body = buf.subarray(skip);
  const calculatedChecksum = crc16ccittFalse(body);

  if (fileChecksum === 0 && buf.length > LEGACY_MIN_SIZE) {
    return { status: 'ok-legacy', fileChecksum, calculatedChecksum, body };
  }
  return {
    status: calculatedChecksum === fileChecksum ? 'ok' : 'failed',
    fileChecksum,
    calculatedChecksum,
    body,
  };
}

/**
 * Serialize a body (eemeli Document, plain JS value, or raw string) with the
 * Document API at indent 3, compute the CRC over the exact body bytes, and
 * prepend the checksum line (CRLF-terminated, like the firmware writer).
 * Mirrors the firmware: a body whose CRC is 0 gets NO checksum line
 * (writeFileYaml skips it when checksum == 0) and still passes via the
 * legacy rule on read.
 */
export function writeRadioYaml(input: Document | Record<string, unknown> | string): RadioYamlWriteResult {
  let bodyStr: string;
  if (typeof input === 'string') bodyStr = input;
  else if (input instanceof Document) bodyStr = input.toString({ indent: 3 });
  else bodyStr = new Document(input).toString({ indent: 3 });

  const body = new TextEncoder().encode(bodyStr);
  const checksum = crc16ccittFalse(body);
  if (checksum === 0) return { bytes: body, checksum, body };
  const header = new TextEncoder().encode(`${HEADER_PREFIX}${checksum}\r\n`);
  const bytes = new Uint8Array(header.length + body.length);
  bytes.set(header, 0);
  bytes.set(body, header.length);
  return { bytes, checksum, body };
}
