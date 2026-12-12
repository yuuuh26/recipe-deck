# Recipe Deck 本番デプロイ運用
本番: https://recipe-deck-backups.dengana-10011212.workers.dev/
対象: 既存 Worker recipe-deck-backups。D1 DBバインディング・復旧キーのハッシュSecret・URLを維持する。新しいWorker/D1の作成、DBマイグレーション、Secret変更・削除は通常CIの対象外。

## 初回セットアップ（管理者向け・既存環境では再実行不要）
1. Cloudflare管理画面または認証済みCLIで既存Workerの設定・バインディング・公開URL・トリガー・ルート・Secret名・現在稼働版を読み取り照合する。wrangler.tomlにない設定は現在値とCLIの挙動を確認し、維持されることを確認するまで自動公開を有効化しない。Secret値・復旧キーを表示しない。
2. デプロイ専用APIトークンを作成。可能なら既存Worker単体にEditorを付与し、必要な読み取り権限だけ追加する。アカウント全体の書き込み・D1書き込み・DNS編集・請求・ユーザー管理は不要。権限不足の場合は内容を確認して必要最小限を個別追加する。既存OAuthを流用しない。
3. GitHubリポジトリ Settings > Environments で recipe-deck-production を設定。可能ならデプロイ可能ブランチを main に制限する。Environment secret CLOUDFLARE_API_TOKEN と environment variable CLOUDFLARE_ACCOUNT_ID を設定する。トークンを会話・ソース・ログに貼らない。
4. Actions > Test and build > Run workflow で main を選び、publish をオフのまま実行する。テスト、ビルド、Wrangler dry-run、本番設定のGET検査が合格することを確認。この段階は本番を書き換えない。
5. 既存設定と旧バージョンを確認後、publish をオンにして初回手動公開を実行。公開アセットの照合、アプリのログイン状態・既存レシピ閲覧・クラウド保存・MCP受信を利用者の端末で確認する。失敗時は自動公開をオンにしない。
6. GitHub Settings > Secrets and variables > Actions > Variables でリポジトリ変数 RECIPE_DECK_AUTO_DEPLOY=true を設定すると main のpushで自動公開。未設定・falseで停止。Environment変数ではなくリポジトリ変数として設定する。GitHubプラン・リポジトリ公開範囲により環境保護設定が利用できない場合はその点を確認する。

## 日常の改良
作業ブランチ → PRで差分確認 → 自動テストとビルド成功 → main統合 → CIで再テスト・ビルド → 本番設定照合 → 公開 → 公開アセット照合。PRのコードに本番トークンを渡さない。mainへの書き込みとワークフロー変更は本番権限につながるため、信頼する担当者に限定し、利用可能なら保護ルールでレビュー・テストを必須にする。
CLIバージョンは固定。依存関係の追加・CLI更新は別途レビューする（CLI単体の固定でありCLIの推移依存は未ロック）。
構成はレビュー済みblobハッシュ、マイグレーションはレビュー済み基準コミットとの比較でブロック。必要ならバックアップと移行計画を別途確認し、対応する基準を更新する。自動公開はDB変更やバックアップの代わりではない。
本番設定の検査・strictモードで不一致や失敗が出たら安全側に停止。安易に検査を外さない。

## main 更新後の自動公開の確認

1. Actions で統合後のコミット SHA に一致する `main` の `push` 実行を開く。文書だけの変更でも公開対象になる。
2. `test` と `deploy` の結果を確認する。`deploy` 内の本番設定検査、公開（Publish）、公開ファイル照合（Verify published public assets）のすべてが成功したことを確認する。公開がスキップされた場合は自動公開の成功に数えない。
3. 照合対象は `index.html` と `service-worker.js`。公開前後のバージョン ID と実行 URL を記録する。公開後は `main` で `publish` と `stage_candidate` を両方オフにして手動検査し、公開した版が 100% 稼働し、D1 接続先・Secret 名・互換性設定が一致することを確認する。
4. 公開後の照合に失敗した場合は、既に本番が切り替わっている可能性がある。再実行の前に稼働版と失敗した工程を確認し、下記の停止・復旧手順を参照する。

## 停止と復旧
RECIPE_DECK_AUTO_DEPLOYをfalseにし、進行中のActionsを確認。既に始まった公開は変数変更だけで停止しない。必要に応じて実行をキャンセル。
Cloudflare管理画面のDeploymentsから、CIログに記録された以前の100%稼働版を選択してrollback。CLIのwrangler rollbackでも実施可能。DBはロールバックされない。構成を変えずに元の版へ戻せるか確認する。
復旧後に本番URL・ログイン・レシピ・バックアップ動作を確認し、問題の修正・再検証後に自動公開を再開する。
通常の開発はGitHubとCIで完結し、MCPは読み取り・障害調査・例外操作の補助経路とする。

## 初回本番照合（2026-12-11、利用者からの読み取り報告）
明示設定は一致。プレビューURLとLogpushは無効のため、構成に false を明示。usage_model standard、Observability未設定、placement空、tags/tail consumersなし。Emailルーティング未確認。初回公開前にこれらの維持と未確認項目を管理者側で確認する。稼働中の旧版は20、version ID 14373a14-f30b-4acb-92a4-30c9d7eb3ca1（報告時点）。GitHub差分はCI・文書・検査テストだけで、稼働コードの同一性自体は未検証。初回publishオフの検査を行い、公開は別段階とする。

## Script APIからの初回移行

既存Workerの最終公開元がScript APIの場合、Wranglerは非対話の `--strict` 公開をアップロード前に停止することがある。通常公開の `--strict` は維持する。

承認後、`main` の `Test and build` を `stage_candidate=true`・`publish=false` で実行する。照合済みの旧版が100%稼働し、本番URLとプレビュー無効の設定が一致する場合に限り、Wranglerで候補版をアップロードする。候補版ID、D1バインディング、認証用Secret名、互換性設定、および旧版が引き続き100%稼働していることをログで確認する。

候補版のトラフィック切り替えは別途承認を得て、Cloudflareのデプロイ画面で候補版IDを指定して実施する。旧版IDを保存し、公開資産と実機動作を照合するまでは自動公開を有効にしない。
