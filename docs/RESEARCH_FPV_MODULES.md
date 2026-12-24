# FPV Setup Studio 拡張モジュール調査（RESEARCH_FPV_MODULES）

- 調査日: 2026-11-11
- 目的: EdgeTX Customizer を「FPV でカスタムできるものを全てセットアップできるツール（FPV Setup Studio）」へ拡張する際の、FC / ExpressLRS / ESC 各モジュールの実現可能性調査
- 方法: 公式リポジトリを `/tmp/fpv-res/` にクローンし、ソースと公式ページで確認した。確度表記は **公式確認**（一次資料で直接確認）/ **二次情報** / **未確認**
- クローン・参照した一次資料:
  - `betaflight/betaflight-configurator`（現行の公式コンフィギュレータ、TypeScript 化済み）
  - `betaflight/betaflight` の `src/main/msp/msp_protocol.h`（raw 取得）
  - `ExpressLRS/ExpressLRS-Configurator`（README / LICENSE を raw 取得）、`ExpressLRS/web-flasher`（package.json / 公開サイト）、`ExpressLRS/ExpressLRS`（LICENSE）
  - `stylesuxx/esc-configurator`（ESC-Configurator 本体）、`mathiasvr/bluejay-configurator`

---

## A. Betaflight FC 設定モジュール（MSP）

### A-1. プロトコルとトランスポート **公式確認**

- **MSP（MultiWii Serial Protocol）**。FC の USB VCP / UART 上のシリアル通信（通常 115200 baud）
- フレーム形式は 2 世代:
  - MSP v1: `$M<` / `$M>`、ペイロード長 1 バイト、コマンド 1 バイト、XOR チェックサム
  - MSP v2: `$X<` 系、コマンド 16 ビット、CRC8（DVB-S2）。`msp_protocol.h` に `MSP_V2_FRAME 255` の定義あり
- コンフィギュレータの `src/js/msp/MSPCodes.ts` で確認した主要コマンド（抜粋）:
  - 識別・状態: `MSP_API_VERSION`(1)、`MSP_FC_VARIANT`(2)、`MSP_BOARD_INFO`(4)、`MSP_STATUS`(101)、`MSP_STATUS_EX`(150)
  - 設定読み書き: `MSP_FEATURE_CONFIG`(36)、`MSP_RX_CONFIG`(44)、`MSP_PID`(112) / `MSP_SET_PID`(202)、
    `MSP_RC_TUNING`(111) / `MSP_SET_RC_TUNING`(204)、`MSP_PID_ADVANCED`(94/95)、`MSP_MOTOR_CONFIG`(131)
  - OSD: `MSP_OSD_CONFIG`(84) / `MSP_SET_OSD_CONFIG`(85)、`MSP_OSD_CHAR_READ`(86) / **`MSP_OSD_CHAR_WRITE`(87)**
  - VTX: `MSP_VTX_CONFIG`(88) / `MSP_SET_VTX_CONFIG`(89)
  - 永続化: `MSP_EEPROM_WRITE`(250)。MSP2 系（0x1000 番台、例: OSD 警告取得 0x3005）も併用される
  - ESC パススルー: `MSP_SET_PASSTHROUGH`(245)（モジュール C の入口。Betaflight Configurator 自身は未使用と明記）
- VTX テーブル（バンド定義・パワーレベル表）自体は CLI の `vtxtable` コマンドで管理されるのが実務経路で、
  MSP 側は現在のバンド/チャンネル/パワーの選択が中心（テーブルの MSP 詳細は実装時に `msp.c` で要確認 = **未確認**）

### A-2. CLI とバックアップ/リストア **公式確認**

- 同じシリアル接続で `#` を送ると CLI モードに入り、テキストコマンドが使える
- **完全バックアップの正規形式は CLI の `diff all`（または `dump`）テキスト**。
  コンフィギュレータの `src/js/utils/AutoBackup.ts` は `diff all` 出力を捕捉して保存し、
  `AutoRestore.ts` はそれを行単位で CLI に再送して復元する実装になっている（実物確認）
- バイナリ MSP 構造体は Betaflight のバージョンごとにレイアウトが変わるため、構造体一式の保存は互換性が弱い。
  「MSP = 対話的編集、CLI テキスト = 完全バックアップ/移行」という役割分担が公式ツールの実態

### A-3. OSD フォントと起動ロゴ **公式確認（コード存在）/ 詳細は二次情報**

- OSD フォントは MAX7456 等の文字グリフ集合であり、1 文字ずつ `MSP_OSD_CHAR_WRITE` で書き込む
- Betaflight の起動ロゴも OSD フォント内のロゴ用グリフとして保持されるため、ロゴ差し替え = フォントアップロードの一部
  （EdgeTX 側の調査で確認した Betaflight Logo Exporter の仕組みと一致）。1 文字の転送バイト列など手順の細部は実装時に OSD タブ実装で確認する

### A-4. ブラウザ実装の現実性 — **可能（公式の実証あり）**

- **公式 Betaflight Configurator 自体が Web アプリ（PWA）になっている**（パッケージ名 `betaflight-app`）。
  ソース内に `src/js/protocols/WebSerial.ts` が第一級トランスポートとして存在し、デスクトップ版（Tauri）・
  Android 版（Capacitor）と輸送層だけ差し替える構成（実物確認）
- つまり「MSP over WebSerial」は本番規模で実証済み。当プロジェクトも同じ前提で設計できる。
  制約は EdgeTX 側と同じ: WebSerial は Chromium 系のみ、HTTPS/localhost 必須

### A-5. 既存実装とライセンス

- betaflight-configurator: **GPLv3** / betaflight ファームウェア: **GPLv3**
- 再利用方針: コンフィギュレータのコードをコピーすると派生物全体が GPLv3 になる。
  MSP のコマンド定義・フレーム形式はファームウェアのヘッダ（`msp_protocol.h` 等）という「プロトコル仕様」から
  独立実装するのが安全。プロジェクトのライセンス方針が GPLv3 で確定するなら話は変わるが、現時点では**独立実装を推奨**

### A-6. 現実的な最初のサブセット（読み取り＋バックアップ先行）

1. 接続〜識別: API バージョン、FC バリアント、ボード情報、ステータス表示（読み取りのみ）
2. PID / レート / OSD 設定 / VTX 設定の読み取りと画面表示（MSP、書き込みなし）
3. CLI `diff all` の取得 → 完全バックアップとしてファイル保存
4. その後: 単一設定の書き込み（必ず `MSP_EEPROM_WRITE` と読み戻し検証をセットにする）

### A-7. 書き込みリスク

- `MSP_EEPROM_WRITE` を伴わない変更は再起動で消え、逆に途中まで書いた変更の永続化は設定不整合の元になる
- MSP 構造体はバージョン依存。必ず `MSP_API_VERSION` と FC バリアントでゲートし、未知バージョンでは書き込み禁止に倒す
- CLI リストアは「別バージョンの dump を流す」「途中で切断」が事故率の高い経路。復元前のバージョン照合と、復元中の切断防止 UI が必須
- モーター駆動系コマンド（`MSP_SET_MOTOR` 等）は身体・機体リスクがあるため初期スコープから除外する
- ファームウェア書き換え（DFU）は本モジュールの範囲外として分離する（EdgeTX 側 Phase 7 と同じ扱い）

**判定 A: 実装可能（難易度：中）。公式 Web 版が同一輸送路を実証済み。読み取り＋CLI バックアップから安全に開始できる。**

---

## B. ExpressLRS モジュール

### B-1. 設定・書き込みの経路（全体像）

ExpressLRS には「ファームウェアのビルド/書き込み」と「ランタイム設定」の 2 層があり、経路が異なる。

1. **ExpressLRS Configurator（デスクトップ）** **公式確認**
   - Electron アプリ（ローカル API サーバ＋UI、本体は PlatformIO でファームウェアをビルド）。
     バインディングフレーズ・規制ドメイン・WiFi 情報などをビルド時定義として埋め込み、
     書き込みは UART / WiFi アップロード / Betaflight パススルー（FC 経由の RX）から選ぶ。ライセンス **GPLv3**
2. **公式 Web Flasher（ブラウザ）** **公式確認**
   - `https://expresslrs.github.io/web-flasher/`（v2.0.0）。実物の `package.json` が
     **`esptool-js` ^0.6.0 と W3C Web Serial 型定義に依存**していることを確認した
   - 動作: 公式リリースのビルド済みファームウェアを取得し、バインディングフレーズ等のユーザー設定を
     ブラウザ内でバイナリに埋め込んで（Configurator の binary 方式相当）、USB-UART 経由で ESP32/ESP8285 系ターゲットへ書き込む。
     WiFi 方式向けには「書き込み用 .bin の生成・ダウンロード」も行う
   - esptool-js 自体は Espressif 公式の JavaScript 版 esptool で **Apache-2.0**、WebSerial 前提（公式サイトで確認）
3. **デバイス自身の WiFi WebUI** **二次情報**（メーカー各社のマニュアルで一貫）
   - TX/RX が AP（SSID `ExpressLRS TX` / `ExpressLRS RX`、パスワード `expresslrs`）を立て、
     `http://10.0.0.1/` に設定ページとファームウェア更新アップロードを持つ
   - バインディングフレーズの設定・保存はこの WebUI が正規経路（TX/RX 両方に同じフレーズを入れる）
   - WebUI の内部エンドポイント仕様（JSON API 等）は今回 **未確認**（実装時に ExpressLRS 本体ソースで確認する）
4. **プロポ上の Lua スクリプト** **二次情報**
   - ランタイム RF 設定（パケットレート、テレメトリ比、スイッチモード、TX 出力、バインド実行、WiFi 有効化）を
     CRSF 経由で TX モジュールに対して変更する。当プロジェクトでは EdgeTX 側 Lua Library から配布できる位置づけ
5. **Betaflight パススルー** **二次情報**: FC に接続された RX は FC 経由で書き込み可能（Configurator が対応）

### B-2. 重要な設定項目

- **バインディングフレーズ**: TX/RX で一致必須。ファームウェア埋め込み or WebUI で後設定
- **規制ドメイン**（2.4GHz / 868 / 915 等）: 書き込み時に決まる。日本の電波法（技適）の観点でも勝手に変更させない設計が必要
- **パケットレート / テレメトリ比 / スイッチモード / TX 出力**: ランタイム設定（Lua / WebUI）
- **WiFi 有効化・自宅 WiFi 情報**: WebUI 接続や OTA の前提
- **RX の出力プロトコル等**（CRSF / PWM / SBUS 等）: WebUI のモデル設定側（**詳細は未確認**）

### B-3. ブラウザ実装の現実性 — **書き込みは可能、ランタイム設定は誘導が現実解**

- ファームウェア書き込み: 公式 Web Flasher が存在し、部品の esptool-js（Apache-2.0）は自由に使える。**実装可能**
- バイナリへの設定埋め込み（フレーズ等）: 公式 Configurator / Web Flasher が実証。ただし埋め込みフォーマットの
  実装詳細は GPLv3 の firmware 側コードにあり、フォーマット仕様として読み解いて独立実装する必要がある
- ランタイム設定の WebUI はデバイス側に既にある。当プロジェクトの Web ページ（HTTPS）からは
  mixed-content / Private Network Access 制限で `http://10.0.0.1` を直接 fetch できないため、
  **Studio 内から WebUI を操作するのではなく、手順誘導＋設定値の生成（フレーズ決め等）に留める**のが現実的

### B-4. 既存実装とライセンス

- ExpressLRS ファームウェア / Configurator: **GPLv3**
- web-flasher: リポジトリルートに LICENSE が無く package.json にも license 表記を確認できず **未確認** → コード再利用は保留扱い
- esptool-js: **Apache-2.0**（Espressif）→ そのままライブラリとして利用可能

### B-5. 現実的な最初のサブセット

1. **書き込みなし**: ターゲットとバージョンとバインディングフレーズを選ぶ → 設定埋め込み済み .bin を生成してダウンロード
   （ユーザーは公式 WebUI からアップロード）。デバイス接続ゼロで事故が起きない
2. esptool-js による読み取り専用接続: チップ識別・MAC・フラッシュ容量の表示
3. その後: UART 直結フラッシュ（ターゲット二重確認つき）

### B-6. 書き込みリスク

- ターゲット誤り（ESP32 / ESP8285、TX/RX、ドメイン違い）はブリックまたはリンク不能の原因
- バインディングフレーズの不一致は「飛ばせなくなる」事故に直結する（特に RX だけ書き換えた場合）
- 規制ドメインの変更は法令適合の問題を含む。デフォルトは現在のドメイン維持、変更は明示警告つきに限定すべき
- ESP8285（1MB フラッシュ）系はレイアウトが特殊で、汎用 esptool 手順の流用が危険

**判定 B: 書き込みは実装可能（難易度：中）。esptool-js の再利用で工数は小さい。ランタイム設定は WebUI/Lua への誘導＋.bin 生成が現実的な担当範囲。**

---

## C. ESC モジュール（BLHeli 4way パススルー）

### C-1. プロトコルとトランスポート **公式確認**

- 経路は FC 経由の二段構え:
  1. PC ツールが FC に MSP で接続し、`MSP_SET_PASSTHROUGH`(245) に ESC 番号等を指定してパススルーを開始
     （esc-configurator の `src/utils/Msp.js` に `MSP_SET_PASSTHROUGH: 245` を確認）
  2. 以後 FC が ESC の信号線を直接駆動し、**BLHeli 4way インターフェースプロトコル**で ESC と通信する
     （esc-configurator の `src/utils/FourWay.js` / `FourWayConstants.js` にコマンド体系の実装を確認）
- 対象ファームウェア系統:
  - **BLHeli_S / Bluejay**（SiLabs EFM8 系 BB1 / BB21 / BB51）: 4way の本命。Bluejay は BLHeli_S 後継のオープンソース
  - **AM32**（ARM 系）: esc-configurator が同一ツールで対応。プロトコル細部は **未確認**（実装時に AM32 側資料で確認）
  - **BLHeli_32**（ARM、クローズド）: 4way 系の読み書きは一部可能でもファームウェア自体はプロプライエタリで配布不可。
    誤認防止が重要（esc-configurator も「AM32 でない ARM ファームは BLHeli_32 の可能性が高い」と警告を出す）
- 設定は ESC の EEPROM レイアウト依存（ファームウェア名・バージョン・MCU 世代ごとにレイアウトが異なる）:
  モーター方向、始動パワー、PWM 周波数（Bluejay では書き込み時に選択する版とランタイム設定の版がある）、
  ブレーキ、ビーコン、温度保護、起動音（RTTTL。esc-configurator の依存に `bluejay-rtttl-parse` を確認）

### C-2. ブラウザ実装の現実性 — **可能（実証あり）。ただし3モジュール中最も慎重に**

- **ESC-Configurator（esc-configurator.com）が Web PWA として本番運用されている**（実物確認）:
  React 製で、輸送は WebSerial、`src/utils/Serial.js` が「MSP と FourWay のラッパ」と明記され、
  モジュール A の MSP 輸送をそのまま土台にできる
- つまり技術的な新規性は低く、難しさはプロトコルよりも「対象同定と書き込み安全」に寄る

### C-3. 既存実装とライセンス（重要）

- esc-configurator: **AGPL-3.0**（LICENSE 実物確認）。**ネットワーク越し提供にも及ぶ強いコピーレフトで、
  このコードを流用すると Studio 全体が AGPL の対象になり得る → 流用禁止、独立実装が必須**
- bluejay-configurator（旧デスクトップ版、現在は esc-configurator へ誘導され保守終了）: **GPLv3**
- Bluejay ファームウェア: GPL 系オープンソース（bird-sanctuary）（**二次情報**）
- BLHeli_S 本家（bitdump/BLHeli）: ソース公開だが扱いはプロプライエタリ寄り。設定レイアウトや 4way の仕様は
  公開資料とブラックボックス的な互換情報から独立実装する（4way プロトコル仕様書の一次資料確認は実装時の宿題 = **未確認**）

### C-4. 現実的な最初のサブセット

1. 読み取り専用: パススルー接続 → 各 ESC の識別（シグネチャ、ファームウェア名/バージョン表示）
2. EEPROM 設定の読み取り → バックアップファイルとしてエクスポート（書き込みなし）
3. その後: 単一設定（モーター方向など）の書き込み＋読み戻し検証、最後にファームウェア書き込み

### C-5. 書き込みリスク（3モジュール中・最高）

- フラッシュ書き込み失敗 = ESC ブリック。対象 HEX の誤り（BB1/BB51 違い、PWM バリアント違い）はモーター暴走・焼損にもつながる
- 物理安全: バッテリー接続状態での作業が前提になる場面があり、**プロペラ取り外しと電流制限電源の使用を UI で強制的に案内**すること
- パススルー中は FC の通常機能が止まる。アーム状態での開始防止、途中切断時の復旧手順が必要
- BLHeli_32 と AM32 の誤認は「書けないものを書こうとする」事故の典型。識別できない ESC には書き込まない

**判定 C: 実装可能（難易度：中〜高、リスク：高）。輸送路は A と共有できるが、AGPL のため独立実装必須、読み取り＋バックアップまでは早期に安全に提供できる。書き込みは最後。**

---

## 総括

| モジュール | 輸送 | ブラウザ実装 | 再利用できる部品 | 独立実装が必要な部分 | 最初の提供範囲 |
|---|---|---|---|---|---|
| A. Betaflight FC | USB シリアル (MSP v1/v2 + CLI) | 可能（公式 Web 版が実証） | なし（GPLv3 のため仕様から実装） | MSP クライアント、CLI バックアップ/復元 | 読み取り＋`diff all` バックアップ |
| B. ExpressLRS | USB-UART (ESP ブートローダ) / WiFi WebUI / Lua | 書き込みは可能、設定は誘導中心 | **esptool-js（Apache-2.0）** | 設定埋め込みフォーマット、ターゲット定義 | .bin 生成・ダウンロード、チップ情報読み取り |
| C. ESC (4way) | MSP パススルー → 4way | 可能（esc-configurator が実証） | なし（AGPL のため仕様から実装） | 4way クライアント、EEPROM レイアウト定義 | 識別＋設定読み取り・バックアップ |

- 共通基盤: A と C は WebSerial＋MSP 輸送を共有できる。B は「ファームウェア生成→ダウンロード」という
  EdgeTX 側 Phase 7 と同じパターンを共有できる
- ライセンス戦略が設計を決める: 参照実装は A=GPLSv3 / B=GPLv3（一部未確認）/ C=AGPL と全てコピーレフト側なので、
  **「プロトコル仕様を読んで独立実装」**を全モジュールの原則とし、唯一の例外として esptool-js（Apache-2.0）を B で採用する
- 実装順の推奨: A（読み取り＋バックアップ）→ B（.bin 生成）→ C（読み取り）→ 各モジュールの書き込みは実機検証とセットで最後
