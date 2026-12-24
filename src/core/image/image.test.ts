import { describe, expect, it } from 'vitest';
import { encodeBmp1bit, encodeBmp4bit } from './bmp';
import { computeFit } from './fit';
import { floydSteinberg, quantize4bit, thresholdMono } from './mono';

describe('encodeBmp1bit', () => {
  it('128×64: シグネチャ・ファイルサイズ・オフセット', () => {
    const bmp = encodeBmp1bit(new Uint8Array(128 * 64).fill(255), 128, 64);
    expect(bmp[0]).toBe(0x42); // 'B'
    expect(bmp[1]).toBe(0x4d); // 'M'
    const view = new DataView(bmp.buffer, bmp.byteOffset, bmp.byteLength);
    // 14 + 40 + パレット 8 + 行 16 バイト × 64 行 = 1086
    expect(bmp.length).toBe(1086);
    expect(view.getUint32(2, true)).toBe(1086);
    expect(view.getUint32(10, true)).toBe(62); // データオフセット
    expect(view.getUint16(28, true)).toBe(1); // 1bpp
    // 全白なら画像部は全て 0xFF
    expect(bmp[62]).toBe(0xff);
    expect(bmp[1085]).toBe(0xff);
  });
  it('全黒なら画像部は 0', () => {
    const bmp = encodeBmp1bit(new Uint8Array(128 * 64), 128, 64);
    expect(bmp[62]).toBe(0);
    expect(bmp[1085]).toBe(0);
  });
  it('左上 1 ピクセル白は bottom-up 最終行の MSB に出る', () => {
    const px = new Uint8Array(128 * 64);
    px[0] = 255; // (0, 0) = 左上
    const bmp = encodeBmp1bit(px, 128, 64);
    const lastRowStart = 62 + 63 * 16;
    expect(bmp[lastRowStart]).toBe(0x80);
    expect(bmp[62]).toBe(0); // 一番下の行は黒のまま
  });
});

describe('encodeBmp4bit', () => {
  it('64×32: シグネチャ・ファイルサイズ・パレット', () => {
    const bmp = encodeBmp4bit(new Uint8Array(64 * 32).fill(15), 64, 32);
    const view = new DataView(bmp.buffer, bmp.byteOffset, bmp.byteLength);
    // 14 + 40 + パレット 64 + 行 32 バイト × 32 行 = 1142
    expect(bmp.length).toBe(1142);
    expect(view.getUint32(2, true)).toBe(1142);
    expect(view.getUint32(10, true)).toBe(118);
    expect(view.getUint16(28, true)).toBe(4); // 4bpp
    // パレット index 15 は白 (255,255,255)
    const pal15 = 14 + 40 + 15 * 4;
    expect([bmp[pal15], bmp[pal15 + 1], bmp[pal15 + 2]]).toEqual([255, 255, 255]);
    // 全 15 ならニブル FF
    expect(bmp[118]).toBe(0xff);
  });
  it('ニブルは上位が左ピクセル', () => {
    const levels = new Uint8Array(64 * 32);
    levels[0] = 15; // 左上 (0,0)
    levels[1] = 0;
    const bmp = encodeBmp4bit(levels, 64, 32);
    const lastRowStart = 118 + 31 * 32;
    expect(bmp[lastRowStart]).toBe(0xf0);
  });
});

describe('thresholdMono / quantize4bit', () => {
  it('しきい値以上が白', () => {
    const out = thresholdMono(new Uint8Array([0, 127, 128, 255]), 128);
    expect(Array.from(out)).toEqual([0, 0, 255, 255]);
  });
  it('4bit 量子化', () => {
    const out = quantize4bit(new Uint8Array([0, 128, 255]));
    expect(Array.from(out)).toEqual([0, 8, 15]);
  });
});

describe('floydSteinberg', () => {
  it('出力は 0/255 のみで、平均輝度がグラデーションと概ね一致する', () => {
    const w = 64;
    const h = 64;
    const gray = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        gray[y * w + x] = Math.round((x / (w - 1)) * 255);
      }
    }
    const out = floydSteinberg(gray, w, h);
    for (const v of out) expect(v === 0 || v === 255).toBe(true);
    const avgIn = gray.reduce((a, b) => a + b, 0) / gray.length;
    const avgOut = out.reduce((a, b) => a + b, 0) / out.length;
    expect(Math.abs(avgOut - avgIn)).toBeLessThan(8);
  });
  it('全白・全黒はそのまま', () => {
    expect(floydSteinberg(new Uint8Array(100).fill(255), 10, 10).every((v) => v === 255)).toBe(true);
    expect(floydSteinberg(new Uint8Array(100), 10, 10).every((v) => v === 0)).toBe(true);
  });
});

describe('computeFit', () => {
  it('cover ははみ出す側に合わせる', () => {
    const fit = computeFit(200, 100, 100, 100, 'cover');
    expect(fit.drawWidth).toBe(200);
    expect(fit.drawHeight).toBe(100);
    expect(fit.dx).toBe(-50);
    expect(fit.dy).toBe(0);
  });
  it('contain は収まる側に合わせる', () => {
    const fit = computeFit(200, 100, 100, 100, 'contain');
    expect(fit.drawWidth).toBe(100);
    expect(fit.drawHeight).toBe(50);
    expect(fit.dx).toBe(0);
    expect(fit.dy).toBe(25);
  });
  it('オフセットで寄せられる', () => {
    // offsetX = -1: 左端が見える（dx = 0）/ +1: 右端が見える（はみ出しは左側のみ、dx = -100）
    expect(computeFit(200, 100, 100, 100, 'cover', -1, 0).dx).toBe(0);
    expect(computeFit(200, 100, 100, 100, 'cover', 1, 0).dx).toBe(-100);
  });
});
