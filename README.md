# EdgeTX Customizer

EdgeTX 対応プロポの SD カード／設定データを Web ブラウザ上でカスタマイズするアプリケーション。
開発仕様: 「Codex 開発指示書 EdgeTX Customizer Version 1.2」（プロジェクト外で管理）

2026-11-11 の方向決定で、対象を **FPV でカスタムできるもの全て**（プロポ＝EdgeTX、FC＝Betaflight、
リンク＝ExpressLRS、ESC、VTX/OSD、メディア類）を 1 つの Web ツールでセットアップできる
統合ツールへ拡張した（仮称: FPV Setup Studio）。モジュールごとの計画は ROADMAP 参照。

## ドキュメント

- [調査報告書（RESEARCH）](docs/RESEARCH.md) — 公式リポジトリ・ファームウェアソースに基づく実仕様の調査結果（2026-11-10）
- [実装計画（ROADMAP）](docs/ROADMAP.md) — 調査結果を反映したフェーズ計画と仕様訂正点 C1〜C10
- [Phase 7 スプラッシュ調査（PHASE7_SPLASH）](docs/PHASE7_SPLASH.md) — モノクロ機ファームウェア内蔵スプラッシュの格納形式と実物 .bin での特定検証（2026-11-11）
- [Phase 10 ExpressLRS 調査（PHASE10_ELRS）](docs/PHASE10_ELRS.md) — ESP 系 Unified ファームウェアの設定ブロック（options JSON）の格納形式・UID 導出・実物 36 バイナリでの検証（2026-11-11）

## 状態

- 方向（2026-11-11 決定）: Web ブラウザで動く **EdgeTX Companion 代替**を目指す
- 現在: **Phase 1（基礎部分）＋ Phase 2（メディア編集: Sound Studio / Logo Studio）＋ Phase 3（Lua Library / Package Manager の基礎）＋ Phase 4（Theme Studio）＋ 本体設定（Radio Config、ROADMAP Phase 6）＋ モデル編集（Model Editor、ROADMAP Phase 5）＋ ファームウェアのスプラッシュ書き換え（Firmware、Phase 7 のファームウェア部分）＋ SD 直接アクセス・バックアップ・変更管理（Phase 8）＋ FPV 拡張 Phase 9 第一弾・第二弾（FC (Betaflight) モジュールの読み取り専用スライス: 識別情報・バックアップ・PID / Rates / OSD / VTX 表示）＋ FPV 拡張 Phase 10 第一弾（Link (ExpressLRS): ESP 系 Unified ファームウェアへの設定埋め込み .bin 生成）＋ FPV 拡張 Phase 11 第一弾（ESC: 4way パススルーでの識別＋設定読み取り・バックアップ、読み取り専用）を実装済み**（2026-11-11）。`npm run build` 成功・Vitest 270 件全通過（Phase 1 時点の 20 件・Phase 2 時点の 47 件・Phase 3 時点の 61 件・Phase 4 時点の 84 件・Phase 5/6 時点の 98 件・Phase 6 時点の 123 件・Phase 7 時点の 151 件・Phase 9 第一弾時点の 167 件・Phase 9 第二弾時点の 205 件・Phase 10 時点の 243 件を含む）。Phase 0 の残り（実物 radio.yml での確認）は未実施
- 開発: `npm install` → `npm run dev`（開発サーバー）/ `npm run build`（型チェック＋ビルド）/ `npm test`（Vitest）
- 調査用一次資料: `~/workspace/edgetx-research/`（EdgeTX 公式リポジトリ群のクローン）

## 実装済み機能

- アプリ雛形（Phase 1）: ダークテーマ UI、左ナビゲーション（Radio 側 8 セクション＋Firmware、FPV 拡張の FC / Link を追加済み）、ヘッダー（検出機種・SD バージョン・変更ファイル数・警告表示）
- SD Manager:
  - ZIP ファイル / フォルダ（webkitdirectory）/ SD カード直接アクセス（File System Access API、Chromium 系ブラウザ専用）の 3 方式で SD 内容物を取り込み
  - ファイルインベントリ（パス・サイズ・SHA-256）。未知ファイルを含む全ファイルを元のバイト列のまま保持
  - 機種判定: 公式ターゲット表（47 機種、`src/data/device-profiles/`）を使い、ファームウェアファイル名の接頭辞一致で機種を特定、なければフォルダ構成からディスプレイクラスを推定。判定には必ず確度（確認済み/推定/不明）を付与。`edgetx.sdcard.version` の読み取り
  - ZIP 出力: 元の階層のまま（余分な親フォルダなし）、未変更ファイルはバイト同一で出力
  - 直接アクセス時の書き戻し: カードとの差分（新規・変更ファイル）だけを、対象一覧の確認を経て書き込み、書き込み後は読み戻して SHA-256 を照合しファイル単位で結果を表示する。カード上のファイルは削除しない（追加・上書きのみ）。書き戻しの差分判定はコア（`src/core/file-system/directAccess.ts`）にあり、インメモリのフェイクハンドルでオフライン検証済み
  - バックアップ / 復元: 取り込み直後の状態（スナップショット）をメモリに保持し、タイムスタンプ付き ZIP でダウンロード可能。インベントリ全体を「取り込み直後」に戻す操作と、変更一覧（新規/変更/削除、変更前後のサイズ・ハッシュ）からのファイル単位の復元に対応（差分導出は `src/core/file-system/changes.ts`）
- YAML コア（`src/core/yaml/`）: radio.yml の CRC-16/CCITT-FALSE 再計算とファームウェア読み込み規則の検証器（Phase 0 スパイクから TypeScript 移植、テスト継続通過）
- Sound Studio（Phase 2、`src/core/audio/` + `src/modules/sound-studio/`）:
  - 純粋 TS コア: WAV デコード（PCM 8/16/24/32-bit・float 32）、WAV 16-bit エンコード、モノラルミックスダウン、リサンプル（線形補間）、ピークノーマライズ、無音トリミング、フェード
  - ブラウザでは WAV/MP3/OGG/FLAC を取り込み（WAV は自前デコーダ、その他は decodeAudioData）、EdgeTX プリセット（32000/16000/8000 Hz・モノラル・16-bit WAV）へ一括変換
  - 変換結果は `/SOUNDS/<言語>/` へインベントリに書き込み（変更ファイルとして ZIP 出力に反映）。SD 未読み込み時は個別ダウンロードのみ。元ファイルのプレビュー再生対応
- Logo Studio（Phase 2、`src/core/image/` + `src/modules/logo-studio/`）:
  - 純粋 TS コア: しきい値 2 値化、Floyd–Steinberg ディザリング、4bit 量子化、BMP エンコーダ（1bit / 4bit グレースケール、ヘッダ・パレット・行パディング検証テスト付き）
  - プロファイルは検出ディスプレイクラスに追従: カラー機 = 起動ロゴ/終了画像（画面解像度 PNG、`/IMAGES/splash.png`・`shutdown.png`）＋モデル画像 192×114 PNG、bw212x64 = モデル画像 64×32 BMP 4bit
  - **bw128x64 は SD に保存先が存在しないため、ファームウェアパッチ用 128×64 1bit BMP のダウンロードのみ**（架空の SD パスは作らない）
  - cover/contain リサイズ＋位置オフセット、実解像度プレビュー、インベントリ書き込み／ダウンロード
- 編集モジュールの成果物は `upsertFile`（`src/core/file-system/inventory.ts`）経由でインベントリに取り込まれ、変更ファイル数と ZIP 出力に反映される
- Lua Library（Phase 3、`src/modules/lua-library/`）:
  - 公式 Gallery の `scripts.json`（73 件）を実行時に取得し、localStorage にキャッシュ。取得失敗時はキャッシュで代替し、キャッシュも無ければ正直にエラー表示する（同梱の捏造データはなし）
  - 名前・説明の検索、実カテゴリ（Telemetry & Widgets 等 7 分類）と画面クラス tag（color / black-and-white）での絞り込み、スクリーンショット・詳細表示（配布元リンク、タグ、安全注意）
  - Gallery データにはダウンロード URL・版数・作者・ライセンスが無いため、インストールは Customizer マニフェスト登録済みのものだけ可能。それ以外は「マニフェスト未登録」と明示する
  - 取得した Lua は自動実行しない（ファイルとして保存するだけ）
- Package Manager / マニフェスト基盤（Phase 3、`src/core/packages/` + `src/data/lua-manifests/`）:
  - 仕様 §11 の独自マニフェスト形式を Zod で検証（name / version / author / license / type / source / files[{url, dest, sha256?}] / dependencies / supportedTargets / supportedVersions）。dest のパストラバーサルは検証で拒否
  - インストーラ: 全ファイル取得 → sha256 検証（不一致なら何も書かずに中断）→ 既存ファイルとの衝突検出（未承認なら中断、UI で上書き確認）→ 上書き前のバイト列をバックアップして `upsertFile` で書き込み → インストール記録（マニフェスト情報・ファイルハッシュ・日時）を localStorage に保存
  - アンインストール: 追加ファイルの撤去（インベントリに `removeFile` を追加）と、上書きファイルのバックアップからの復元（復元後は未変更扱いに戻す）
  - 同梱マニフェストは検証済み 1 件のみ: **GPS Logger (BW only)**（poweredjj/gpslog、実ファイル URL の HTTP 200・内容・sha256 を 2026-11-11 に確認、保存先 `SCRIPTS/TELEMETRY/gpslog.lua`）
  - Package Manager 画面: インストール済みパッケージの版数・ファイル数・インストール日時の一覧とアンインストール
- Theme Studio（Phase 4、`src/core/themes/` + `src/modules/theme-studio/`）:
  - theme.yml コア: eemeli `yaml` の Document API で読み書きし、コメント・未知キー・キー順序を保持。色値は `0xRRGGBB` / `0XRRGGBB`（大文字表記は YAML 上文字列として読まれる）の両形式に対応し、書き出しは HEX スカラーに正規化
  - 色変数 13 個（PRIMARY1〜3 / SECONDARY1〜3 / FOCUS / EDIT / ACTIVE / WARNING / DISABLED / QM_BG / QM_FG）。QM_BG / QM_FG は EdgeTX 2.12 で追加された変数のため、ファイルに無い場合は編集モデル上だけ既定値で補い、ユーザーが編集しない限りファイルへ追加しない
  - エディタ: SD 内テーマの一覧・選択読み込み、色ピッカー＋16進入力、summary（名前/作者/説明）編集、既定値リセット、保存（`upsertFile`）と theme.yml 単体ダウンロード、新規作成（既定色または既存テーマのコピー）
  - ライブプレビュー: テーマ色だけで描くモック画面（タイトルバー/選択行/編集中の値/警告/グラフ/ボタン/QM スウォッチ）で配色を確認。実機レイアウトの再現ではない
  - 画像からのパレット生成: メディアンカット量子化（純粋 TS・決定的）で抽出したパレットをヒューリスティクスで 13 色へ割り当てる（編集の出発点としての目安）
  - logo.png / background_&lt;解像度&gt;.png の差し替え: 画像を cover で切り抜いて PNG 化（logo は実テーマの主な実績サイズ 480×272 / 225×128、背景は公式の 5 解像度から選択）
  - 公式テーマ Gallery: GitHub Contents API で EdgeTX/themes の THEMES/ 一覧（66 テーマ）を取得し localStorage にキャッシュ（失敗時はキャッシュ表示、無ければ正直にエラー）。テーマ詳細（ファイル一覧・スクリーンショット）から、実在ファイルで type=theme のマニフェストを動的構築し、既存インストーラ経由でインストール（Package Manager に表示・アンインストール可能）
  - モノクロ判定（bw128x64 / bw212x64）の SD では「カラー機専用」の表示のみ。画面種別が不明な場合は警告の上で利用可能
- Radio Config（本体設定、`src/core/radio/` + `src/modules/radio-config/`）:
  - `RADIO/radio.yml` を読み込み、チェックサム状態（正当 / 不一致 / レガシー受理 / ヘッダ異常）を診断表示。全キーを読み取り専用ツリーで表示（スキーマは機種ごとに異なるため内容をそのまま提示）
  - 編集はファームウェアソースで名前・型・範囲を実確認した項目のみ、かつ**ファイル内に実在するキーだけ**（存在しないキーは作らない）: スピーカー音量（ファイル値 0〜23）、ビープ/WAV/バリオ/BGM 音量（5 段階 0〜4）、ビープモード（文字列 enum）、バックライト輝度 点灯時/消灯時（0〜100）、バックライト自動オフ（値×5 秒）、バックライト制御（文字列 enum）、LCD コントラスト（モノクロ機、0〜45）、スティックモード（0〜3 = Mode 1〜4、レイアウト図つき）、単位系（メートル法/ヤード・ポンド法）、無操作アラーム（分）
  - 保存フロー: Document API で編集（コメント・未知キー・順序を保持）→ CRC-16/CCITT-FALSE 再計算 → 生成バイト列をファームウェア読み込み規則で再検証 → 差分一覧（変更キーと旧値→新値）を確認してから `upsertFile` で書き込み。チェックサム不一致のファイルは保存で修復される旨を保存前に明示
  - 読み込み時点のバイト列を保持し、ワンクリックで復元可能
  - キャリブレーション（calib）とハードウェア定義（potsConfig / slidersConfig / sticksConfig / switchConfig / flexSwitches / serialPort 等）は常に読み取り専用（理由を UI に明記）
- Model Editor（モデル編集、`src/core/models/` + `src/modules/model-editor/`）:
  - /MODELS 直下のモデルファイル（*.yml、索引ファイルは除く）をスロット順に一覧表示し、header の名前・ラベルを提示。`model<数字>.yml` でないファイルは「実機の走査対象外」と明示。RADIO/radio.yml の currModelFilename / currModel から「現在のモデル」を表示
  - モデル YAML にチェックサムは無い（ファームウェア確認済み）。保存は Document API 編集 → 再パースして意味内容（深さ比較）が一致することを検証 → 差分一覧を確認してから `upsertFile`。読み込み時点のバイト列への復元も可能
  - 編集できるのはファームウェアソースで実確認した基本項目、かつ**ファイル内に実在するキーだけ**（存在しないキーは作らない）:
    - モデル名（header.name）: 最大バイト数は機種クラスで異なる（カラー 15 / 212x64 12 / 128x64 10。yaml_datastructs の YAML_STRING 長で確認）
    - タイマー（timers.<番号>）: モード mode（文字列 enum: OFF / ON / START / THR / THR_REL / THR_START、enum_TimerModes で確認）、開始値 start（秒、0〜99:59:59）、永続化 persistent（0/1/2、2 = 手動リセットのみ）。swtch・現在値・タイマー名は読み取り専用。timers 自体が無いモデル（全て既定値）には編集項目を出さない
    - モデル画像（header.bitmap）: カラー機（最大 14 バイト）と 212x64 機（最大 10 バイト）のみ。/IMAGES 内のファイルから選択。128x64 機にはモデル画像自体が無いため項目を出さない
    - ラベル（header.labels）: カラー機のみ。カンマ区切り CSV（合計 100 バイトまで）、ファームウェアの除外文字（\ " : ' -）を含むラベルは拒否
  - それ以外（ミキサー、インプット、アウトプット/リミット、カーブ、ロジカルスイッチ、特殊機能、RF モジュール moduleData、テレメトリ等）は全て読み取り専用ツリー。moduleData はバインドを壊し得るため特に編集しない
  - 索引ファイル: 現行ファームウェアの索引は **/MODELS/labels.yml**（旧来想定されていた models.yml ではない。ファームウェアソース storage/modelslist.cpp の ModelsList::save() / yaml_labelslist.cpp で形式を実確認）。Labels 一覧・Models エントリ数と、実ファイルとの不整合（未登録 / 孤児エントリ / 名前・ラベル・画像キャッシュの相違）を警告表示する。hash は実ファイルのメタデータ由来で外部では再現できないため比較対象外で、どの不整合も実機が次回起動・保存時に再スキャンして直す（自己修復）
  - モデルの保存・作成・複製・復元の際、labels.yml が既に存在し解釈できる場合のみ該当エントリ（name / labels / bitmap）を同期する（新規エントリの hash は空にし、実機の再スキャンに委ねる）。labels.yml が無い場合は作成しない（実機が自動生成）。旧 models.yml がある場合は「現行ファームウェアでは参照されない旧索引」と警告するだけで、編集も削除もしない
  - 新規作成: 公式 SD テンプレート（c480x272/TEMPLATES/1.Wizard/1.Plane.yml、Phase 0 の実フィクスチャを単一の情報源として同梱）から名前を差し替えて作成。ファイル名の番号付けはファームウェアの挙動に合わせ、カラー機（STORAGE_MODELSLIST）は findNextFileIndex と同じ「1 から最初の空き番号（隙間埋め）」、モノクロ機はスロット方式で「0 から最初の空き（model%02d.yml）」。複製は既存モデルの内容を保ったまま新スロットへコピー（名前は "元名 copy"、上限超過時は元名のまま）
- Firmware（スプラッシュ書き換え、Phase 7 のファームウェア部分、`src/core/firmware/` + `src/modules/firmware/`）:
  - 128×64 モノクロ機（17 機種）の内蔵スプラッシュを書き換えた .bin を生成する。スプラッシュはファームウェアソース `radio/src/gui/128x64/splash.cpp` のとおり `SPS\0` / `SPE\0` マーカーで挟まれた 1026 バイト（幅 1 + 高さ 1 + ページ配置 1bit データ 1024、`radio/util/encode-bitmap.py --format 1bit` と同一形式）
  - 特定は 2 段構え（公式パターン全体の完全一致 → マーカー＋長さ・ヘッダの形式検証）で、一意に決まらなければパッチを拒否する。公式リリース v2.11.8 の pocket / zorro / t14 の実 .bin で導出パターンがちょうど 1 回だけ完全一致することを実測し、出荷コードでの特定→パッチ→再特定も確認済み（詳細は `docs/PHASE7_SPLASH.md`）
  - パッチはペイロード 1026 バイトだけを差し替え、適用後にサイズ不変・領域外無変更などを全て検証してからダウンロード可能にする。カスタム画像の変換は Logo Studio と同じ既存コア（fit・2 値化）を利用。書き込みはブートローダ方式（SD の /FIRMWARE へ配置）の手順案内までで、WebUSB / DFU の直接書き込みは行わない
  - 公式ファームウェアの入手: 配布は GitHub Releases の `edgetx-firmware-v<版>.zip`（全機種一括）。release-assets に CORS ヘッダが無いためブラウザ fetch では取得できず、本線は「ダウンロードリンクで保存 → ファイル選択で .bin / ZIP を取り込み（ZIP は対象機種の .bin を抽出）」。自動取得は試行扱いで、失敗時は理由を表示する

- FC (Betaflight)（FPV 拡張 Phase 9 第一弾＋第二弾、`src/core/msp/` + `src/modules/fc/`）:
  - MSP v1 クライアントをプロトコル仕様から独立実装（公式コンフィギュレータは GPLv3 のためコード流用なし）。フレームコーデックはストリーミングパーサで、分割到着・ゴミバイトからの再同期・チェックサム不一致フレームの破棄・`$M!` エラー応答に対応
  - トランスポートは WebSerial（115200 baud、Chromium 系ブラウザ必須）。非対応ブラウザでは正直に未対応表示。トランスポートは抽象化してあり、テストはスクリプト化した疑似 FC（インメモリ）でオフライン検証
  - **読み取り専用**: 接続すると MSP_API_VERSION / FC_VARIANT / FC_VERSION / BOARD_INFO / NAME / STATUS_EX（エラー時は STATUS へフォールバック）で、FC バージョン・ボード情報・ターゲット機能・機体名・ステータス（サイクルタイム、CPU 負荷・温度等）を表示。コマンド ID はファームウェア `msp_protocol.h`、ペイロードレイアウトはファームウェア `msp.c` の書き出し順でも照合済み
  - 完全バックアップ: CLI モード（`#`）に入り `diff all` の出力を取得して `betaflight-backup-<機体名>-<日時>.txt` としてダウンロード（エコー・プロンプトを除去し改行を正規化）。取得後は `exit` で MSP モードへ復帰
  - SET 系・EEPROM_WRITE・モーター系コマンドはコマンド定義自体に含めていない（書き込み経路が存在しない）
  - **第二弾（PID / Rates / OSD / VTX の読み取り表示）**: 接続後にタブ（概要 / PID / Rates / OSD / VTX）で表示し、各パネルに「読み取り専用」ラベル。レイアウトはファームウェア `msp.c` をタグ 4.1.1 / 4.5.1 で照合し、パースは API バージョンでゲート
    - PID（MSP_PID 112）: 項目数 × {P,I,D}。項目名は MSP_PIDNAMES（117）が返す名前表を正とする（取れない場合は先頭 3 軸のみ ROLL / PITCH / YAW）
    - Rates（MSP_RC_TUNING 111）: 検証済みは **API 1.41 / 1.42 / 1.43–1.46**。スロットル制限（1.41+）、rate_limit（1.42+）、rates_type（1.43+）。dynThrPID / TPA ブレークポイントは API < 1.45 では実値、>= 1.45 では 0 プレースホルダのため採用しない。API < 1.41 は未検証のため未対応（生ペイロードのまま）。throttle_hover（1.47）は Configurator の読み取り実装でのみ確認。deg/s 換算表示は未実装
    - OSD（MSP_OSD_CONFIG 84）: 項目数等がペイロード内蔵の自己記述形式。位置デコードと要素名テーブルはファームウェア `osd/osd.h`（4.5.1、要素 80 項目・統計 31 項目・警告 19 項目）が出典で、範囲外は #n 表示。警告・統計・タイマ・アラーム・プロファイルを表示し、ビデオ方式別グリッド（PAL 30×16 / NTSC 30×13 / HD 53×20）に選択中プロファイルで表示される要素を配置するプレビュー付き（設定値の可視化であり描画の再現ではない）
    - VTX（MSP_VTX_CONFIG 88）: デバイスタイプ・バンド・チャンネル・出力・周波数・ピットモードを表示。VTX テーブルがある場合（API 1.42+）は MSP_VTXTABLE_BAND（137）/ MSP_VTXTABLE_POWERLEVEL（138）でバンド名・文字・チャンネル周波数とパワーレベルのラベル/mW を読み取り、現在値の解決に使う

- Link (ExpressLRS)（FPV 拡張 Phase 10 第一弾、`src/core/elrs/` + `src/modules/elrs/`）:
  - ESP 系 Unified ファームウェア（ESP32 / ESP32-C3 / ESP32-S3 / ESP8285）の .bin に設定を埋め込み、書き込み用 .bin を生成する。設定の格納形式はファームウェア一次資料（`src/lib/OPTIONS/options.h` / `options.cpp`）で確認: アプリイメージ終端に product(128) + device(16) + **options JSON(512)** + hardware(2048) の設定ブロックが付く。イメージ終端の算出は公式 Web Flasher の手順（セグメント走査＋16 整列、ESP32 系は付加 SHA-256 の +32）と同一で、ターゲット名マジック（`\xBE\xEF\xCA\xFE` + TARGET_NAME）・プラットフォーム整合・ブロック構造の検証を全て通過した場合だけ特定し、決まらなければ理由つきで拒否する
  - バインドフレーズ → UID は公式式 `MD5('-DMY_BINDING_PHRASE="<フレーズ>"')` の先頭 6 バイト（本体 `binary_configurator.py` / Web Flasher `phrase.js` で照合。MD5 は WebCrypto に無いため TS 実装し RFC 1321 ベクタ＋公式既知答で検証）。編集できるのは uid / wifi-on-interval / wifi-ssid / wifi-password /（TX: tlm-interval / fan-runtime / unlock-higher-power、RX: rcvr-uart-baud / lock-on-first-connection）で、生成ごとに flash-discriminator を新規乱数へ更新する。**domain は保持専用で決して書き換えない**（ドメインはファイル選択で決まる。§PHASE10_ELRS 参照）
  - 実物検証（2026-11-11）: 公式 v4.1.0 の配布 ZIP の全 36 バイナリで「ファイルサイズ − イメージ終端 = 2704」が一致し、ターゲット名マジックは各 1 回だけ出現。出荷コードでも実物 4 件（ESP32 FCC / LBT、ESP8285、ESP32-S3 RX）で特定・パッチ・再検証が通ることを確認済み（詳細は `docs/PHASE10_ELRS.md`）
  - 入手経路: 配布は GitHub Releases ではなく公式 artifactory（タグ → ハッシュ対応の index.json + firmware.zip）で、CORS が無いため本線は「リンクでダウンロード → .bin / ZIP をファイル選択」。ZIP の場合は地域（FCC / LBT）× ターゲットの一覧からユーザーが 1 件を選ぶ（推測で決めない）。書き込みはデバイス WebUI へのアップロードや公式 Configurator を案内するのみで、このツールからは行わない

- ESC（FPV 拡張 Phase 11 第一弾、`src/core/esc/` + `src/modules/esc/`）:
  - FC 経由の BLHeli 4way パススルーで ESC を識別し、設定を読み取ってバックアップする**読み取り専用**モジュール。esc-configurator は AGPL-3.0 のためコードは流用せず、プロトコル事実のみを一次資料（Betaflight ファームウェア `src/main/io/serial_4way.c` / `src/main/msp/msp.c`、公開レイアウト・署名の対応表、Bluejay 本体の `src/Modules/Eeprom.asm`）で確認して独立実装した
  - 経路: MSP_SET_PASSTHROUGH（245、空ペイロード = legacy 形式。応答 1 バイトが ESC 数）で 4way へ移行し、4way フレーム（`0x2F`/`0x2E`、CRC-16/XMODEM、長さ 0 = 256 バイト）で通信する。終了は InterfaceExit → MSP_API_VERSION の応答で復帰を確認する
  - 識別: インターフェース名（Betaflight では "m4wFCIntf"）・プロトコルバージョンを取得し、ESC ごとに DeviceInitFlash の DeviceInfo（署名 LE / input / インターフェースモード）を表示。署名表で確認済みの SiLabs MCU は 3 件（0xE8B1 = EFM8BB10x / 0xE8B2 = EFM8BB21x は設定アドレス 0x1A00、0xE8B5 = EFM8BB51x は 0x3000）。表に無い署名は「未確認」と表示し、設定アドレスが確定できないため読み取らない
  - 設定読み取り: SiLabs 系はまず BLHeli_S の範囲（0x70 バイト）を読み、NAME フィールドで Bluejay を判定する。**Bluejay** はレイアウト全体（0xFF バイト）を読み直して主要項目（モーター方向、PWM 周波数、モータータイミング、温度保護、減磁補償、ビーコン、起動メロディ等）をパース表示し、raw .bin とパース結果 .json をダウンロードできる。**BLHeli_S** はバージョンと文字列フィールド（NAME / MCU / レイアウト名）のみ表示し、詳細項目は未対応（全値は raw バックアップに含まれる）
  - Atmel 系・ARM 系は識別のみ（ARM 系は AM32 と BLHeli_32 の誤認を避けるため設定を読み取らない）。書き込み系の 4way コマンド（DeviceWrite / Erase / PageErase / Verify 等）と状態変更系（DeviceReset 等）はクライアントのコマンド定義自体に含めておらず、テストでも送信コマンドのホワイトリストを検証している
  - UI には安全注意（プロペラ取り外し、バッテリー接続時の注意、読み取り専用であること、パススルー中は FC の通常機能が止まること）を明示。FC セクションとは別に専用の接続を開く

## 未対応事項

- Model Editor の未対応範囲: 編集できるのは上記の基本項目のみ（タイマーは start / mode / persistent のみで、countdownBeep / minuteBeep / countdownStart / showElapsed / extraHaptic / swtch は読み取り専用）。フライトモード、ミキサー等の本格編集は未実装。labels.yml の Labels セクションへの新規ラベル追加と Sort の変更は行わない（同期は Models エントリのキャッシュ値のみ）。新規作成テンプレートはカラー機用 1 種のみで、モノクロ機では画面設定等の余分なセクションが含まれる（実機パーサは未知セクションを読み飛ばす）。モデルの削除・ファイル名変更は未実装（実機の安全機構に委ねる）。実物モデルファイルでの往復確認は未実施（実テンプレート＋合成フィクスチャでのテストのみ）
- Radio Config の未対応範囲: 編集できるのは上記の実確認済み項目のみで、それ以外の全キーは読み取り専用（値の意味・範囲をファームウェアソースで確認できていない項目は安全のため編集対象にしていない）。実物 radio.yml での往復確認は未実施（合成フィクスチャでのテストのみ）
- Lua Library / Package Manager の未対応範囲: 同梱マニフェストは 1 件（GPS Logger）のみで、大半の Gallery エントリは「マニフェスト未登録」のためインストール不可。依存関係の自動解決、配布元との版数比較による更新通知・ロールバック（§10.7）、インストール履歴のエクスポートは未実装。音声パック用マニフェストは未登録（テーマは Theme Studio の Gallery から動的マニフェストでインストール可能。Package Manager には実インストール分のみ表示）
- Theme Studio の未対応範囲: プレビューは配色確認用のモックで実機レイアウト再現ではない。パレット生成の色割り当てはヒューリスティクス（目安）。logo / 背景の差し替えは cover 切り抜きのみで位置調整なし。公式 Gallery は GitHub 未認証 API のレート制限（60 回/時/IP）を受けるためキャッシュ前提。テーマの版数管理はリポジトリに版概念が無いため未対応（マニフェスト版数は取得元ブランチ名 'main' を記録）
- SD カードへの直接書き込み（File System Access API）の制約: Chromium 系ブラウザ専用（非対応ブラウザでは正直に未対応表示し、ZIP / フォルダ経由を使う）。書き戻しは直接開いた SD に対してのみ可能で、対象は新規・変更ファイルのみ（カード上のファイルは削除しない）。ページを再読み込みするとフォルダハンドルは失われるため、再度開き直す必要がある。実カードでの書き戻し確認は未実施（フェイクハンドルでのオフライン検証まで）
- Firmware の未対応範囲: 212×64 機のスプラッシュ（4bit + RLE、固定長 3072 バイト配列）は方式が異なるため未対応。パッチ済み .bin の実機への書き込み・起動確認は未実施（実物 .bin でのバイトレベル検証まで）。実測した版数は v2.11.8 のみで、旧版で公式スプラッシュ画像が異なる場合は完全一致でなくマーカー＋形式検証による特定を試み、それも失敗すればパッチを拒否する
- バックアップ / 変更管理の制約: 取り込み直後のスナップショットはメモリ保持のみ（ページ再読み込みで消えるため、残したい場合はバックアップ ZIP をダウンロードすること。自動でのダウンロードは行わない）。変更管理は「取り込み直後との差分」の表示と復元までで、時系列の変更履歴ログは未実装
- Sound Studio の未対応範囲: 再生速度・ピッチ変更、ファイル名一括変更・重複検出、テキスト音声生成（TTS、§9.5）は未実装。変換は WAV 出力のみ
- Logo Studio の未対応範囲: 回転・反転・明るさ/コントラスト等の色調補正、テキスト追加、ロゴ合成は未実装（リサイズ・位置調整・2値化のみ）。テーマ連携もなし
- Phase 7 の SD 直接書き込みは Phase 8 で実装済み（ファームウェア・スプラッシュパッチも実装済み）。Phase 8 の残り（複数機種の実 SD 構成での結合テスト、オフライン動作・パフォーマンス確認）は未実施
- FC (Betaflight) の未対応範囲: FC への書き込みは一切未実装（PID / Rates / OSD / VTX の編集・保存、CLI リストア、MSP_EEPROM_WRITE、OSD フォント書き込み（MSP_OSD_CHAR_WRITE）は今後のスライス。調査メモ `docs/RESEARCH_FPV_MODULES.md` のとおり、書き込みは API バージョンでゲートし読み戻し検証とセットで解放する方針）。Rates の最大レート (deg/s) 換算表示は未実装。MSP v2 フレームには未対応。実機 FC での接続確認は未実施（疑似 FC でのオフライン検証のみ）。MCU タイプ ID → チップ名の対応表は一次資料で確認できなかったため数値表示のみ
- Link (ExpressLRS) の未対応範囲: 対象は ESP 系 Unified ファームウェアのみ（公式 v4.1.0 の配布物で検証）。**書き込み（esptool-js による WebSerial フラッシュ）は未実装**で、生成した .bin の書き込みはデバイス WebUI / 公式 Configurator への案内のみ。STM32 機は設定形式が異なる（マジック付き packed 構造体）ため未対応で、読み込み時点で拒否される。規制ドメインは変更手段を提供しない（ファイル選択でのみ決まる）。AirPort 設定・ブザーメロディは未対応。デバイス別（非 Unified）ビルドは実物未確認。実機への書き込み・リンク確認は未実施（実物 .bin でのバイトレベル検証まで）。また ExpressLRS 機器の多くは技適未取得であり、日本国内での使用可否はユーザーの確認に委ねる（UI にも警告を表示）
- ESC の未対応範囲: **書き込みは一切未実装**（設定変更、ファームウェア書き込み、起動メロディ書き込みは今後のスライスで、実機検証とセットで扱う）。設定パースは Bluejay の主要項目のみで、BLHeli_S の詳細項目・AM32 / BLHeli_32 / Atmel 系 BLHeli の設定読み取りは未対応（識別のみ）。署名表に無い SiLabs MCU は設定アドレス未確認のため読み取らない。実機 FC + 実 ESC での接続確認は未実施（バイトレベルの疑似 FC + ESC でのオフライン検証のみ）。VTX 専用モジュールは未着手（VTX 設定の読み取り表示は FC モジュール側で実装済み）
- 実機検証は全項目未実施（RESEARCH.md §8 参照）。Phase 0 の残り＝実物 radio.yml での往復確認も未実施
