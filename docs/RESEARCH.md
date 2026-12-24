# EdgeTX Customizer 調査報告書（RESEARCH）

- 調査日: 2026-11-10
- 対象仕様: 「Codex 開発指示書 EdgeTX Customizer Version 1.2」§20 の初回調査タスク
- 方法: EdgeTX 公式リポジトリ群をローカルにクローンし、実データとファームウェアソースで確認した。
  推測は混ぜていない。各項目に確度（**公式確認** = 一次資料で直接確認 / **二次情報** / **未確認**）を付けた。
- クローンした一次資料（`~/workspace/edgetx-research/`）:
  - `EdgeTX/edgetx`（ファームウェア本体、スパースチェックアウト、main ブランチ 2026-11-10 時点）
  - `EdgeTX/edgetx-sdcard`（公式 SD 内容物）
  - `EdgeTX/edgetx-sdcard-sounds`（公式サウンドパック生成リポジトリ）
  - `EdgeTX/lua-scripts`（公式 Lua Scripts Gallery のデータ）
  - `EdgeTX/themes`（公式テーマ集、tarball 取得）
  - `shu25/betaflight-startupLogoExporter`

---

## 1. SD カードの実際の構成

**公式確認**（`edgetx-sdcard` リポジトリ実物）

- 公式 SD 内容物は「画面クラス」単位で配布される。クラスは以下の 7 種:
  `bw128x64` / `bw212x64` / `c320x240` / `c320x480` / `c480x272` / `c480x320` / `c800x480`
- 実際の SD ルートは、共通部品 `global/` と画面クラス別フォルダをマージして生成される
  （生成スクリプト `generate.py` がリリース ZIP を組み立てる）。
  - `global/`: `FIRMWARE/`、`LOGS/`、`MODELS/`、`RADIO/`、`SCREENSHOTS/`、`SOUNDS/`（中身は README のみ）、
    およびバージョンマーカーファイル `edgetx.sdcard.version`（現在の内容は `2.12`）
  - 画面クラス別: `SCRIPTS/`（FUNCTIONS/MIXES/TELEMETRY/TOOLS/WIZARD 等）、`WIDGETS/`、`TEMPLATES/`、
    `IMAGES/`（bw212x64 とカラークラスのみ。**bw128x64 には IMAGES フォルダ自体が存在しない**）
- 機種判定に使える機械可読データが公式に存在する:
  - `edgetx-sdcard/sdcard.json`: 全 47 機種について `[表示名, ファームウェアファイル接頭辞, 画面クラス]` の対応表
  - `edgetx/fw.json`（ファームウェアリポジトリ側）: `[表示名, 接頭辞]` の対応表
  - 例: ファームウェアファイル名の接頭辞 `tx16s-` → `c480x272`、`t14-`/`t20-`/`t20v2-`/`zorro-`/`pocket-` → `bw128x64`
- ファームウェア側のパス定義（`radio/src/sdcard.h`、**公式確認**）:
  `/MODELS`、`/RADIO`、`/SOUNDS/en`（デフォルト言語パス）、`/IMAGES`、`/FIRMWARE`、`/BACKUP`、
  `/SCRIPTS`、`/WIDGETS`、`/THEMES`、`/LOGS`、`/SCREENSHOTS`、`/TEMPLATES`、`/LAYOUTS`
- つまり仕様書 §4.2 の主要フォルダ一覧は実態と概ね一致するが、固定構成ではなく
  「global ＋ 画面クラス」の合成であり、機種（画面クラス）によって存在しないフォルダがある。

## 2. 本体設定・モデル設定の保存形式（最重要）

**公式確認**（ファームウェア `radio/src/storage/`、`radio/src/sdcard.h`）

現在の EdgeTX（YAML ストレージ採用ターゲット）では、本体設定もモデル設定も **SD カード上の YAML が実体**である。

- 本体設定: `/RADIO/radio.yml`
  - 書き込み時は `radio_new.yml` に書いてからリネームする安全な方式（ファームウェア自身が実施）
  - 破損検出時は `radio_error.yml` に退避して復旧を試みる
  - **YAML には `checksum` フィールドがあり、検証に使われる**。Customizer が radio.yml を書き換える場合は
    チェックサムの再計算仕様をファームウェア実装どおりに再現しないと、実機側で「破損」と判定される。
    → Phase 1 の最優先検証項目（§「設計上の問題点」参照）
- モデル設定: `/MODELS/model[00-99].yml`（モデル番号に対応するファイル名）
  - `/MODELS/labels.yml`（ラベル一覧）
  - カラー機（STORAGE_MODELSLIST 方式）のモデル索引は `/MODELS/labels.yml`
    （**訂正 2026-11-11 Phase 6 実装時**: 当初 models.yml と記録したが、現行ファームウェア
    ソースに models.yml の読み書きは存在せず、索引の実体は labels.yml
    （Labels/Sort/Models{ファイル名: {hash, name, labels, bitmap, lastopen}}、
    ModelsList::save() / yaml_labelslist.cpp で確認）だった）
    （公式 SD の MODELS/README にも明記）。モデル追加・削除・並び替え時はこの索引との整合が必須
  - `/MODELS/DELETED`、`/MODELS/UNUSED` サブフォルダ、`/BACKUP` へのモデルバックアップ機能がファームウェアに存在する
- YAML のスキーマはターゲットごとに異なる:
  `radio/src/storage/yaml/yaml_datastructs_<target>.cpp` がターゲット別に存在し（例: `..._128x64.cpp`、`..._t20.cpp`）、
  フィールド構成・スイッチ数・画面依存項目が変わる。単一スキーマでの処理は不可能で、
  **プロファイル（画面クラス＋ターゲット）ごとにスキーマを分ける必要がある**。
- レガシー形式も残っている: `sdcard.h` には `radio.bin`（`/RADIO/radio.bin`）の定義も併存し、
  YAML 非採用ターゲット／旧バージョンではバイナリ形式が現役。対応範囲は EdgeTX バージョンと
  ターゲットで明示的に区切る必要がある。
- 仕様書 §5・§6 の注意（「SD だけでは変更できない設定があると偽らない」）は正しいが、実態は逆方向にも注意が必要:
  YAML 採用機では radio.yml / model yml が「コピー」ではなく実機が直接読み書きする現行設定そのものなので、
  書き換えは実機設定の変更に直結する（その分、破損リスクとチェックサムの重要度が高い）。

## 3. 音声形式

**公式確認**（ファームウェア `radio/src/audio.h`、`radio/src/audio.cpp`、`edgetx-sdcard-sounds` README）

- ファームウェア内部の再生レートは **32,000 Hz 固定**（`AUDIO_SAMPLE_RATE 32000`）
- WAV 再生時のリサンプルは「ファイルのサンプリングレートが 32000 を割り切る場合」のみ整数比で実施される
  （`audio.cpp`: `state.freq * (AUDIO_SAMPLE_RATE / state.freq) == AUDIO_SAMPLE_RATE` の条件）。
  実用上受け付けられるのは **8 kHz / 16 kHz / 32 kHz**（および 32000 の約数）。
  44.1 kHz や 22.05 kHz のファイルは正しく再生できない前提で変換対象にすべき。
- 対応コーデックは PCM の 16bit（S16LE）と 8bit。内部ミキシングは 16bit。
- 公式サウンドパックの配布形式は README に明記: **「16-bit PCM WAV, Mono, 32kHz」**。
  公式の変換レシピも `ffmpeg -ar 32000 -ac 1 -sample_fmt s16` と提示されている。
- したがって仕様書 §9.3 の初期プリセット（32k/16bit/Mono を筆頭に 16k、8k）は実仕様と整合する。**根拠が取れたのでプリセットとして採用可**。
- サウンドパックは SD 本体リポジトリとは別に `edgetx-sdcard-sounds` で言語別に配布され、
  `/SOUNDS/<言語>/` に配置される（ファームウェアのデフォルトは `/SOUNDS/en`）。
- TTS について: 公式サウンドプロジェクト自体が Azure / ElevenLabs / Google Cloud TTS で音声を生成している
  （`voice-gen-azure.py` 等）。仕様書 §9.5 の「外部 TTS を独立モジュール化し、外部送信を明示する」方針は公式の実例とも一致する。
- 実装含意: WAV→WAV 変換は Web Audio API + 自前リサンプラで足り、**FFmpeg.wasm は必須ではない**
  （MP3/OGG/FLAC のデコードは `decodeAudioData` で可能）。FFmpeg.wasm は巨大でライセンス確認も要るため、
  必要性が証明された場合のみ後期フェーズで検討すべき。

## 4. 画像・ロゴ・テーマ

### 4.1 起動ロゴ／終了画像（Logo Studio の前提が機種で割れる）**公式確認**

- **カラー機: SD で差し替え可能**
  - 起動ロゴ: `/IMAGES/splash.png`（画面解像度ぴったりの PNG）。存在しない場合のみ
    ファームウェア内蔵ロゴ（LZ4 圧縮ビットマップ）にフォールバックする
    （`radio/src/gui/colorlcd/startup_shutdown.cpp` の `drawSplash()`、`radio/src/sdcard.h` の `SPLASH_FILE`）
  - 終了画像: `/IMAGES/shutdown.png`。v2.10.0 で追加された機能（公式リリースノート）
- **モノクロ機（128×64 / 212×64）: SD での差し替えは不可能**
  - スプラッシュはファームウェアにコンパイルされたビットマップのみで、SD を読む経路がソースに存在しない
  - 変更手段は EdgeTX Companion がファームウェアイメージ自体を書き換えて再フラッシュする方式のみ
  - Companion 取り込み時の画像仕様: 128×64 = 1bit BMP、212×64 = 4bit BMP（RLE サイズ上限あり）
- **初期対応 5 機種のうち 4 機種（T14 / T20 / Zorro / Pocket）は 128×64 モノクロ**であり、
  Logo Studio が SD 経由で起動ロゴを設定できるのは **TX16S（カラー機）のみ**。
  モノクロ機向けは「Companion 方式のファームウェア書き換え用に 128×64 1bit BMP を生成する」機能として
  再定義するか、対象外と明示する設計変更が必要（仕様書 §8 への最大の訂正点）。

### 4.2 モデル画像 **公式確認**

- `/IMAGES/` の主用途はモデル画像。画面クラスで仕様が異なる:
  - カラー機: PNG（24bit）、**192×114**、`/IMAGES/`
  - 212×64: BMP **4bit グレースケール**、**64×32**（ファームウェアが上限超過を拒否）
  - **128×64: モデル画像機能自体がない**（IMAGES フォルダも公式構成に存在しない）
- モデル画像のファイル名長制限は【2026-11-10 ファームウェア一次資料で確定】：モデル yml の `bitmap` フィールド容量は画面クラス別で、カラー機14バイト／212×64機10バイト／128×64機はフィールドなし。格納値は拡張子込み（実例 `"ehawk.bmp"`）。二次資料の「モノクロ6文字／カラー9文字＋拡張子」はこの容量と一致せず、バリデーション規則としては使わない。詳細は `docs/PHASE0_HEX_BITMAP.md` §2。

### 4.3 テーマ **公式確認**（`EdgeTX/themes` の `structure.md` と実物）

- テーマは `/THEMES/<テーマ名>/` フォルダ単位。必須 5 ファイル:
  `theme.yml`（名前・作者・説明＋色設定）、`logo.png`（テーマ選択画面のバナー）、`screenshot1.png`〜`screenshot3.png`
- 任意: 解像度別背景 `background_320x240.png` / `background_320x480.png` / `background_480x272.png` /
  `background_480x320.png` / `background_800x480.png`、`readme.txt`
- `theme.yml` の色変数は 13 個（PRIMARY1〜3、SECONDARY1〜3、FOCUS、EDIT、ACTIVE、WARNING、DISABLED、QM_BG、QM_FG）。
  **QM_BG / QM_FG は EdgeTX 2.12 で追加**された変数で、テーマスキーマ自体がバージョン依存。
- 公式テーマ集には 66 テーマが収録されている。
- テーマはカラー機の機能であり、128×64 モノクロ機は対象外。Theme Studio はカラー機優先の設計が妥当。

### 4.4 Betaflight Startup Logo Exporter の調査 **公式確認（実物クローン）**

- **ライセンスなし（LICENSE ファイルも README も著作権表示もなし）**。デフォルトで All Rights Reserved のため、
  **コードの再利用は作者の許可なく不可**。仕様書 §8 の「ライセンス条件に従って活用」は現状成立しない。
- 中身: ブラウザ完結のロゴエディタ（Fabric.js）。出力は `betaflight_logo.png`（**288×72 px**、緑＝透明マーカー付き 2 値化 PNG）。
- Betaflight 側の適用経路は OSD フォントグリフ（12×18 px セル × 96 文字）として FC に書き込む方式であり、
  「SD に画像ファイルを置く」EdgeTX の方式とは根本的に異なる。
- 転用できるのは編集 UX と画像処理パイプライン（クロマキー、しきい値 2 値化、縁取り、固定キャンバス書き出し）の
  **考え方のみ**。変換仕様・適用経路は EdgeTX 側に全面新規設計が必要。

## 5. Lua Scripts Gallery のデータ構造

**公式確認**（`EdgeTX/lua-scripts` 実物、`scripts.json` 全 73 件を解析）

- `scripts.json` の各エントリが持つキーは全件共通で以下の **6 つのみ**:
  `name` / `category` / `description` / `infourl` / `images` / `tags`
- **ダウンロード URL、作者、バージョン、ライセンス、対応機種、対応バージョンのフィールドは存在しない。**
- カテゴリの実態（仕様書 §10.3 の想定と異なる）:
  Telemetry & Widgets 24 件 / Radio Tools 19 件 / GPS & Mapping 10 件 / Logging & Analysis 8 件 /
  Flight Controller Config 6 件 / Games & Fun 5 件 / Audio & Media 1 件（計 73 件）。
  スキーマ定義 `scripts.schema.json` が同リポジトリに存在し、カテゴリ・タグの語彙管理も行われている。
- **このリポジトリには .lua ファイルが 1 つも含まれていない**（スクリーンショット置き場 `ASSETS/` と索引のみ）。
  各スクリプトの実体は `infourl` が指す外部プロジェクト（多くは個別の GitHub リポジトリ）に存在する。
- したがって仕様書 §10 の「ワンクリックインストール・依存関係取得・更新比較」は Gallery データだけでは実装不可能。
  実装には (a) プロジェクトごとの GitHub Connector（リリース/タグ取得）、(b) 保存先・依存ファイル・バージョンを
  Customizer 側で管理する独自マニフェスト層、が必須になる。§11 のパッケージマニフェストは「公式仕様と区別する独自仕様」
  として正しく位置づける必要がある。
- 検索（§10.4）は Gallery の範囲なら name/description/category/tags で実現可能。
  「対応機種・対応 EdgeTX バージョン検索」は元データに無いため、tags（`color` / `black-and-white` 等）からの
  画面クラス推定までが限界で、それ以上は独自マニフェスト側の情報になる。

## 6. 対応機種プロファイル（初期 5 機種）

**公式確認**（`sdcard.json` の画面クラス対応）＋ メーカー公式/二次情報（画面・ターゲット）

| 機種 | EdgeTX ターゲット | 画面 | 区分（sdcard.json） | 備考 |
|---|---|---|---|---|
| Jumper T14 | `t14` | 128×64 モノクロ OLED（2.42″）※二次情報 | bw128x64 | SD は内蔵チップ式という仕様表記載あり（二次情報、要実機確認） |
| Jumper T20 | `t20` / V2 は `t20v2` | 128×64 モノクロ OLED（1.3″）※二次情報 | bw128x64 | **T20S は独立ターゲットではなく**ジンバル違いのみ。T20 と T20 V2 は別ターゲットとして区別必須 |
| RadioMaster Zorro | `zorro` | 128×64 モノクロ LCD（メーカー公式） | bw128x64 | MCU 正確な型番は公式資料に記載なし（未確認） |
| RadioMaster TX16S | `tx16s` | 480×272 カラー TFT タッチ（メーカー公式） | c480x272 | 初代/Mark II/MAX で共通ターゲット。**TX16S MK3 は別ターゲット `tx16smk3`（800×480）で混同厳禁** |
| RadioMaster Pocket | `pocket` | 128×64 モノクロ LCD（メーカー公式） | bw128x64 | MCU は販売店転載の「STM32VGT6」のみ（未確認） |

- 画面クラスは実質 2 種（カラー 480×272 と モノクロ 128×64）に集約されるため、初期プロファイルは作りやすい。
- 一方で機能対応は画面クラスで大きく割れる: テーマ・splash/shutdown・モデル画像はカラー側のみ、
  212×64 クラスは初期対象に含まれない（将来追加時はモデル画像 BMP 仕様が別途必要）。
- T14 / T20 系の「内蔵チップ式ストレージ」は、USB マスストレージとして見える前提ならフォルダ/ZIP 取り込みは成立するが、
  「リムーバブル SD カード」の前提で書かれた文言・フロー（Phase 7 の直接書き込み含む）は実機確認が必要。

## 7. ライセンス整理

- EdgeTX ファームウェア / lua-scripts / edgetx-sdcard-sounds: **GPLv2**
- `edgetx-sdcard` / `themes`: リポジトリルートに LICENSE ファイルを確認できなかった（**要確認**。
  収録アセット個別の扱いに注意し、再配布機能では出典表示を必須とするのが安全）
- betaflight-startupLogoExporter: **ライセンスなし（再利用不可）**（§4.4）

## 8. 未確認事項（実機・追加調査が必要）

1. radio.yml / model yml の `checksum` 再計算仕様の完全な再現可否（ファームウェア `yaml` パーサ実装の精読＋実機往復テストが必要）
2. モデル画像のファイル名長制限【2026-11-10 一次資料で確定：カラー14／212×64は10／128×64はフィールドなし、拡張子込み。詳細は `docs/PHASE0_HEX_BITMAP.md` §2。残るのは実機での表示確認のみ】
3. T14 / T20 の内蔵ストレージが PC からどう見えるか（USB マスストレージ可否、書き込み手順）
4. Zorro / TX16S / Pocket の MCU 正確な型番（プロファイル表示用途なら未確認のまま「不明」と表示すれば実害なし）
5. `edgetx-sdcard` / `themes` のライセンス条項の最終確認
6. EdgeTX Companion のモデルインポート形式との相互運用範囲（Phase 5 で調査）
7. 各機種での実機検証全般（本調査はすべて一次資料ベースであり、実機未検証）
