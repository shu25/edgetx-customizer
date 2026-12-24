import { describe, expect, it } from 'vitest';
import {
  ELRS_CONFIG_BLOCK_SIZE,
  ELRS_HARDWARE_SIZE,
  ELRS_OPTIONS_OFFSET_IN_BLOCK,
  ELRS_OPTIONS_SIZE,
  findFirmwareEndEsp32,
  findFirmwareEndEsp8285,
  locateElrsOptions,
  patchElrsOptions,
} from './optionsPatch';
import { uidFromBindingPhrase } from './md5';

// ---------------------------------------------------------------------------
// 合成ファームウェアの構築（実物の構造を再現する）
// 実測した公式リリース v4.1.0 と同じ並び:
//   ESP イメージ（ヘッダ+セグメント、終端は16整列+ハッシュ分）
//   + product(128) + device(16) + options JSON(512, NUL埋め) + hardware(2048)
// セグメント内には「囮」として STM32 用マジックと options 風 JSON を埋め込む。
// ---------------------------------------------------------------------------

const STM32_MAGIC = [0xbe, 0xef, 0xba, 0xbe, 0xca, 0xfe, 0xf0, 0x0d];

function segmentPayload(targetName: string, size = 300): Uint8Array {
  const payload = new Uint8Array(size).fill(0xaa);
  // 囮: STM32 の設定マジック（ESP の特定では使われないこと）
  payload.set(STM32_MAGIC, 8);
  // 囮: options 風 JSON 文字列（検索ではなく構造で特定することの確認用）
  const decoyJson = new TextEncoder().encode('{"uid":[9,9,9,9,9,9],"domain":99}');
  payload.set(decoyJson, 32);
  // 本物: target_name マジック + 名前 + NUL
  const magic = new Uint8Array([0xbe, 0xef, 0xca, 0xfe]);
  const nameBytes = new TextEncoder().encode(targetName);
  payload.set(magic, 128);
  payload.set(nameBytes, 132);
  payload[132 + nameBytes.length] = 0;
  return payload;
}

function configBlock(options: Record<string, unknown>, hardwareJson?: string): Uint8Array {
  const block = new Uint8Array(ELRS_CONFIG_BLOCK_SIZE);
  const enc = new TextEncoder();
  block.set(enc.encode('Unified'), 0);
  block.set(enc.encode('Unified'), 128);
  block.set(enc.encode(JSON.stringify(options)), ELRS_OPTIONS_OFFSET_IN_BLOCK);
  if (hardwareJson) {
    block.set(enc.encode(hardwareJson), ELRS_OPTIONS_OFFSET_IN_BLOCK + ELRS_OPTIONS_SIZE);
  }
  return block;
}

function buildEsp32Bin(
  targetName: string,
  options: Record<string, unknown>,
  hardwareJson?: string,
): Uint8Array {
  const payload = segmentPayload(targetName);
  const draft = new Uint8Array(24 + 8 + payload.length + 8 + 16);
  draft[0] = 0xe9;
  draft[1] = 2; // segments
  const dv = new DataView(draft.buffer);
  dv.setUint32(24, 0x3f400000, true);
  dv.setUint32(28, payload.length, true);
  draft.set(payload, 32);
  const seg2 = 32 + payload.length;
  dv.setUint32(seg2, 0x3ffb0000, true);
  dv.setUint32(seg2 + 4, 16, true);
  const end = findFirmwareEndEsp32(draft);
  if (end === null) throw new Error('test builder: end not computed');
  const block = configBlock(options, hardwareJson);
  const out = new Uint8Array(end + block.length);
  out.set(draft, 0);
  out.set(block, end);
  return out;
}

function buildEsp8285Bin(
  targetName: string,
  options: Record<string, unknown>,
): Uint8Array {
  const payload = segmentPayload(targetName);
  const base = 0x1000;
  const draft = new Uint8Array(base + 8 + 8 + payload.length);
  draft[0] = 0xe9; // 先頭 0x1000 バイトはブートローダ相当（内容は任意）
  draft[base] = 0xe9;
  draft[base + 1] = 1; // segments
  const dv = new DataView(draft.buffer);
  dv.setUint32(base + 8, 0x40100000, true);
  dv.setUint32(base + 12, payload.length, true);
  draft.set(payload, base + 16);
  const end = findFirmwareEndEsp8285(draft);
  if (end === null) throw new Error('test builder: end not computed');
  const block = configBlock(options);
  const out = new Uint8Array(end + block.length);
  out.set(draft, 0);
  out.set(block, end);
  return out;
}

const TX_OPTIONS = {
  'flash-discriminator': 1875333598,
  'wifi-on-interval': 60,
  domain: 0,
  'custom-unknown-key': 7,
};

describe('findFirmwareEnd', () => {
  it('ESP32: 先頭が 0xE9 でなければ null', () => {
    expect(findFirmwareEndEsp32(new Uint8Array(100))).toBeNull();
  });
  it('ESP8285: 0x1000 が 0xE9 でなければ null', () => {
    expect(findFirmwareEndEsp8285(new Uint8Array(0x2000))).toBeNull();
  });
});

describe('locateElrsOptions', () => {
  it('ESP32 TX を特定できる（囮に惑わされない）', () => {
    const bin = buildEsp32Bin('UNIFIED_ESP32_2400_TX', TX_OPTIONS);
    const res = locateElrsOptions(bin);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.location.platform).toBe('esp32');
    expect(res.location.targetName).toBe('UNIFIED_ESP32_2400_TX');
    expect(res.location.deviceType).toBe('TX');
    expect(res.location.productName).toBe('Unified');
    expect(res.location.deviceName).toBe('Unified');
    expect(res.location.optionsOffset).toBe(res.location.firmwareEnd + 144);
    expect(res.location.options['wifi-on-interval']).toBe(60);
    expect(res.location.options['domain']).toBe(0);
    expect(bin.length - res.location.firmwareEnd).toBe(ELRS_CONFIG_BLOCK_SIZE);
  });

  it('ESP32-C3 / S3 も esp32 として特定できる', () => {
    for (const name of ['UNIFIED_ESP32C3_2400_TX', 'UNIFIED_ESP32S3_900_RX']) {
      const res = locateElrsOptions(buildEsp32Bin(name, TX_OPTIONS));
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.location.platform).toBe('esp32');
    }
  });

  it('ESP8285 RX を特定できる', () => {
    const bin = buildEsp8285Bin('UNIFIED_ESP8285_2400_RX', {
      'flash-discriminator': 5,
      'wifi-on-interval': 60,
      'lock-on-first-connection': true,
      domain: 0,
    });
    const res = locateElrsOptions(bin);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.location.platform).toBe('esp8285');
    expect(res.location.deviceType).toBe('RX');
  });

  it('hardware 領域に JSON レイアウトが入っていても特定できる', () => {
    const bin = buildEsp32Bin('UNIFIED_ESP32_2400_TX', TX_OPTIONS, '{"radio":1}');
    expect(locateElrsOptions(bin).ok).toBe(true);
  });

  it('設定ブロックが無い（イメージのみ）バイナリは拒否', () => {
    const bin = buildEsp32Bin('UNIFIED_ESP32_2400_TX', TX_OPTIONS);
    const res = locateElrsOptions(bin.slice(0, bin.length - ELRS_CONFIG_BLOCK_SIZE));
    expect(res.ok).toBe(false);
  });

  it('options JSON が壊れていると拒否', () => {
    const bin = buildEsp32Bin('UNIFIED_ESP32_2400_TX', TX_OPTIONS);
    const located = locateElrsOptions(bin);
    expect(located.ok).toBe(true);
    if (!located.ok) return;
    bin[located.location.optionsOffset] = 0x78; // '{' -> 'x'
    expect(locateElrsOptions(bin).ok).toBe(false);
  });

  it('ターゲットマジックが 2 回あると拒否 (ambiguous)', () => {
    const bin = buildEsp32Bin('UNIFIED_ESP32_2400_TX', TX_OPTIONS);
    // 末尾 hardware 領域に 2 個目のマジック+名前を埋め込む
    const magic = new Uint8Array([0xbe, 0xef, 0xca, 0xfe]);
    bin.set(magic, bin.length - 100);
    bin.set(new TextEncoder().encode('UNIFIED_ESP32_2400_TX'), bin.length - 96);
    const res = locateElrsOptions(bin);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe('ambiguous');
  });

  it('product 名の NUL パディングが壊れていると拒否', () => {
    const bin = buildEsp32Bin('UNIFIED_ESP32_2400_TX', TX_OPTIONS);
    const located = locateElrsOptions(bin);
    expect(located.ok).toBe(true);
    if (!located.ok) return;
    bin[located.location.firmwareEnd + 100] = 0x58; // パディング領域にゴミ
    expect(locateElrsOptions(bin).ok).toBe(false);
  });

  it('ランダムデータは拒否', () => {
    const bin = new Uint8Array(5000);
    for (let i = 0; i < bin.length; i++) bin[i] = (i * 37 + 11) & 0xff;
    expect(locateElrsOptions(bin).ok).toBe(false);
  });
});

describe('patchElrsOptions', () => {
  it('バインドフレーズ UID と WiFi 間隔を設定し、他は保持する', () => {
    const bin = buildEsp32Bin('UNIFIED_ESP32_2400_TX', TX_OPTIONS);
    const before = new Uint8Array(bin);
    const uid = Array.from(uidFromBindingPhrase('phase10-test-phrase'));
    expect(uid).toEqual([61, 37, 73, 27, 232, 2]);

    const result = patchElrsOptions(bin, {
      edits: { uid, wifiOnInterval: 30, tlmInterval: 500, unlockHigherPower: true },
      flashDiscriminator: 42424242,
    });

    // 入力は不変、サイズ不変
    expect(bin).toEqual(before);
    expect(result.bytes.length).toBe(bin.length);
    expect(result.verification.sizeUnchanged).toBe(true);
    expect(result.verification.outsideIdentical).toBe(true);
    expect(result.verification.relocateOk).toBe(true);

    // 再特定した options が意図どおり
    const after = result.location.options;
    expect(after['uid']).toEqual(uid);
    expect(after['wifi-on-interval']).toBe(30);
    expect(after['tlm-interval']).toBe(500);
    expect(after['unlock-higher-power']).toBe(true);
    expect(after['flash-discriminator']).toBe(42424242);
    // 保持されるべきもの: domain と未知キー
    expect(after['domain']).toBe(0);
    expect(after['custom-unknown-key']).toBe(7);

    // 変更一覧
    const keys = result.changes.map((c) => c.key).sort();
    expect(keys).toEqual(
      ['flash-discriminator', 'tlm-interval', 'uid', 'unlock-higher-power', 'wifi-on-interval'].sort(),
    );
    const uidChange = result.changes.find((c) => c.key === 'uid');
    expect(uidChange?.before).toBeUndefined();
    expect(uidChange?.after).toEqual(uid);

    // 差分は options 領域の中だけ
    const off = result.location.optionsOffset;
    for (let i = 0; i < bin.length; i++) {
      if (i >= off && i < off + ELRS_OPTIONS_SIZE) continue;
      expect(result.bytes[i]).toBe(bin[i]);
    }
  });

  it('uid: null でバインドを削除できる', () => {
    const withUid = { ...TX_OPTIONS, uid: [1, 2, 3, 4, 5, 6] };
    const bin = buildEsp32Bin('UNIFIED_ESP32_2400_TX', withUid);
    const result = patchElrsOptions(bin, { edits: { uid: null }, flashDiscriminator: 9 });
    expect('uid' in result.location.options).toBe(false);
  });

  it('RX に TX 専用キーを指定すると例外', () => {
    const bin = buildEsp8285Bin('UNIFIED_ESP8285_2400_RX', TX_OPTIONS);
    expect(() =>
      patchElrsOptions(bin, { edits: { tlmInterval: 240 }, flashDiscriminator: 9 }),
    ).toThrow(/RX ファームウェアに TX 専用/);
  });

  it('TX に RX 専用キーを指定すると例外', () => {
    const bin = buildEsp32Bin('UNIFIED_ESP32_2400_TX', TX_OPTIONS);
    expect(() =>
      patchElrsOptions(bin, { edits: { lockOnFirstConnection: true }, flashDiscriminator: 9 }),
    ).toThrow(/TX ファームウェアに RX 専用/);
  });

  it('RX の正規キーは設定できる', () => {
    const bin = buildEsp8285Bin('UNIFIED_ESP8285_2400_RX', TX_OPTIONS);
    const result = patchElrsOptions(bin, {
      edits: { rcvrUartBaud: 420000, lockOnFirstConnection: false },
      flashDiscriminator: 9,
    });
    expect(result.location.options['rcvr-uart-baud']).toBe(420000);
    expect(result.location.options['lock-on-first-connection']).toBe(false);
  });

  it('SSID が 32 バイトを超えると例外', () => {
    const bin = buildEsp32Bin('UNIFIED_ESP32_2400_TX', TX_OPTIONS);
    expect(() =>
      patchElrsOptions(bin, { edits: { wifiSsid: 'a'.repeat(33) }, flashDiscriminator: 9 }),
    ).toThrow(/wifi-ssid/);
  });

  it('options JSON が 512 バイトに収まらないと例外', () => {
    // 構築時点では 512 バイトに収まるが、編集を足すと溢れるサイズにする
    const fat = { ...TX_OPTIONS, note: 'x'.repeat(380) };
    const bin = buildEsp32Bin('UNIFIED_ESP32_2400_TX', fat);
    expect(() =>
      patchElrsOptions(bin, {
        edits: { uid: [1, 2, 3, 4, 5, 6], wifiSsid: 'myssid', wifiPassword: 'mypassword' },
        flashDiscriminator: 9,
      }),
    ).toThrow(/収まりません/);
  });

  it('ブロックの無いバイナリへのパッチは例外', () => {
    const bin = buildEsp32Bin('UNIFIED_ESP32_2400_TX', TX_OPTIONS);
    expect(() =>
      patchElrsOptions(bin.slice(0, bin.length - ELRS_CONFIG_BLOCK_SIZE), {
        edits: { uid: [1, 2, 3, 4, 5, 6] },
        flashDiscriminator: 9,
      }),
    ).toThrow(/特定できないためパッチを中止/);
  });

  it('hardware 領域は変更されない', () => {
    const bin = buildEsp32Bin('UNIFIED_ESP32_2400_TX', TX_OPTIONS, '{"radio":1}');
    const result = patchElrsOptions(bin, {
      edits: { uid: [10, 20, 30, 40, 50, 60] },
      flashDiscriminator: 9,
    });
    const hwOff = result.location.firmwareEnd + ELRS_OPTIONS_OFFSET_IN_BLOCK + ELRS_OPTIONS_SIZE;
    for (let i = 0; i < ELRS_HARDWARE_SIZE; i++) {
      expect(result.bytes[hwOff + i]).toBe(bin[hwOff + i]);
    }
  });
});
