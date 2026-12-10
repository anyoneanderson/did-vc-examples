# Procivisで修了証を受け取る画面（第4回の教材）

第5回の提示画面と採用企業の検証画面は[提示と検証の手順](PRESENTATION.md)を参照してください。

Example研修社が発行案内を作成し、山田花子さんが内容を確認して修了証を受け取るローカルデモです。
画面は実際のProcivis One Core APIへ接続します。鍵と証明はディスクへ保存し、再起動後も同じ証明を表示できます。
架空のデータと、本人確認・研修修了の確認が済んでいる前提は[共通題材](../../docs/scenario.md)に従います。

## 必要な環境

- Git、Python 3.11以上、Docker EngineとCompose v2。Pythonパッケージはルートのrequirements.txtを使います。
- 18200番（画面）と18204番（Core）が空いていること。PostgreSQLはホストへポートを公開しません。
- 第3回と同じProcivis One Core v1.87.2、PostgreSQL 18.3を使います。依存するコミットとdigestは[versions.json](../../versions.json)に記載しています。

2026年12月1日にmacOS 26.3.1、Apple Silicon、Python 3.14.8、Docker Engine 29.3.1、Compose 5.1.1で確認しました。
WindowsとLinuxの操作手順は未検証です。WindowsでPythonコマンドを実行する場合は、仮想環境の実行ファイルのパスを環境に合わせてください。

## 準備と起動

リポジトリのルートで実行します。第3回から使っている場合は仮想環境を再利用できます。

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python procivis-one/ui/server.py --prepare
docker compose -f compose.chapter04.yaml up -d --build
.venv/bin/python procivis-one/ui/server.py
```

第3回で修正済みのリリースビルド用イメージを作成している場合は、起動コマンドを次に替えられます。

```sh
docker compose -f compose.chapter04.yaml up -d --no-build
```

画面用サーバーが次を表示したら、[http://localhost:18200](http://localhost:18200)を開きます。

```text
受領画面: http://localhost:18200
```

Coreの起動直後に接続エラーが出た場合は、少し待って「再読み込み」を押してください。
[CoreのSwagger](http://localhost:18204/swagger-ui/index.html)から`GET /health`を実行すると204が返ります。
第3回の18101〜18104番の環境は、そのまま併用できます。

## 画面の操作

1. 入口で「発行画面を開く」を押し、研修会社の画面を別タブで開きます。固定の架空データを確認して「発行案内を作成する」を押します。
2. 表示された「受講者のウォレットで開く」から、受取リンクを別タブで開きます。発行側の画面はそのまま残ります。
3. ウォレットで「発行案内を開く」を押します。この操作でCoreが案内を読み取ります。
4. 発行元と修了証の内容を確認して「修了証を受け取る」を押します。CoreがOpenID4VCIで証明を取得して保存します。
5. 「受領済み」と保存した証明の内容が表示されます。証明IDは「証明IDを確認」から開けます。会社のタブに戻ると、発行台帳の受領状況も更新されます。

入口は`/`、発行画面は`/issuer`、ウォレットは`/wallet`です。
入口からウォレットだけを開くこともできます。
受取リンクはこのPC専用で、メール送信は行いません。コピー操作でクリップボードを使えない場合は、選択されたリンクを手動でコピーできます。
受講者画面に発行操作は置いていませんが、これは教材の画面の分離です。利用者認証とAPIの権限分離は実装していません。

受領前は発行者側の登録データ、受領後は保有者側に保存した証明の属性をCoreから取得して表示します。
受領済みは保存状態を表します。採用企業への提示と検証は第5回の画面で試せます。業務上の受け入れ判断は第6回で扱います。

「受け取りをやめる」は、この画面での案内を中止済みにします。
v1.87.2では受領前の案内に`issuance-reject`を呼ぶと`BR_0004`（対象の証明がない）が返ったため、教材側で受領操作を止めています。
発行者側のコードの失効処理は行っていません。

## DIDと証明の原文を確認する

発行画面にはIssuerの`did:key`と公開鍵、ウォレットにはHolderの公開鍵を表示します。
この構成ではHolderのDIDを作らず、専用の鍵で識別しています。公開鍵のJSONは各画面から開けます。

受領済みの修了証で「証明の中身を見る」を押すと、次を確認できます。

- Coreが保有者側に保存したSD-JWT VCの原文
- 別添えの属性を復元した表示用JSON
- 署名されたJWTのヘッダー、本体、署名
- 各Disclosureのエンコードされた値、デコードした配列、SHA-256ハッシュ
- 発行者の公開鍵による署名確認と、IssuerのDID、Holderの公開鍵、属性の対応

表示用JSONは、JWT本体とDisclosureから組み立てたものです。
氏名などを読みやすい順に並べていますが、署名の対象となったJSONは「署名されたJWTのヘッダーと本体」から確認してください。
SD-JWTの構成は[RFC 9901の4節](https://www.rfc-editor.org/rfc/rfc9901.html#section-4)に従って説明しています。
受領時の証明には、提示時に付けるHolderの署名であるKB-JWTはまだありません。

原文の取得は、この固定版の管理APIにはないため、教材が`docker compose exec`でPostgreSQLの`psql`を実行します。
読み取り専用の接続設定で、選択した修了証のIDとHolderの識別子に一致する`credential_blob`だけを取得します。
これはv1.87.2のDB構造に依存する教材の補助機能です。通常の発行と受領は引き続きCoreの管理APIを使います。

表示時の確認はES256、SHA-256、平坦な文字列属性を使う今回の構成が対象です。
JSONをデコードした結果と、署名やハッシュの確認結果を分けて表示します。
発行者を信用する判断、失効確認、提示時のHolderの署名確認は後続回で扱います。
秘密鍵と管理トークンは表示せず、原文やデコード結果をログやGitへ保存する処理も追加していません。

## 保存場所と処理の分担

```mermaid
flowchart LR
  entrance[体験の入口 /] -->|別タブ| issuer[研修会社 /issuer]
  entrance -->|別タブ| wallet[受講者 /wallet]
  issuer -->|受取リンクを渡す| wallet
  issuer --> ui[Pythonの画面用API :18200]
  wallet --> ui
  ui -->|管理API| core[Procivis One Core :18204]
  core -->|発行者と保有者の処理| core
  core --> pg[(PostgreSQL)]
  ui --> sqlite[(画面用SQLite)]
  ui -. 原文の確認時だけ読み取り .-> pg
```

この教材では、発行者と受講者をCore内の別組織・別鍵で作ります。
Coreの発行者機能とウォレット機能の間でOpenID4VCIを実行しますが、どちらも同じPC・同じCoreプロセス内です。
HTTPサーバーはPython標準ライブラリで実装し、原文の署名確認には既存の依存ライブラリであるcryptographyを使います。
Node.jsや追加のWebフレームワークは不要です。

| 保存先 | 内容 |
|---|---|
| `runtime/chapter04/postgres/` | Coreのデータベース。暗号化された秘密鍵、証明、組織、発行処理の状態 |
| `runtime/chapter04/config/` | Coreの暗号化キー、管理トークン、DB接続設定 |
| `runtime/chapter04/ui.sqlite3` | 画面で使う組織・鍵のID、発行案内URL、受領結果の対応 |

秘密鍵はCoreが生成して管理します。画面へ秘密鍵や管理トークン、発行案内の事前認可コードは返しません。
`runtime/`はGit管理外で、親の`chapter04/`ディレクトリは所有者だけがアクセスできる権限にします。
Coreはコンテナ内のUID 1000で設定を読むため、マウントする`config/`のディレクトリと`override.json`には読み取り権限を付けています。
バックアップ・復元では上の保存先をまとめて扱ってください。DBだけを残して暗号化キーを作り直すと、既存の秘密鍵を読み出せません。

`--prepare`は既存の設定と暗号化キーを再利用します。
DBがあるのに設定の完了マーカーがない場合は、キーを再生成せず停止します。

## 再起動と動作確認

画面用サーバーを動かしたまま、別ターミナルで実行します。
次のコマンドはテスト用の修了証と中止した案内を追加します。

```sh
.venv/bin/python procivis-one/ui/check.py
```

コンテナの削除・再作成を含めて確認する場合は次を使います。
対象は第4回用ComposeのCoreとDBだけです。

```sh
.venv/bin/python procivis-one/ui/check.py --restart
```

成功時には次を表示します。

```text
PASS: 他サイトからの操作・外部URL・不明な案内の拒否
PASS: 受領・内容の一致・二重操作で同じ証明ID
PASS: 保存済み原文・デコード・署名とハッシュ・公開鍵の対応
PASS: 受領中止と中止済み案内の拒否
PASS: Coreが受領済み案内の再使用をinvalid_grantで拒否
PASS: 受領・内容の一致・二重操作で同じ証明ID
PASS: 保存済み原文・デコード・署名とハッシュ・公開鍵の対応
PASS: コンテナ再作成後の同じ証明・同じ鍵での新規発行と受領
確認完了。テスト用の修了証と中止した案内はウォレットに残ります。
```

Coreへの再送では、同じ事前認可コードの引き換えが`invalid_grant`となることを確認します。
画面用APIへの二重操作では、Coreへ再送せず、保存済みの証明IDを返します。
再起動の検査は保存した文字列の表示だけでなく、同じ発行者鍵と受講者鍵で新しい証明を発行・受領するところまで実行します。

画面の通信エラーを試すには、Coreだけを止めて「再読み込み」を押します。

```sh
docker compose -f compose.chapter04.yaml stop core
# 画面で接続エラーを確認後、再び起動する。
docker compose -f compose.chapter04.yaml up -d --no-build
```

## 停止と削除

画面用サーバーのターミナルでCtrl+Cを押し、次を実行します。

```sh
docker compose -f compose.chapter04.yaml down
```

コンテナとネットワークは削除されますが、鍵と証明は残ります。
再び`up -d --no-build`と`server.py`を実行すると、同じウォレットを開けます。

保存した証明も含めて最初からやり直す場合だけ、停止後に以下を実行します。
第4回用DBの中身をコンテナのroot権限で削除し、ホスト側の設定と画面用DBも削除します。

```sh
docker compose -f compose.chapter04.yaml run --rm --no-deps --user 0 \
  --entrypoint sh database -c 'rm -rf /var/lib/postgresql/18'
rm -rf runtime/chapter04
docker compose -f compose.chapter04.yaml down
```

その後、準備から実行してください。共有のDockerイメージと第3回のデータは残ります。

## 版、利用条件、確認範囲

第4回の公開タグは`chapter-04-v1.0.0`です。既存の`chapter-03-v1.0.0`は変更しません。
サンプル固有のコードは[MIT License](../../LICENSE)、ProcivisとPostgreSQLの利用条件は[THIRD_PARTY.md](../../THIRD_PARTY.md)を参照してください。
質問や不具合は[Issue #4](https://github.com/anyoneanderson/did-vc-examples/issues/4)または[新しいIssue](https://github.com/anyoneanderson/did-vc-examples/issues/new)へお願いします。秘密鍵、トークン、生ログは添付しないでください。

今回確認したのは、ローカルの単一利用者による受領とディスク保存です。
画面は127.0.0.1だけで待ち受け、Host・Origin・JSON形式・専用ヘッダーを検査します。認証、複数利用者の権限分離、HTTPS、スマホへの鍵保存は実装していません。
デモ自身が作った発行案内だけを受け付けるため、外部URLを渡して汎用ウォレットとして使う機能もありません。
Procivisの新規ソースビルドは第3回の手順に従います。今回の受領画面の検証では、既存のリリースビルド済みイメージを再利用しています。
