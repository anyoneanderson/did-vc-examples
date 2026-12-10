# 修了証の提示と検証（第5回の教材）

採用企業が氏名、研修コード、修了日を求め、受講者が同意すると、保存した修了証から3項目を提示します。
メールアドレスの開示情報は送りません。Coreが受信後に保存したデータを開いて、その違いを確認できます。

## 起動と操作

必要な環境、依存OSSの取得、初期設定は[受領画面のREADME](README.md)と共通です。
Python 3.11以上、Docker Compose、Gitを使い、Procivis One Coreはv1.87.2に固定しています。
ソースのコミットとPostgreSQLのdigestは[第4回の確認記録](../../docs/chapter04-verification.md)と[compose.chapter04.yaml](../../compose.chapter04.yaml)を参照してください。
すでに第4回を動かした場合は、保存データを削除せず次のコマンドで再開します。

```sh
docker compose -f compose.chapter04.yaml up -d --no-build
.venv/bin/python procivis-one/ui/server.py
```

`受領画面: http://localhost:18200`と表示されたら、入口を開きます。
画面用のサーバーがすでに動いているときは、先にそのターミナルでCtrl+Cを押してください。

1. 入口から研修会社とウォレットを別タブで開き、修了証を発行して受け取ります。証明は発行から24時間で期限切れになるため、古い証明しかない場合は新しく発行します。
2. [採用企業の画面](http://localhost:18200/verifier)で「提示の依頼を作成する」を押します。
3. 表示されたリンクからウォレットを開き、「提示する情報を確認する」を押します。
4. 提示先と3項目の値、有効期限を確認します。候補が複数ある場合は修了証を選べます。
5. 同意欄にチェックして「同意して提示する」を押します。送りたくない場合は「提示をやめる」を選びます。
6. 採用企業の画面に戻ると、受信した3項目とCoreの検証結果が表示されます。「再読み込み」でも更新できます。
7. 「受信したデータを見る」で、開示項目、提示したSD-JWT VCの原文、発行者のJWT、受講者のKey Binding JWTを確認します。

ウォレットは[提示依頼の一覧](http://localhost:18200/present)からも開けます。
画面の一覧は、教材が同じPCに保存した依頼を表示しています。依頼を外部から自動で受信する仕組みは作っていません。
要求された3項目はすべて必須なので、個別の項目を外して送る操作は用意していません。

## 画面とAPI、規格上の通信

| 操作 | 画面用API | Coreの管理API |
|---|---|---|
| 依頼を作る | `POST /api/presentations` | `POST /api/proof-request/v1`、`POST /api/proof-request/v1/{id}/share` |
| 内容を確認する | `POST /api/presentations/{id}/prepare` | `POST /api/interaction/v1/handle-invitation`、`GET /api/proof-request/v2/{id}/presentation-definition` |
| 同意して提示する | `POST /api/presentations/{id}/submit` | `POST /api/interaction/v2/presentation-submit` |
| 中止する | `POST /api/presentations/{id}/reject` | `POST /api/interaction/v1/presentation-reject` |
| 検証結果を確認する | `GET /api/presentations/{id}` | `GET /api/proof-request/v1/{id}` |
| 受信した原文を見る | `GET /api/presentations/{id}/inspect` | 管理APIではなく、検証者の`proof_blob`を読み取り専用で取得 |

発行者と受講者に加えて、検証者にも別の組織と`did:key`の鍵を作ります。
検証者は研修会社のスキーマをインポートし、求める3項目を指定します。
受講者の秘密鍵はCoreが管理し、ブラウザやPythonの画面用APIへ取り出しません。

採用した提示方式は`OPENID4VP_FINAL1`です。
Coreが作成する認可要求にはDCQLによる3項目の指定と、保有者の鍵を確認する条件が含まれます。
ウォレット側のCoreが提示データにKey Binding JWTを付け、`direct_post.jwt`で検証者へ暗号化した応答を送ります。
発行、ウォレット、検証の役割は同じCoreプロセス内にあります。
外部のスマホウォレットや別OSSとの接続は、第9回で試す予定です。

画面の「提示要求と検証者の識別情報」には、実際の要求から抜き出したJSONを表示します。
教材のPythonは自分で生成したローカルの要求URLだけを読み取り、要求の処理と検証はCoreへ渡します。
任意の外部URLを開くウォレットにはしていません。

## 検証結果の読み方

`ACCEPTED`はCoreが今回の提示を検証できた状態です。
氏名の一致だけで本人確認や採用可否が決まるわけではなく、発行者が研修の修了を証明する権限を持つか、応募者を確認済みかなどは業務側で判断します。
第6回で、この判断と暗号上の検証を分けて扱います。

原文表示は、検証者が復号後に保存した`proof_blob`を読み取ります。
受領時の4項目入りの証明を画面上で隠しているのではなく、採用企業側に届いたデータから開示項目を復元しています。
メールアドレスの値は届きませんが、未開示の属性に対応するハッシュ、発行者、有効期限、受講者の公開鍵などは届きます。

原文の補助検査では発行者の署名、開示値のハッシュ、nonceと提示先、Key Binding JWT内のハッシュを確認します。
この補助検査の一覧は汎用の検証器ではなく、Coreが行うプロトコル検証とも別です。
Key Binding JWTの署名と有効期間の検証はCoreが行います。
表示用の値をログやGitへ保存する処理は追加していません。

## 中止とエラー

| 状況 | 操作と結果 |
|---|---|
| 使える修了証がない | ウォレットに案内を表示する。新しく発行して受け取った後、「再読み込み」で再選択する |
| 同意していない | ブラウザと画面用APIが送信を止める |
| 同じ依頼に二度送信する | 画面用APIが拒否する。Coreへの直接再送信も拒否される |
| 提示をやめる | Coreの保有者側を拒否済みにし、教材の記録を中止済みにする |
| Coreを停止する | 接続エラーを表示する。再起動後に再読み込みで状態を確認する |
| 応答を受け取れなかった | 先に検証者側の状態を再確認する。完了済みなら再送信しない |

v1.87.2の`presentation-reject`は、検証者へ中止を通知しません。
保有者側は`REJECTED`になりますが、検証者側のCoreは`PENDING`のまま残ります。
このデモの採用企業画面は共有するSQLiteの操作記録から「提示を中止」と表示するため、外部ウォレットでも同じように中止を通知できる実験とは区別してください。

## 確認コマンド

画面用サーバーとCoreを起動してから、別のターミナルで実行します。

```sh
.venv/bin/python -u procivis-one/ui/check_presentation.py
```

正常な提示に加え、同意の省略、不明な証明、中止済みの依頼、二重操作を確認します。
最後に検証用Pythonクライアントで、期限切れ、必須項目不足、nonce不一致、提示先不一致、Key Binding JWTの欠落を1条件ずつ試します。
この失敗例では、通常の画面で使う受講者の鍵とは別の鍵と証明を生成します。

成功時には、次のように確認した範囲を表示します。

```text
PASS: 同意後に3項目を提示し、Coreが検証。受信原文にもメールアドレスなし。二重操作を拒否
PASS: Coreも完了済みinteractionへの再送信を拒否 (HTTP 400)
PASS: 提示を中止し、中止した依頼への送信を拒否。Core状態=PENDING
PASS: Coreが証明を選んでいない送信を拒否 (HTTP 400)
PASS: 検証用クライアントで expired を拒否（validity）
PASS: 検証用クライアントで missing-required-claim を拒否（required-claims）
PASS: 検証用クライアントで wrong-nonce を拒否（request-binding）
PASS: 検証用クライアントで wrong-audience を拒否（request-binding）
PASS: 検証用クライアントで missing-key-binding を拒否（holder-binding）
```

テスト用の証明と依頼もローカルDBに残ります。
空の送信の拒否はウォレットAPIの入力検査であり、必須項目不足の検証とは別に記録します。

## 保存、停止、利用条件

提示依頼の画面用状態も`runtime/chapter04/ui.sqlite3`へ保存します。
Coreの鍵、発行した証明、検証者が受信した提示データは既存のPostgreSQLへ保存します。
停止と削除は[共通手順](README.md#停止と削除)に従ってください。完全削除を実行すると、第4回と第5回の両方の保存データを失います。

サンプルは[MIT License](../../LICENSE)です。依存OSSの利用条件は[THIRD_PARTY.md](../../THIRD_PARTY.md)を参照してください。
質問と不具合は[Issue #6](https://github.com/anyoneanderson/did-vc-examples/issues/6)へお願いします。秘密鍵、トークン、証明の原文、生ログは添付しないでください。
ローカルの1人用教材のため、利用者認証、複数利用者の権限分離、HTTPS、スマホ内での鍵保管は実装していません。
第4回の公開タグは`chapter-04-v1.0.0`です。第5回のタグは記事公開時に作成します。
