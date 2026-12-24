# EdgeTX Customizer 実装計画（ROADMAP）

- 作成日: 2026-11-10
- 前提: `docs/RESEARCH.md` の調査結果（一次資料で確認済みの事実）に基づく。
- 仕様書 v1.2 の Phase 構成を基本としつつ、調査で判明した訂正点を各所に反映した。
- 位置づけ（2026-11-11 方向決定）: 目標は「Web ブラウザで動く EdgeTX Companion 代替」。
  インストール不要で、Companion の中核機能（設定・モデルの読み書き、SD 管理、ファームウェア書き込み、
  モノクロ機のロゴ差し替え）を Web 上で再現することを目指す。
- 拡張方針（2026-11-11 追加決定）: 対象をプロポ側だけに閉じず、**FPV でカスタムできるもの全てを
  1 つの Web ツールでセットアップできる**統合ツールへ拡張する（仮称: FPV Setup Studio）。
  モジュール構成: Radio（EdgeTX）/ FC（Betaflight）/ Link（ExpressLRS）/ ESC（Bluejay・BLHeli系）/
  VTX・OSD / Media（音声・ロゴ・フォント）。機体側との接続は WebSerial / WebUSB（Chromium 系）を前提とする。
  各モジュールは一次資料で実現可否を検証してから着手する（`docs/RESEARCH_FPV_MODULES.md` で別途調査）。

## 仕様書 v1.2 への訂正・変更点（調査結果による）

| # | 対象 | 変更内容 |
|---|---|---|
| C1 | §8 Logo Studio | SD で起動/終了ロゴを設定できるのはカラー機のみ（`/IMAGES/splash.png`、`/IMAGES/shutdown.png`）。初期 5 機種では TX16S のみ対象。モノクロ機は「Companion 方式（ファームウェア書き換え）用の 128×64 1bit BMP / 212×64 4bit BMP を生成する」別機能として分離し、SD 書き込み対象と混同しない → 2026-11-11 の方向決定（Web 版 Companion 代替）により、モノクロ機のロゴは Companion と同じファームウェアパッチ方式を Web で実装する方針で確定 |
| C2 | §8 参考プロジェクト | betaflight-startupLogoExporter はライセンスなしのためコード再利用不可。編集 UX と画像処理の考え方のみ参考にする |
| C3 | §10 Lua Library | Gallery の `scripts.json` にはダウンロード URL・版数・作者・ライセンスが無い。インストール機能は「Gallery 索引（検索・詳細）」と「プロジェクト別 GitHub Connector＋独自マニフェスト」を分けて設計する。カテゴリは実データの 7 分類に合わせる |
| C4 | §5/§6 Radio/Model | YAML 採用機では radio.yml / model yml が実機設定の実体。書き換えには `checksum` の再計算が必須条件。Phase 1 のうちに「読み取り→無変更書き戻し→実機で正常読み込み」の往復検証を最優先の技術スパイクとして実施する |
| C5 | §6 Model Editor | カラー機は `/MODELS/labels.yml`（モデル索引。**訂正 2026-11-11**: 当初想定の models.yml は現行 FW では未使用で実体は labels.yml）と整合させること。スキーマは画面クラス＋ターゲット別に分割する（`yaml_datastructs_<target>` が正） |
| C6 | §9 Sound Studio | 変換プリセットは 32kHz/16bit/Mono を正式採用（公式パックと同一形式）。対応入力レートの扱いは「32000 を割り切るレートのみ実機再生可」を前提に、32k への変換を標準とする。FFmpeg.wasm は採用せず Web Audio API + 自前 WAV エンコーダで実装する |
| C7 | §7 Theme Studio | テーマはカラー機専用機能として位置づける。theme.yml スキーマは EdgeTX バージョン依存（2.12 で QM_BG/QM_FG 追加）なのでバージョン別に扱う |
| C8 | §1/§12 機種プロファイル | 機種判定は `sdcard.json` / `fw.json`（公式の機械可読対応表）をデータソースにする。T20S は独立ターゲットとして扱わない。TX16S MK3（`tx16smk3`、800×480）を別機種として区別する |
| C9 | §4 SD Manager | SD ルートは「global ＋ 画面クラス」の合成が公式構成。取り込み時の機種推定は `edgetx.sdcard.version`、フォルダ構成、ファームウェアファイル名の順に根拠を積む |
| C10 | §13 安全性 | radio.yml / model yml の書き戻し時はファームウェア方式に倣い「一時ファイルに書いてからリネーム」に相当する安全な出力手順を ZIP/直接書き込み双方で踏む。破損時に実機が `radio_error.yml` へ退避する挙動も復旧案内に含める |

## 技術的な問題点（着手前に潰す順）

1. **YAML チェックサム**（最大のリスク）: 再計算仕様を再現できない場合、Radio Config / Model Editor は
   「読み取り専用＋差分表示」までが安全圏になる。Phase 1 スパイクで可否を確定させる。
2. **YAML ラウンドトリップ**: 未知キー保持（仕様書 §6）のため、js-yaml で「構文木を保持したまま編集する」方式が要る。
   通常の parse→stringify はコメント・キー順・未知キーを落とす危険があるため、編集方式を Phase 1 で決める。
3. **機種・バージョン判定の限界**: SD フォルダだけでは EdgeTX の正確なバージョンが分からない場合がある
   （`edgetx.sdcard.version` は SD 内容物の版でありファームウェア版と一致しないことがある）。
   判定は「確認済み／推定／不明」を UI で区別し、不明時は汎用プロファイル＋警告に倒す。
4. **File System Access API**: Chromium 系のみ対応。Phase 7 までは ZIP 出力を正規ルートとし、直接書き込みは拡張扱い。
5. **Lua の取得元ごとの差**: リリース ZIP 配布、リポジトリ直下配置、単体 .lua など配布形態がバラバラ。
   Connector は「取得元単位」でなく「配布形態単位」の部品化も検討する。
6. **T14/T20 の内蔵ストレージ**: PC からの見え方・書き込み可否が未確認。Phase 1 の対象からは外し、実機確認後に判断する。

## フェーズ計画（仕様書 §17 を調査結果で調整）

### Phase 0: 技術スパイク（新規追加、Phase 1 の前段）
- radio.yml の読み取り→無変更書き戻しで checksum が一致することの検証（単体テストとして自動化）
- モデル yml（128x64 系とカラー系の 2 系統）のラウンドトリップ検証（未知キーを含む実サンプルで）
- 機種判定ロジックの検証: 実物の公式 SD ZIP（bw128x64 / c480x272）を入力に、画面クラスと `sdcard.json` 対応を引けること
- 完了条件: 上記 3 点の成否が文書化され、Phase 5/6 の実装可否が判定されていること

### Phase 1: 基礎部分（仕様書どおり＋判定基盤）
- React + TypeScript + Vite + Tailwind の雛形、PWA 化の下地
- ZIP インポート／フォルダインポート、ファイル一覧、SHA-256 ハッシュ管理、差分管理の土台
- 機種・画面クラス判定（C8/C9）、互換性ステータス表示（対応確認済み/条件付き/未検証/非対応）
- バックアップ（インポート時スナップショット）と ZIP 出力（変更ファイルのみ／完全構成）
- 完了条件: §19 の完了条件（ビルド・テスト・README・対応/未対応一覧の更新）

### Phase 2: メディア編集
- Sound Studio: 波形表示、トリミング、ノーマライズ、32k/16bit/Mono WAV 変換（Web Audio API）、一括変換（C6）
- Logo Studio（改訂）: カラー機向け splash.png / shutdown.png 変換（画面解像度一致、PNG 出力）、
  モデル画像変換（カラー: 192×114 PNG／212×64: 64×32 4bit BMP）、機種別プレビュー
- モノクロ機向けロゴは「ファームウェア書き換え用 BMP 生成」として別枠で提供し、SD 出力対象に含めない（C1）
- TTS はこのフェーズでは設計のみ（外部送信の明示 UI を含むモジュール境界の確定）

### Phase 3: Lua Library
- Gallery 索引の取得・キャッシュ、検索（name/description/category/tags）、詳細表示（infourl・画像）
- 独自マニフェスト層の設計と、配布形態が確認できたプロジェクトからの Connector 実装（少数から開始）
- インストール（保存先判定・競合検出・バックアップ・SHA-256 記録）、アンインストール、履歴
- 更新比較とロールバックはマニフェストに版数を持てた Connector の範囲でのみ有効化する

### Phase 4: テーマ・パッケージ
- Theme Studio（カラー機）: theme.yml 編集（13 色変数、バージョン別）、背景画像差し替え、プレビュー
- Package Manager: §11 マニフェストでの一元管理（Lua/テーマ/音声パック/画像/テンプレート）

### Phase 5: モデル編集
- Phase 0 の結果を前提に、画面クラス別スキーマで Model Editor を実装
- Inputs/Mixes/Outputs/Curves/Flight Modes/Special Functions/Telemetry の段階的対応
  （未対応項目は「保持して書き戻す」ことをテストで保証）
- カラー機は labels.yml 索引との整合処理を含む（Phase 6 で実装済み）
- Companion との相互運用はこのフェーズで調査・検証する

### Phase 6: 本体設定
- Radio Config: radio.yml のスキーマ範囲で編集 GUI 化
- YAML 非採用（レガシー）ターゲットは対象外と明示する

### Phase 7: 直接書き込み
- File System Access API による SD 書き込み（差分のみ、書き込み前確認、書き込み後検証、復旧案内）※未着手
- 非対応ブラウザでは ZIP 方式へフォールバック（Phase 1 の出力を正とする）
- ファームウェアファイルの取り扱い（Companion 代替として追加）:
  - 公式ファームウェア（.bin）の取得・検証（`fw.json` のターゲット対応と照合）
    （2026-11-11 実装済み: 配布は GitHub Releases の `edgetx-firmware-v<版>.zip`。
    release-assets に CORS ヘッダが無いためブラウザ fetch では取得できず、
    「ダウンロード→ファイル選択で取り込み」が本線。詳細は `docs/PHASE7_SPLASH.md` §5）
  - モノクロ機向けスプラッシュのパッチ（2026-11-11 実装済み、128×64 のみ）:
    スプラッシュは `SPS\0`/`SPE\0` マーカーで挟まれた 1026 バイトの .lbm ペイロード
    （BMP ファイル形式ではない。画像変換は Logo Studio と同じコアを使う）。
    公式 v2.11.8 の pocket/zorro/t14 実 .bin で完全一致を実測し、特定できない場合は
    拒否する 2 段構えの特定を実装（`docs/PHASE7_SPLASH.md`）。
    212×64 は 4bit+RLE の別形式（固定長 3072 バイト配列）のため未対応
  - WebUSB 経由の DFU 書き込みは実現可否の調査から始め、保証できない間は
    「パッチ済み .bin のダウンロード＋書き込み手順案内」を正規ルートとする
    （現行どおりダウンロード＋ブートローダ手順案内が正規ルート。DFU は未着手）

### Phase 8: 完成・テスト
- （2026-11-11 実装済み）SD 直接アクセス（File System Access API）: 直接開いた SD への差分書き戻し
  （新規・変更のみ、削除はしない、書き込み後に読み戻しハッシュ照合）、取り込み直後スナップショットの
  保持とバックアップ ZIP ダウンロード、変更一覧とファイル単位／全体の復元。
  コアは `src/core/file-system/directAccess.ts` / `changes.ts`、フェイクハンドルでオフライン検証済み
- 複数機種（最低限 bw128x64 と c480x272 の実 SD 構成）での結合テスト
- オフライン動作、パフォーマンス、ドキュメント整備

### FPV 統合モジュール（拡張フェーズ、Radio 側の Phase 1〜4 と並行して調査→段階実装）

前提: 機体側デバイスとは WebSerial / WebUSB で接続する（Chromium 系ブラウザ必須）。
いずれも「読み取り＋バックアップ」から始め、書き込みは検証が済んだ範囲だけに解放する。

### Phase 9: FC モジュール（Betaflight）
（2026-11-11 調査完了、`docs/RESEARCH_FPV_MODULES.md`：**実装可能・難易度中**。
Betaflight Configurator 自体が Web/PWA 化され MSP over WebSerial が本番実証済み。
ライセンスは GPLv3 のため、プロトコル仕様（msp_protocol.h）からの独立実装とする）
- MSP による接続・設定読み取り（機体情報、PID、Rates、OSD、VTX テーブル、CLI）
- 完全バックアップの正規形式は CLI `diff all` テキスト（取得→保存→リストアは行単位再送）
- OSD フォント・起動ロゴのアップロード（MSP_OSD_CHAR_WRITE、フォントグリフ経由）
- 最初の範囲は読み取り＋バックアップまで。モーター系コマンドは初期除外
- **第一弾 実装済み（2026-11-11）**: MSP v1 コーデック＋セッション層＋WebSerial トランスポート
  （`src/core/msp/`）、FC セクション（`src/modules/fc/`）。接続→識別情報一式の表示
  （API/FC バージョン、ボード情報、機体名、ステータス）と CLI `diff all` バックアップの
  ダウンロードまで。SET 系・EEPROM_WRITE は定義自体に含めない読み取り専用スライス。
  テストはスクリプト化した疑似 FC でオフライン検証（Vitest 167 件）。実機 FC での接続確認は未実施
- **第二弾 実装済み（2026-11-11）**: PID / Rates / OSD / VTX の読み取り表示（引き続き
  読み取り専用）。FC 画面にタブ（概要 / PID / Rates / OSD / VTX）を追加し、各パネルに
  「読み取り専用」ラベル。レイアウトはファームウェア msp.c を 4.1.1 / 4.5.1 の
  2 タグで直接照合し、パースはセッションの API バージョンでゲートする。Vitest 205 件
  - MSP_PID (112) + MSP_PIDNAMES (117): PID_ITEM_COUNT × {P,I,D}。項目名は FC が返す
    名前表を正とし、取れない場合は先頭 3 軸のみ ROLL/PITCH/YAW（現行 pid.h の
    pidIndex_e は ROLL/PITCH/YAW/LEVEL/MAG の 5 項目）
  - MSP_RC_TUNING (111): **検証世代 API 1.41 / 1.42 / 1.43–1.46**（先頭部は両タグで同一）。
    スロットル制限は 1.41+、rate_limit は 1.42+、rates_type は 1.43+。
    dynThrPID / TPA ブレークポイントのスロットは API < 1.45 では実値、>= 1.45 では
    0 プレースホルダ（TPA は PID プロファイル側へ移動）のため採用しない。
    **API < 1.41 は未検証のため未対応**（生ペイロードのまま返す）。
    throttle_hover は API 1.47 で Configurator の読み取り実装でのみ確認
    （ファームウェア 4.5.1 には無い）
  - MSP_OSD_CONFIG (84): 個数がペイロード内蔵の自己記述形式で世代差を吸収。
    位置デコードは osd.h の OSD_X/OSD_Y（bit10 = HD の X 拡張、可視ビットは
    bit11+プロファイル）。要素名テーブルは osd.h の osd_items_e（4.5.1、80 項目）が
    出典で、範囲外は #n。ビデオ方式別グリッド（PAL 30×16 / NTSC 30×13 / HD 53×20）
    のプレビュー付き。カメラフレーム (1.43+)・リンク品質アラーム (1.46+) は
    残バイト数で判定。RSSI dBm アラーム (1.47) は Configurator でのみ確認
  - MSP_VTX_CONFIG (88) + MSP_VTXTABLE_BAND (137) / POWERLEVEL (138):
    テーブルがある場合はバンド/パワーレベルを 1 起点で順に読み取り、
    現在のバンド名・チャンネル周波数・出力ラベルを解決して表示。API 1.42+
  - 残り: 書き込み系（単一設定＋EEPROM_WRITE＋読み戻し検証のセット、API バージョンで
    ゲート）、CLI リストア、OSD フォント/ロゴ（MSP_OSD_CHAR_WRITE）、Rates の
    deg/s 換算表示、MSP v2。実機 FC での接続確認は未実施（疑似 FC のみ）

### Phase 10: Link モジュール（ExpressLRS）
（2026-11-11 調査完了：**FW 書き込みは実装可能**。公式 Web Flasher が esptool-js（Apache-2.0、再利用可）+
WebSerial を採用していることを確認。ランタイム設定の WebUI（http://10.0.0.1）は HTTPS ページから
mixed-content / PNA 制約で直接操作できないため、担当範囲は「設定埋め込み済み .bin の生成・
ダウンロード＋手順誘導」とし、Lua 経由の設定は Radio 側 Lua Library と連携する）
- バインドフレーズ等を設定済みファームウェア .bin の生成
  → **第一弾として実装済み（2026-11-11、`docs/PHASE10_ELRS.md`）**: ESP 系 Unified ファームウェア
  末尾の設定ブロック（options JSON 512 バイト）のインプレース書き換え。特定はイメージ終端算出
  （公式 Web Flasher と同一手順）＋ターゲット名マジック＋構造検証で決定的に行い、公式 v4.1.0 の
  全 36 バイナリで「末尾 2704 バイト = 設定ブロック」を実測。UID は公式式
  `MD5('-DMY_BINDING_PHRASE="..."')` の先頭 6 バイト。ドメインはファイル選択で決まるため
  保持専用とし書き換えない。STM32 機（packed 構造体方式）は対象外
- ESP 系ターゲットの WebSerial 書き込み（esptool-js 利用）→ 次スライス

### Phase 11: ESC モジュール
（2026-11-11 調査完了：**実装可能だが最高リスク**。経路は MSP_SET_PASSTHROUGH → 4way。
esc-configurator は AGPL-3.0 のため独立実装必須。最初の範囲は ESC 識別＋EEPROM 設定の
読み取り／バックアップまでとし、書き込みは実機検証とセットで最後に回す）
- 4way プロトコルによる ESC 設定読み取り・変更（Bluejay / BLHeli_S / AM32）
  → **第一弾として読み取り側を実装済み（2026-11-11）**: MSP_SET_PASSTHROUGH（空ペイロード、
  応答 = ESC 数）→ 4way（フレーム形式・CRC-16/XMODEM・コマンド/ACK は Betaflight
  `serial_4way.c` で照合）で識別し、DeviceInitFlash の DeviceInfo（署名/input/モード）を表示。
  署名表で確認済みの SiLabs 3 件（E8B1 / E8B2 は設定 0x1A00、E8B5 は 0x3000）だけ設定を読み、
  Bluejay はレイアウト全体（0xFF バイト）の主要項目までパース、BLHeli_S はバージョンと
  文字列フィールドまで（詳細項目は未対応）。Atmel / ARM 系は識別のみ（AM32 と BLHeli_32 の
  誤認回避）。書き込み系コマンドはクライアントの定義自体に含めていない
- ファームウェア書き込み（最終段階）

## 実機検証が必要な項目（現時点の一覧）

- radio.yml / model yml の書き戻しファイルが実機で正常に読み込まれること（Phase 0 の実機版）
- モデル画像のファイル名長：YAML フィールド容量は一次資料で確定済み（カラー機 14 文字／212×64 機 10 文字／128×64 機はフィールドなし、拡張子込み。`docs/PHASE0_HEX_BITMAP.md` 参照）。残りは実機での表示確認のみ
- T14 / T20 内蔵ストレージの PC からの見え方と書き込み可否
- splash.png / shutdown.png の実機表示（TX16S）
- 書き込んだ音声（32k 変換後）の実機再生

## 次のアクション

1. C1 は 2026-11-11 に確定（Web 版 Companion 代替、モノクロ機のロゴはファームウェアパッチ方式）。C2〜C10 は作業前提として進める（異議があればその都度修正）
2. Phase 0 スパイクのオフライン部分は完了（2026-11-11、12/12 テスト通過。`spikes/phase0/RESULTS.md` 参照）。残りは実物 radio.yml での確認と機種判定ロジックの検証
3. 次は Phase 1（雛形＋SD取り込み＋機種判定）に進める状態。着手は田中の判断待ち
