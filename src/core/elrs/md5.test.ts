import { describe, expect, it } from 'vitest';
import { md5, uidFromBindingPhrase } from './md5';

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

describe('md5 (RFC 1321 Test Suite)', () => {
  const vectors: [string, string][] = [
    ['', 'd41d8cd98f00b204e9800998ecf8427e'],
    ['a', '0cc175b9c0f1b6a831c399e269772661'],
    ['abc', '900150983cd24fb0d6963f7d28e17f72'],
    ['message digest', 'f96b697d7cb7938d525a2f31aaf161d0'],
    ['abcdefghijklmnopqrstuvwxyz', 'c3fcd3d76192e4007dfb496cca67e13b'],
    [
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
      'd174ab98d277d9f5a5611c2c9f419d9f',
    ],
    [
      '12345678901234567890123456789012345678901234567890123456789012345678901234567890',
      '57edf4a22be3c955ac49da2e2107b67a',
    ],
  ];
  for (const [input, expected] of vectors) {
    it(`md5(${JSON.stringify(input.slice(0, 20))}...) = ${expected}`, () => {
      expect(hex(md5(new TextEncoder().encode(input)))).toBe(expected);
    });
  }
});

describe('uidFromBindingPhrase', () => {
  // 期待値は公式導出式 MD5(`-DMY_BINDING_PHRASE="<phrase>"`)[0..6] を
  // Python hashlib で計算した既知答（binary_configurator.py の generateUID と同一式）。
  const vectors: [string, number[]][] = [
    ['mybindphrase', [39, 9, 215, 176, 244, 173]],
    ['phase10-test-phrase', [61, 37, 73, 27, 232, 2]],
    ['tana25', [205, 55, 111, 105, 234, 140]],
    // UTF-8 マルチバイトフレーズでも公式 (Python .encode() / Web Flasher の
    // UTF-8 化) と一致すること
    ['バインドフレーズ', [219, 252, 96, 13, 49, 206]],
  ];
  for (const [phrase, expected] of vectors) {
    it(`phrase ${JSON.stringify(phrase)} -> [${expected.join(', ')}]`, () => {
      expect(Array.from(uidFromBindingPhrase(phrase))).toEqual(expected);
    });
  }

  it('フレーズそのものの MD5 先頭 6 バイトとは異なる（接頭辞込みが正）', () => {
    const naive = Array.from(md5(new TextEncoder().encode('mybindphrase')).slice(0, 6));
    expect(Array.from(uidFromBindingPhrase('mybindphrase'))).not.toEqual(naive);
  });
});
