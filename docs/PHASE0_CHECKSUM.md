# Phase 0 先行検証メモ：YAML checksum の正体

- 作成日: 2026-11-10
- 対象: `~/workspace/edgetx-research/edgetx`（2026-11-10 時点の main クローン）
- 位置づけ: ROADMAP.md の C4 / Phase 0（最大リスクとされた checksum）の先行切り分け。実機検証は未実施。

## 結論（3点）

1. **radio.yml の checksum は CRC-16/CCITT-FALSE**（多項式 0x1021、初期値 0xFFFF、MSB-first、xorout なし）。標準的な既知アルゴリズムで、JS/Python への移植は自明。
2. **モデル yml には checksum の検証も書き込みもない。** `readModelYaml` は checksum 判定に `NULL` を渡し、`writeModelYaml` は checksum `0`（＝行を書かない）で書き出す。C4 のリスクは radio.yml だけに絞れる。
3. **読み込み側の検証は「編集後の生バイト列」に対するもの。** そのためテキスト編集＋ checksum 再計算という素直な方式で読み込み検証を通過する見込みが高い。ただし実 radio.yml サンプルと実機での確認はまだ必要。

## 根拠（ファームウェアソース）

### アルゴリズム

- `radio/src/crc.cpp:100-108` — `crc16(index, buf, len, start)`、テーブル `crc16tab_1021`（多項式 0x1021）を使用。
- `radio/src/storage/sdcard_yaml.cpp:50,90` — 読み込み時は `calculated_checksum = 0xFFFF` から開始し、`crc16(0, ...)` で逐次更新。
- 既知の検査値で確認済み：`"123456789"` の CRC は `0x29B1`（CRC-16/CCITT-FALSE の標準検査値と一致）。

### 読み込み側の検証対象（radio.yml）

- `radio/src/storage/sdcard_yaml.cpp:36-113`（`readYamlFile`）
  - 先頭行が `checksum: ` で始まる場合、その行（末尾の `\r\n` を含む）を読み飛ばし、残りの生バイト列全体に対して CRC を計算する。
  - ファイルの checksum 値と計算値が一致すれば `Success`。
  - 読み取りは 31 バイトずつのブロックで行われ、checksum 行は「最初のブロック内に完全に収まる」ことが前提。`checksum: 65535\r\n` は 17 バイトなので余裕で収まる。
  - ファームウェアの書き込みは `checksum: N\r\n`（`writeFileYaml`、同ファイル 255-290 行目）。

### 書き込み側との関係（ここがポイント）

- ファームウェア自身の書き込み時 checksum は、ファイルの生バイトではなく `YamlTreeWalker::generate` が生成するシリアライズ結果に対して計算される（`YamlFileChecksum`、同ファイル 212-232 行目）。
- しかし読み込み側は生バイト列で検証する。したがって Customizer が「YAML をテキスト編集し、編集後の全文（checksum 行を除く）で CRC を再計算して先頭行に書く」方式なら、読み込み検証は通るはず。**生成シリアライズの完全な再現は不要。**
- 残る本当の難所は checksum ではなく、ROADMAP で指摘済みの「未知キー・コメント・キー順を落とさないラウンドトリップ」方式の選定。

### モデル yml に checksum はない

- `readModelYaml`（同ファイル 320 行目付近）は `readYamlFile(..., NULL)` を呼ぶため checksum 判定をしない。
- `writeModelYaml` は `writeFileYaml(..., 0)`（checksum `0` ＝行なし）。
- したがってモデル編集では checksum を気にする必要はない。ただし `checksum:` 行が先頭にあっても読み込み側は読み飛ばすだけなので、誤って付けても害はない（付けないのが正しい）。

### 救済経路（2つ、参考情報）

- **checksum 行なしの旧ファイル扱い**：`file_checksum == 0` かつファイル全体が 25 バイト超なら、計算値と無関係に `Success` になる（同ファイル 99-105 行目）。checksum 行を付けずに出しても読み込みは通る見込み。ただしファームウェアが次回保存時に checksum 付きで書き戻すため、正規の方式は「付ける」こと。
- **manuallyEdited フラグ**：checksum 不一致でも、読み込んだ設定内の `manuallyEdited` が 1 なら不一致を無視して受け入れ、保存し直す（`loadRadioSettingsYaml`、同ファイル 140-150 行目）。このフラグは各ターゲットの `yaml_datastructs_<target>.cpp` に `YAML_UNSIGNED("manuallyEdited", 1)` として存在する。Customizer が積極的に使うべき経路ではないが、万一の不一致時の実機挙動として知っておく価値がある。

## 検証済みの再現テスト（Python、2026-11-10 実施）

CRC-16/CCITT-FALSE を Python で実装し、ファームウェアの読み込み処理（31 バイトブロック、先頭行スキップ）をシミュレーションした。

- 入力：公式 SD リポジトリの実物テンプレート `sdcard/c480x272/TEMPLATES/1.Wizard/1.Plane.yml`（4,490 バイト、checksum 行付きに加工）
- 結果：計算した CRC `37889` と、ブロック分割シミュレーションの再計算値が一致（`match True`）。
- 意味：アルゴリズムとブロック分割の影響なしが確認できた。ただしこれは自己整合性の確認であり、**実機の radio.yml に対する検証ではない**。

### 参考実装（Python）

```python
def crc16_ccitt_false(data: bytes, crc: int = 0xFFFF) -> int:
    for b in data:
        crc ^= b << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return crc

def stamp_radio_yml(body: bytes) -> bytes:
    # body は checksum 行を除いた YAML 全文（改行コードは原文のまま）
    return f"checksum: {crc16_ccitt_false(body)}\r\n".encode() + body
```

JS への移植時は `TextEncoder` で UTF-8 バイト列化し、同じビット演算を行えばよい。`checksum:` 行の直後はファームウェアと同じ `\r\n` を使うこと。

## Phase 0 の残作業（スコープ縮小版）

1. 実物の radio.yml サンプルを入手し、上記方式で checksum を再計算して一致することを確認する（SD リポジトリには radio.yml の実サンプルがなく、テンプレートしかないため未実施）。
2. YAML ラウンドトリップ方式の選定：未知キー・コメント・キー順を保持できる編集方式（js-yaml の parse→stringify では落ちる危険あり）を実サンプルで検証する。**これが Phase 0 の主課題として残る。**
3. 実機での読み込み確認：書き戻した radio.yml を実機で読ませ、正常に起動・設定反映されること。

## ROADMAP への反映提案

- C4 は「受け入れ」でよい。ただし注記を追加する価値がある：checksum 自体は既知アルゴリズムで再現可能であり、Phase 0 の主リスクは「ラウンドトリップ方式」と「実機確認」に移った、と。
- Phase 0 の完了条件に「実 radio.yml での checksum 再現」を明記し、「モデル yml は checksum 対象外」であることを追記する。
