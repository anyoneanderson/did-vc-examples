# 第5回の提示画面の確認記録

2026年12月10日に、Procivis One Coreの提示と検証のAPIへ画面を接続して確認しました。
VerifierとHolderが項目を選択するUIへの変更も同日に確認しました。
記事は未執筆です。公開時の教材タグは、記事公開に合わせて作成します。

## 確認した構成

| 項目 | 構成 |
|---|---|
| OS / CPU | macOS 26.3.1 / arm64 |
| Python | 3.14.8 |
| Docker Engine / Compose | 29.3.1 / 5.1.1 |
| Procivis One Core | v1.87.2 / `8b701da849c8b9ad8a339c76c5191d69548bffff` |
| コンテナと保存先 | 第4回の`compose.chapter04.yaml`と`runtime/chapter04/`を継続使用 |
| 発行 / 提示 | `OPENID4VCI_FINAL1` / `OPENID4VP_FINAL1` |
| 証明と要求 | SD-JWT VC (`dc+sd-jwt`)、DCQL、`direct_post.jwt` |
| 鍵 | 発行者と検証者は別の`did:key`、受講者はDIDを持たずP-256の専用鍵 |

既存のリリースビルド済みイメージを使いました。Rustの新規ビルドは今回再実行していません。
Context7ではProcivisに一致する資料が見つからなかったため、上記コミットのソースと動作中のAPIを確認しました。

## 実APIと画面の結果

| 確認 | 実際の結果 |
|---|---|
| 要求項目の選択 | Verifierが4項目から選び、DCQLと必要なスキーマを依頼ごとに作成。Holderは要求された項目を明示的にチェックして送信 |
| 選択の不足 | Holderが必須項目を外した送信を画面用APIが400で拒否。追加項目、空配列、重複、不明な項目も拒否 |
| 要求の変更 | メールアドレスのみ、氏名とメールアドレス、4項目すべての要求で、DCQLと受信した開示項目の一致を確認 |
| 提示と検証 | 受領済み修了証をCoreのウォレットAPIから提示し、検証者が`ACCEPTED`を返した |
| 選択的開示 | 検証者の保存した`proof_blob`に初期選択の氏名、研修コード、修了日のDisclosureだけが含まれた。メールアドレスの値はJWT本体にも開示値にもなかった |
| 提示データの補助検査 | 発行者署名、開示値のハッシュ、要求のnonce、提示先、`sd_hash`が一致した |
| 同意と証明の選択 | 同意の省略、候補外の証明ID、外部URLを含む操作を画面用APIで拒否した |
| 二重送信 | 画面用APIが409、Coreへの直接再送信が400で拒否した |
| 中止 | Coreのウォレット側の拒否処理は成功。検証者側は`PENDING`のまま。教材の共有記録を`CANCELLED`として表示した |
| 証明の未選択 | CoreのウォレットAPIが空の送信を400で拒否した。下の必須属性不足の試験とは別の入力検査 |
| コンテナ再作成 | 第4回の鍵と証明を維持して新しい修了証を受領でき、第5回の提示結果と受信原文も同じIDで取得できた |
| 通信失敗 | Coreを停止すると画面に接続エラーを表示。再起動後に再読み込みで復帰した |
| ブラウザ操作 | 採用企業で依頼を作成し、ウォレットで同意して提示、検証結果と受信データを表示した |
| 画面幅 | デスクトップと幅390pxのウォレットで確認。ページ全体の横あふれなし |

提示データの原文は、検証者が受信して復号後に保存したデータです。
暗号化された通信を収録して外部から復号した実験ではありません。

## 検証用クライアントでの失敗例

通常の画面操作とは別に、第3回の検証用Pythonクライアントを第5回のCoreへ接続しました。
クライアントは試験ごとに別の鍵と証明を作り、意図した検査で拒否されたかを、要求IDの一致するCoreの診断で確認します。
生ログと秘密鍵はリポジトリに保存しません。

| ケース | Coreの結果 | 確認した拒否理由 |
|---|---|---|
| 期限切れ | ERROR / REJECT | 有効期限 |
| 必須の氏名を開示しない | ERROR / REJECT | 必須属性の不足 |
| nonceを変える | ERROR / REJECT | 提示要求との不一致 |
| audienceを変える | ERROR / REJECT | 提示先との不一致 |
| Key Binding JWTを付けない | ERROR / REJECT | 保有者の鍵の確認に必要なデータの欠落 |

## 再現コマンド

```sh
.venv/bin/python -m unittest discover -s tests -v
.venv/bin/python -u procivis-one/ui/check.py --restart
.venv/bin/python -u procivis-one/ui/check_presentation.py
node --check procivis-one/ui/static/presentation.js
```

第4回の回帰確認と第5回の実API試験は成功しました。
単体テストでは、要求の期限切れ、応答を失った後の再送防止、中止状態、同意の型、候補外の証明を確認しました。
操作手順、成功時の出力、停止と削除、利用条件、問い合わせ先は[提示画面のREADME](../procivis-one/ui/PRESENTATION.md)を参照してください。

## 公開前に残る確認

記事のスクリーンショットと固定タグの作成、記事公開用の新しいcloneと空のDBからの再現確認は、記事準備時に行います。
この回では、ユーザーが保存している第4回のデータを残した構成で検証しました。
本番の権限分離、外部ウォレット、別OSSとの接続、WindowsとLinuxの画面操作は今回の対象に含めていません。

## 固定版の実装を確認した箇所

- [OpenID4VPの検証処理と受信データの保存](https://github.com/procivis/one-core/blob/8b701da849c8b9ad8a339c76c5191d69548bffff/lib/one-core/src/service/oid4vp_final1_0/service.rs)
- [保有者の提示と、中止通知が未対応の実装](https://github.com/procivis/one-core/blob/8b701da849c8b9ad8a339c76c5191d69548bffff/lib/one-core/src/provider/verification_protocol/openid4vp/final1_0/mod.rs)
- [保有者側の拒否状態の保存](https://github.com/procivis/one-core/blob/8b701da849c8b9ad8a339c76c5191d69548bffff/lib/one-core/src/service/ssi_holder/verification.rs)
