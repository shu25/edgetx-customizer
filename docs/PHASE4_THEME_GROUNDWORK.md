# Phase 4 Theme Studio — 地ならしメモ（実物テーマ集の全数確認）

- 作成日: 2026-11-11
- 対象: `~/workspace/edgetx-research/themes/` の実物クローン（`THEMES/` 以下）
- 目的: Phase 4（Theme Studio）の実装前に、公式テーマ集の実態を全数で確認し、ギャラリー導入と theme.yml 編集の設計判断を固める。`src/` には触れていない。

## 確認結果（全数、スクリプトで集計）

| 項目 | 結果 |
|---|---|
| テーマのフォルダ数（`THEMES/` 直下） | **66 件**（RESEARCH.md §4.3 の「66テーマ」と一致） |
| `theme.yml` を持つテーマ | 66/66（欠けなし） |
| `theme.yml` が 67 件に見えた理由 | 余分な1件は `themes/example/theme.yml`（配布用テンプレート）。ギャラリー集計からは除外すること |
| 色変数 13 個すべて持つテーマ | **7/66**（Catppuccin_Frappe / Latte / Macchiato / Mocha、EdgeTXClean、ONE_PIECE、ONE_PIECE_ZORO） |
| 色変数 11 個のみ（QM_BG / QM_FG なし） | **59/66** |
| 必須5ファイル（theme.yml / logo.png / screenshot1〜3.png）を小文字名で全部持つテーマ | 65/66 |
| 背景5サイズ（320x240 / 320x480 / 480x272 / 480x320 / 800x480）を全部持つテーマ | 63/66 |

## 設計に直結する注意点

### 1. QM_BG / QM_FG が無いテーマが大多数（59/66）
- QM_BG / QM_FG は EdgeTX 2.12 で追加された変数（RESEARCH.md §4.3、C7 と一致）。
- 11変数のテーマを 2.12 向けに編集・保存するとき、QM_BG / QM_FG をどう扱うか決める必要がある。
  案: (a) 保存時に QM_BG=SECONDARY3、QM_FG=PRIMARY1 で補完する、(b) 無いまま保存し、古いテーマとして扱う。
  どちらが正しいかはファームウェアの既定値確認が必要で、**未確認**。Phase 4 のテストで決めること。
- 逆に 2.12 未満向けに 13 変数テーマを保存するとき、QM 2行を落とすか残すかも同じく未確認。

### 2. GrownUp はファイル名の大文字・小文字が違うだけ
- `GrownUp/` には `Logo.png` / `Screenshot1.png`〜`Screenshot4.png` があり、内容は揃っている。
- 小文字名（`logo.png` / `screenshot1.png`）での存在チェックだけだと「必須ファイル欠け」と誤判定する。
- ギャラリー導入時は **ファイル名を大文字・小文字を区別せずに照合**すること。ついでに `Screenshot4.png` があるのはこのテーマだけ（他は screenshot1〜3）。

### 3. 背景画像が無いテーマが 3 件ある
- `DZARODarkPurple` / `RCVR_Halloween` / `RCVR_High_Contrast` は背景5サイズを1枚も持たない。
- 背景差し替え UI では「背景なし」を正常な状態として扱い、欠けエラーにしないこと。

### 4. theme.yml の実物フォーマット（全66件共通）
- 構造は `summary:`（name / author / info）＋ `colors:`（色変数）の2ブロック。`summary` / `colors` を欠くテーマは0件。
- 色値は `0xRRGGBB` 形式。16進の大文字が 697 件、小文字が 31 件、大小混じりが 1 件。
  Phase 0 で確認済みの eemeli yaml の挙動（16進値を小文字に正規化）が theme.yml にも出る見込み。
  ファームウェアは数値として読むはずだが、**実機での無害性は未確認**（モデル yml と同じ留保）。
- Catppuccin_Mocha の実例（13変数）:
  `PRIMARY1: 0xCDD6F4`、`PRIMARY2: 0x313244`、`PRIMARY3: 0xB4BEFE`、
  `SECONDARY1: 0x9399B2`、`SECONDARY2: 0x6C7086`、`SECONDARY3: 0x1E1E2E`、
  `FOCUS: 0x74C7EC`、`EDIT: 0xB4BEFE`、`ACTIVE: 0x585B70`、`WARNING: 0xF38BA8`、
  `DISABLED: 0x7F849C`、`QM_BG: 0x1E1E2E`、`QM_FG: 0xCDD6F4`

## Phase 4 への提案（実装時のチェックリスト）
- [ ] ギャラリーは `THEMES/` 直下の66件を数える。`example/theme.yml` を混ぜない
- [ ] ファイル存在チェックは大文字・小文字を区別しない（GrownUp 対策）
- [ ] 背景なし（3件）・QM変数なし（59件）をエラーにせず、UI に「なし」と表示する
- [ ] theme.yml の編集は eemeli yaml（Phase 0 と同じ方式）で往復し、コメント・キー順・未知キーが残ることをテストする
- [ ] QM_BG / QM_FG の補完ルールは、ファームウェア既定値の確認が取れるまで UI に「未確定」と明示する

## 未確認のまま残すもの
- QM_BG / QM_FG の補完ルールと、2.12 未満向け保存時の扱い（ファームウェア既定値の一次確認が必要）
- 16進値の小文字化が theme.yml で実機に無害か（モデル yml と同じ留保）
- 公式テーマ集のライセンス条項（RESEARCH.md §7 の「要確認」のまま。再配布機能では出典表示を必須とする方針は変わらない）
