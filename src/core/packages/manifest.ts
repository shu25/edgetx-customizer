// パッケージマニフェスト（仕様 §11 の独自管理形式。EdgeTX 公式のパッケージ仕様ではない）。
// Lua スクリプト / テーマ / 音声パック等を一元管理するための Customizer 独自形式で、
// Zod で検証する。不正なマニフェストはインストール対象にしない。

import { z } from 'zod';

/** SD ルート相対の保存先パス。パストラバーサル（§13）を防ぐため '..' や絶対パスを禁止する。 */
const destPathSchema = z
  .string()
  .min(1, 'dest は必須です')
  .refine((p) => !p.startsWith('/') && !p.startsWith('\\'), {
    message: 'dest は SD ルート相対パスで指定してください',
  })
  .refine((p) => !p.split(/[\\/]/).includes('..'), {
    message: 'dest に ".." は使えません',
  });

export const packageFileSchema = z.object({
  /** 取得元 URL（https のみ）。単体ファイルへの直接リンクを指定する。 */
  url: z
    .string()
    .url()
    .refine((u) => u.startsWith('https://'), { message: 'files[].url は https:// で始まる必要があります' }),
  /** SD カード上の保存先（ルート相対パス） */
  dest: destPathSchema,
  /** 取得したバイト列の SHA-256（16 進小文字）。あればインストール時に検証する。 */
  sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/, 'sha256 は 16 進小文字 64 文字で指定してください')
    .optional(),
});

export const packageManifestSchema = z.object({
  /** パッケージ識別名（英小文字・数字・ハイフン） */
  name: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-_]*$/, 'name は英小文字・数字・ハイフンで指定してください'),
  version: z.string().min(1, 'version は必須です'),
  author: z.string().min(1, 'author は必須です'),
  license: z.string().min(1, 'license は必須です'),
  type: z.enum(['lua', 'theme', 'sound', 'image', 'model', 'other']),
  /** 配布元（プロジェクトページやリポジトリの URL） */
  source: z.string().url(),
  files: z.array(packageFileSchema).min(1, 'files は 1 件以上必要です'),
  /** 依存パッケージ名（現時点では記録のみ。自動解決はしない） */
  dependencies: z.array(z.string()).default([]),
  /** 対応機種（表示名）。空 = 未指定 */
  supportedTargets: z.array(z.string()).default([]),
  /** 対応 EdgeTX バージョン。空 = 未指定 */
  supportedVersions: z.array(z.string()).default([]),
  /** Lua Gallery（scripts.json）のエントリ名との対応付けに使う表示名（任意） */
  galleryName: z.string().optional(),
});

export type PackageFile = z.infer<typeof packageFileSchema>;
export type PackageManifest = z.infer<typeof packageManifestSchema>;

/** 未知の入力をマニフェストとして検証する。不正なら ZodError を投げる。 */
export function parseManifest(input: unknown): PackageManifest {
  return packageManifestSchema.parse(input);
}
