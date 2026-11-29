# inbox（翻訳の受け渡し場所）

翻訳プロバイダ（別工程）が TranslationOutput 形式のJSONを置く場所。

- 置き場所: `i18n/inbox/<言語コード>/<slug>.json`
- 形式: `i18n/providers/provider-interface.mjs` の `TranslationOutput`
- 取り込み: `node scripts/i18n-import.mjs --lang <code> --file i18n/inbox/<code>/<slug>.json`
- 取り込まれた翻訳はステータス `draft`（未確認）として翻訳ストアに登録される。公開は品質確認を経た別操作で行う。
