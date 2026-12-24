// インストール記録・バックアップの保存先の抽象化。
// ブラウザでは localStorage、テストでは MemoryStore を使う。

export interface KeyValueStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

/** テスト用のインメモリ実装。 */
export class MemoryStore implements KeyValueStore {
  private map = new Map<string, string>();
  get(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  set(key: string, value: string): void {
    this.map.set(key, value);
  }
  remove(key: string): void {
    this.map.delete(key);
  }
}

/** ブラウザの localStorage 実装。利用できない環境では MemoryStore にフォールバックする。 */
export const browserStore: KeyValueStore = (() => {
  try {
    const ls = globalThis.localStorage;
    const probe = '__edgetx_customizer_probe__';
    ls.setItem(probe, '1');
    ls.removeItem(probe);
    return {
      get: (key: string) => ls.getItem(key),
      set: (key: string, value: string) => ls.setItem(key, value),
      remove: (key: string) => ls.removeItem(key),
    };
  } catch {
    return new MemoryStore();
  }
})();

/** Uint8Array ↔ base64（バックアップバイト列の JSON 保存用）。 */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
