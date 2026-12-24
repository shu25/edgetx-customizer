// CRC-16/CCITT-FALSE: poly 0x1021, init 0xFFFF, MSB-first, no reflection, xorout 0.
// Matches EdgeTX firmware crc16(0, ...) in radio/src/crc.cpp (table crc16tab_1021),
// used by the YAML storage checksum in radio/src/storage/sdcard_yaml.cpp.

const TABLE = (() => {
  const table = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = i << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
    table[i] = crc;
  }
  return table;
})();

function toBytes(buf) {
  if (typeof buf === 'string') return Buffer.from(buf, 'utf8');
  if (buf instanceof Uint8Array) return buf;
  throw new TypeError('expected a string or Uint8Array');
}

// Incremental update: pass the running CRC as `crc`, returns the new CRC.
// Chunked calls with the returned value compose exactly like one one-shot call,
// mirroring the firmware, which feeds 31-byte FatFs read blocks through crc16().
export function crc16Update(crc, buf) {
  const bytes = toBytes(buf);
  let c = crc & 0xffff;
  for (let i = 0; i < bytes.length; i++) {
    c = (((c << 8) & 0xffff) ^ TABLE[((c >> 8) ^ bytes[i]) & 0xff]) & 0xffff;
  }
  return c;
}

export function crc16ccittFalse(buf, init = 0xffff) {
  return crc16Update(init, buf);
}
