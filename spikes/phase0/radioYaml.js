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

import { Document } from 'yaml';
import { crc16ccittFalse } from './crc16.js';

const HEADER_PREFIX = 'checksum: ';
const FIRST_BLOCK = 31; // firmware reads into char buffer[32] with sizeof-1 bytes
const LEGACY_MIN_SIZE = 25;

export function verifyRadioYaml(bytes) {
  const buf = Buffer.from(bytes);
  let fileChecksum = 0;
  let skip = 0;

  if (buf.subarray(0, HEADER_PREFIX.length).toString('latin1') === HEADER_PREFIX) {
    // Advance through the value: first CR or LF ends it (must be in block 1).
    let end = HEADER_PREFIX.length;
    const scanLimit = Math.min(buf.length, FIRST_BLOCK);
    while (end < scanLimit && buf[end] !== 0x0d && buf[end] !== 0x0a) end++;
    if (end >= scanLimit && buf.length > end && end === FIRST_BLOCK) {
      return { status: 'error', error: 'checksum value not terminated within first 31-byte block', fileChecksum: 0, calculatedChecksum: 0, body: buf };
    }
    if (end >= buf.length) {
      return { status: 'error', error: 'checksum value runs to EOF with no newline', fileChecksum: 0, calculatedChecksum: 0, body: buf };
    }
    fileChecksum = parseInt(buf.subarray(HEADER_PREFIX.length, end).toString('latin1'), 10) || 0;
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

// Serialize a body (eemeli Document, plain JS value, or raw string) with the
// Document API at indent 3, compute the CRC over the exact body bytes, and
// prepend the checksum line (CRLF-terminated, like the firmware writer).
// Mirrors the firmware: a body whose CRC is 0 gets NO checksum line
// (writeFileYaml skips it when checksum == 0) and still passes via the
// legacy rule on read.
export function writeRadioYaml(input) {
  let bodyStr;
  if (typeof input === 'string') bodyStr = input;
  else if (input instanceof Document) bodyStr = input.toString({ indent: 3 });
  else bodyStr = new Document(input).toString({ indent: 3 });

  const body = Buffer.from(bodyStr, 'utf8');
  const checksum = crc16ccittFalse(body);
  if (checksum === 0) return { bytes: body, checksum, body };
  const header = Buffer.from(`${HEADER_PREFIX}${checksum}\r\n`, 'latin1');
  return { bytes: Buffer.concat([header, body]), checksum, body };
}
