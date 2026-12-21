<h1><picture><source media="(prefers-color-scheme: dark)" srcset="web/logo/logo-dark.svg"><img src="web/logo/logo.svg" alt="KTaiko" height="64"></picture></h1>

[![ci](https://github.com/kakitane/KTaiko/actions/workflows/ci.yml/badge.svg)](https://github.com/kakitane/KTaiko/actions/workflows/ci.yml)

家庭用の太鼓コントローラーを、PC や Switch 等のコンソールで使えるようにする USB 変換基板です。

[ホームページ](https://kakitane.github.io/KTaiko/) ・ [English](README.en.md)

<p>
  <img src="hardware/reports/ktaiko_render_iso.png" width="48%" alt="KTaiko 基板">
  <img src="web/img/case.webp" width="48%" alt="KTaiko ケース">
</p>

## 特長
- **PC・Switch に対応**：MODE ボタンで切り替え、選んだモードは電源を切っても保持されます。
  - PC：キーボードとして動作。黄色の LED が点きます。
  - Switch：コントローラーとして動作。赤の LED が点きます。
  - PS4/5：rev 1.0 において将来的に対応予定。
- **ブラウザで設定**：Chrome / Edge の設定ページで、感度・しきい値・キーなどを変えられます。
  - rev 1.0 の本体キー 12 個には、PC のキーと Switch のボタンを個別に割り当てられます。
- **ドライバー不要で更新**：ファームウェアは、USB ドライブにファイルをコピーするだけで更新できます。
- **HIDtaiko、太鼓フォース使用可能**：センサーのコネクタは [HIDtaiko](https://github.com/kasasiki3/HIDtaiko) と同じ 2×4 ピンです。フォースの凸があるコネクタにも対応しています。

## 使い方
1. 太鼓のセンサーを、KTaiko のセンサー用コネクタに挿します。
2. USB-C で PC か Switch につなぎます。PC ではそのままキーボードとして使えます。Switch で使うときは MODE ボタンを押して Switch モードに切り替えます。
3. 叩いて反応を確かめます。調整は [設定ページ](https://kakitane.github.io/KTaiko/settings/)の「自動調整を始める」で行います。

## 作り方
基板は JLCPCB で、センサーや USB-A のコネクタも含めて部品の実装までまとめて注文できます。ケースは 3D プリンターで印刷します。太鼓本体は、HIDtaiko や太鼓フォースが使えます。

## 基板リビジョン
共通のファームウェアで両リビジョンに対応します。

| リビジョン | 状況 | 基板 | ケース | 概要 | 既知の問題 |
|---|---|---|---|---|---|
| **rev 1.0** | 開発中 | [`hardware/`](hardware/) | [`case/`](case/) | コントローラー操作用のボタン 12 個、USB-A ホストポート、入力上限の向上、安全回路の追加 | PS4/5に現時点で未対応 |
| **rev 0.3** | 現行 | [`hardware/archive/rev0.3/`](hardware/archive/rev0.3/) | [`case/archive/rev0.3/`](case/archive/rev0.3/) | 初期リリース | 高性能なセンサーを使用した際に入力が飽和しやすい |

## ドキュメント
| 対象 | 文書 |
|---|---|
| 組み立て | [ケース](case/README.md)、[センサーの固定具](drum/README.md) |
| 開発 | [ファームウェアのビルド](firmware/BUILD.md)、[基板の生成](hardware/README.md) |

## リポジトリ構成
| フォルダ | 内容 |
|---|---|
| `hardware/` | 基板の KiCad プロジェクトと、JLCPCB に注文するためのファイル（`production/`） |
| `firmware/` | ファームウェア。配布用のファイルは `release/` |
| `web/` | ホームページと、設定ページ（`settings/`、HTML/JS、WebUSB）。設定ページは `?demo` を付けて開くと基板なしで画面を試せます（`?dev` で開発者向けの機能を表示） |
| `case/` | 基板のケース（3D プリント） |
| `drum/` | AT3040 センサーの固定具 |

## ライセンス
[Apache-2.0](LICENSES/Apache-2.0.txt)（ファームウェア、基板、ケース、ホームページ、文書）。次の部分は、ベースにした設計・ライブラリのライセンスも適用されます。

| 対象 | ライセンス |
|---|---|
| テストプレイの[打音](web/settings/hit_sounds.js)（[SCC Taiko Drums](https://github.com/floe-audio/Taiko-Drums) をモノラル化し、長さと音量を調整） | [CC BY-SA 4.0](LICENSES/CC-BY-SA-4.0.txt)（S. Christian Collins、Subaqueous、Floe） |
| 内蔵電源まわりの部品配置と銅箔パターン（Raspberry Pi の RP2350A Minimal 基板を元にしたもの: `hardware/tools/gen_layout.py` の `REG_ZONES` など、それを含む基板と製造ファイル、`hardware/lib/` の L1 と CIN/COUT のフットプリント） | Apache-2.0 と [MIT](LICENSES/MIT.txt)（Copyright (c) 2026 Raspberry Pi Ltd） |
| 部品のシンボルとフットプリント（`hardware/lib/`、KiCad の標準ライブラリからコピーして一部を変更したもの。L1 と CIN/COUT を除く） | [CC BY-SA 4.0](LICENSES/CC-BY-SA-4.0.txt)（[KiCad ライブラリの例外](LICENSES/KiCad-libraries-exception.txt)つき） |
| `firmware/pico_sdk_import.cmake` と、配布するファームウェア（`firmware/release/*.uf2`）に含まれる Pico SDK・TinyUSB | [BSD-3-Clause](LICENSES/BSD-3-Clause.txt)、[MIT](LICENSES/MIT.txt)（著作権の表示は [`firmware/THIRD-PARTY.md`](firmware/THIRD-PARTY.md)） |

ファイルごとのライセンスは、各ファイルの先頭の SPDX 行と [`REUSE.toml`](REUSE.toml) に記載しています。

## 謝辞
本プロジェクトは [HIDtaiko](https://github.com/kasasiki3/HIDtaiko) から大きな着想を得ています。開発者である [kasasiki3](https://github.com/kasasiki3) 氏に心より感謝申し上げます。
