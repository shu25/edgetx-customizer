# Phase 10 第一弾: ExpressLRS 設定埋め込み .bin 生成（PHASE10_ELRS）

- 調査・実装日: 2026-11-11
- 範囲: ESP 系 Unified ファームウェアへの設定埋め込みと .bin 生成まで。
  書き込み（esptool-js によるフラッシュ）は次スライスで、本スライスでは行わない
- 一次資料:
  - ExpressLRS 本体（master をクローン）: `src/lib/OPTIONS/options.h` / `options.cpp`、
    `src/python/binary_configurator.py`、`src/python/UnifiedConfiguration.py`、
    `src/lib/CONFIG/config.cpp`
  - 公式 Web Flasher（master をクローン）: `src/js/configure.js`、`src/js/phrase.js`、
    `src/js/firmware.js`、`get_artifacts.sh`
  - 公式 artifactory（artifactory.expresslrs.org）の v4.1.0 firmware.zip 実物
    （インデックスのタグ `4.1.0` → ハッシュ `a9d4a9cb5b5687c4c9d7e9e7fbdf44ad93651da6`）

## 1. 設定の埋め込み方式（ESP 系）

### 1.1 置き場所: アプリイメージ直後の設定ブロック

ファームウェアは起動時に、アプリイメージの直後（フラッシュ上の
`アプリケーションパーティション先頭 + ESP.getSketchSize()`）から設定を読む
（`options.cpp` の `options_init()`）。レイアウトは `options.h` の定数が正:

| オフセット（ブロック先頭から） | サイズ | 内容 |
|---|---|---|
| 0 | 128 | product_name（NUL パディング文字列） |
| 128 | 16 | device_name（Lua 表示名、NUL パディング） |
| 144 | 512 | **options JSON**（NUL パディング） |
| 656 | 2048 | hardware JSON（デバイス別レイアウト用） |
| 2704 | — | （任意でロゴ画像が続く場合がある） |

options の読取り位置は `options.cpp` の `optionConfigOffset = 128 + 16`、
領域サイズは `ELRSOPTS_OPTIONS_SIZE = 512`。

出荷時のデフォルト JSON はリリースビルドが埋め込む。実測した
Unified_ESP32_2400_TX (FCC, v4.1.0) の内容:
`{"flash-discriminator": 1875333598, "wifi-on-interval": 60, "domain": 0}`

なお `options.h` には packed 構造体 `firmware_options_t`（先頭 8 バイトの
マジック付き）も定義されているが、これは **STM32 機向け**の形式で、
ESP のフラッシュ表現は上記の JSON である（混同注意。STM32 側は §5）。

### 1.2 イメージ終端の算出

ブロック先頭 = ESP イメージの終端。公式 Web Flasher `configure.js` の
`#findFirmwareEnd` と同一手順を独立実装した:

- ESP32 / ESP32-C3 / ESP32-S3: 先頭バイト 0xE9、24 バイトヘッダ、
  セグメント数（バイト 1）ぶん「8 バイトのセグメントヘッダ + データ」を辿り、
  16 バイト整列した位置 + 32（イメージ末尾に付加される SHA-256 分）
- ESP8285: アプリイメージはファイルの 0x1000 から（先頭 0x1000 バイトは
  ブートローダ領域）。8 バイトヘッダから同様に辿り 16 バイト整列（+32 なし）

### 1.3 ターゲット名

`options.cpp`: `target_name[] = "\xBE\xEF\xCA\xFE" + TARGET_NAME` がイメージ内に
コンパイルされる。末尾 `_TX` / `_RX` で種別、名前中の `ESP32*` / `ESP8285`
でプラットフォームを判定し、§1.2 の算出結果と食い違う場合は拒否する。

### 1.4 UID 導出（バインディングフレーズ）

フレーズそのものの MD5 ではない。ビルド定義文字列まるごとが対象:

```
UID = MD5(UTF-8('-DMY_BINDING_PHRASE="<フレーズ>"')) の先頭 6 バイト
```

出典は 3 箇所で一致: 本体 `binary_configurator.py` `generateUID()`、
Web Flasher `phrase.js` `uidBytesFromText()`、ファームウェア
`config.cpp` の `BIND_KEY` 接頭辞。
既知答（Python hashlib で計算し、TS 実装と照合済み）:
`phase10-test-phrase` → `[61, 37, 73, 27, 232, 2]`、
`mybindphrase` → `[39, 9, 215, 176, 244, 173]`。

注意: デスクトップ版 `binary_configurator.py` には「カンマ区切りの数値列を
生 UID として解釈する」分岐があるが、Web Flasher には無い。本実装は
Web Flasher に合わせて常に MD5 導出とする（数値列をフレーズとして渡すと
公式デスクトップ版とは異なる UID になる）。

### 1.5 編集対象キー（options JSON）

`options.cpp` の `saveOptions()` / 読取り側で使われるキー名に限定し、
書き込みは公式ツールの生成物と同範囲にした:

- 共通: `uid`（フレーズから導出。削除も可）、`wifi-on-interval`（秒、-1 = 無効）、
  `wifi-ssid` / `wifi-password`（自宅 WiFi。バッファ上限 32 / 64 バイト）
- TX: `tlm-interval`（ms）、`fan-runtime`（秒）、`unlock-higher-power`（真偽）
- RX: `rcvr-uart-baud`、`lock-on-first-connection`（真偽）
- `flash-discriminator`: 生成のたびに新しい乱数（1〜2^31-1、Web Flasher と同じ範囲）へ
  更新する。これが変わるとデバイスは LittleFS 側の旧 `options.json` より
  フラッシュ埋め込み設定を優先する（`options.cpp` の判定どおり）ため必須の更新
- **`domain` は決して書き換えない**（§3）。既存の未知キーも保持する

## 2. 規制ドメインの扱い

- 2.4GHz 帯: ドメインは **ファイル選択そのもの**で決まる。配布 ZIP は
  `firmware/FCC/...` と `firmware/LBT/...` の別ビルドであり（FCC と LBT の
  Unified_ESP32_2400_TX はファイルサイズ自体が異なる）、公式
  `binary_configurator.py` の `--lbt` もディレクトリ選択である。
  両ビルドとも options の `domain` は 0 で、これは書き換え対象ではない
- 900MHz 帯（SX127X）: Web Flasher は `options.domain` を書く
  （au_915=0, fcc_915=1, eu_868=2, in_866=3, au_433=4, eu_433=5,
  us_433=6, us_433_wide=7, th_920=8 — `binary_configurator.py` の
  `domain_number()`）。ただし本スライスでは安全のため、900 帯ビルドでも
  `domain` は保持専用とし変更しない（UI でも変更手段を提供しない）
- UI は ZIP から取り込んだ場合にだけ地域を表示でき、単体 .bin では
  「ファイルからは判定不可」と正直に表示する（地域は .bin 内に記録されていない）

### 技適についての注意（UI にも明記）

ExpressLRS 機器の多くは日本の技術基準適合証明（技適）を取得していない。
ドメイン選択肢にも日本向け地域は無く（2.4GHz は FCC / LBT のみ）、
本ツールはドメインを変更する手段を提供しないが、使用可否の判断は
ユーザー自身が行う前提である。

## 3. 実物検証（v4.1.0、2026-11-11）

配布 ZIP の全 36 バイナリ（ESP32 / C3 / S3 / 8285、2400 / 900 / LR1121、
TX / RX、FCC / LBT）を走査した結果:

- 全 36 件で「ファイルサイズ − 算出したイメージ終端 = **2704**」が一致
- 全 36 件で product = "Unified"、options JSON がパース可能、hardware 領域は全 0
- 全 36 件でターゲット名マジックは **ちょうど 1 回**だけ出現し、名前が読める

代表値（Unified_ESP32_2400_TX / FCC）: サイズ 1,622,544、イメージ終端
1,619,840、options 領域は 1,619,984 から 512 バイト。

ラウンドトリップ（実物 ESP32 TX / FCC に対して Python と出荷 TS コードの両方で実施）:
フレーズ `phase10-test-phrase` の UID と flash-discriminator を書き換え →
サイズ不変、差分は options 領域（1,619,984〜1,620,496）の中だけ、
再パースで UID 一致を確認。出荷 TS 実装でも ESP32 (FCC/LBT)、ESP8285、
ESP32-S3 RX の実物 4 件で特定オフセットが上記実測と一致し、パッチが通ることを
使い捨てテストで確認した（実物は同梱しないため恒常テストには含めない）。

## 4. 特定の決定的条件（実装）

次を全て満たす解釈がちょうど 1 つの場合のみ特定成功とする（Phase 7 と同方針）:

1. ターゲット名マジックがちょうど 1 回で、名前が `[A-Z0-9_]+` として読める
2. ESP32 系 / ESP8285 のどちらか一方の終端算出だけが成立する
3. その終端位置の設定ブロックが構造検証を通る（product / device が
   NUL パディング ASCII、options が JSON オブジェクトとしてパースでき
   残りが全 0、hardware が全 0 か '{' 始まり）
4. ターゲット名のプラットフォーム表記と算出に使った解釈が一致する

1 つでも外れれば理由つきで拒否し、パッチは行わない。オフセットの推測はしない。

## 5. 対象外（今回実装しないもの）

- **STM32 機**: 設定は packed 構造体 `firmware_options_t` をマジック
  `BE EF BA BE CA FE F0 0D` で探してインプレースに書く別方式
  （Web Flasher `configure.js` の `#configureSTM32`）。方式自体は確認済みだが
  本スライスの対象は ESP 系のみとし、STM32 の .bin は特定段階で拒否される
- **書き込み（フラッシュ）**: esptool-js（Apache-2.0）による WebSerial 書き込みは
  次スライス。併せて必要な bootloader.bin / partitions.bin / boot_app0.bin の
  配置（ESP32 は 0x1000 / 0x8000 / 0xE000 / 本体 0x10000）も次スライスで扱う。
  本スライスの生成物は「アプリアドレスに書く 1 ファイル」であり、
  WiFi WebUI の Firmware Update へアップロードする形式でもある
- デバイス別（非 Unified）ビルド: リリース ZIP が Unified のみの構成のため
  実物未確認。構造検証を通れば処理はするが、動作保証の対象は Unified とする
- AirPort 関連（`is-airport` / `airport-uart-baud`）、ブザーメロディ
  （ESP の JSON ではなく STM32 構造体側 / 別経路）: 未対応

## 6. 配布と CORS

ファームウェアは GitHub Releases ではなく artifactory 配布
（`https://artifactory.expresslrs.org/ExpressLRS/index.json` が
タグ → ハッシュ対応表、実体は `<ハッシュ>/firmware.zip`、約 29MB @ v4.1.0）。
artifactory の応答には CORS ヘッダが無いことを実測したため、UI の本線は
Phase 7 と同じく「リンクでダウンロード → ファイル選択（.bin / ZIP）」とする。
ZIP の場合は地域 × ターゲットの一覧からユーザーに選ばせる（推測で選ばない）。
