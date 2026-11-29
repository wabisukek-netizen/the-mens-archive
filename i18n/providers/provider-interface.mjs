// THE MEN'S ARCHIVE 多言語基盤: 翻訳プロバイダの抽象インターフェース。
//
// 設計方針（Phase 1 承認条件）:
//   - 特定のAIモデル・提供会社に依存しない。翻訳の入力と出力は
//     モデル非依存のJSON形式（下記 TranslationInput / TranslationOutput）で
//     定義し、プロバイダはこの形式との変換だけを担う。
//   - 将来 Claude / OpenAI / Gemini 等を、品質と費用に応じて差し替えられる。
//   - Phase 1 では課金を伴う API 接続は行わない。実プロバイダは
//     FileInboxProvider（ファイル受け渡し）のみを同梱する。
//
// /**
//  * @typedef {Object} TranslationInput
//  * @property {string} slug            - 原典の slug（全言語共通）
//  * @property {string} sourceLang      - 原文の言語コード（例: 'ja'）
//  * @property {string} targetLang      - 翻訳先の言語コード（例: 'en'）
//  * @property {string} title
//  * @property {string} subtitle
//  * @property {string} body            - プレーンテキスト。[[link]] / [[img]] /
//  *                                      [[timeline]] 記法と段落構造を保持すること
//  * @property {string} description     - メタディスクリプションの原文
//  * @property {string} imageAlt
//  * @property {string[]} tags          - 原典のタグ（言語非依存の資産）
//  * @property {string} references      - 参考文献（フィールド形式）。表示用データの
//  *                                      作り方は TranslationOutput.references を参照
//  * @property {Array}  glossary        - 適用する用語辞書の抜粋
//  *                                      （{term_ja, translation, do_not_translate, notes}）
//  * @property {string} sourceHash      - 原文ハッシュ（重複翻訳防止・版管理用）
//  *
//  * @typedef {Object} TranslationOutput
//  * @property {string} slug
//  * @property {string} title
//  * @property {string} subtitle
//  * @property {string} body            - 内部リンクは対象言語のURLへ付け替えた形
//  *                                      ではなく、[[link]] 記法のまま返すこと
//  *                                      （URLの言語化はビルド側で行う）
//  * @property {string} meta_description
//  * @property {string} [seo_title]
//  * @property {string} image_alt
//  * @property {string} image_caption
//  * @property {string} [references]    - 参考文献の表示用データ（任意）。
//  *                                      見出し・説明・注記は翻訳し、書誌情報
//  *                                      （書名・著者・出版年・出版社・出典URL）は
//  *                                      原文保持とする（translation-policy.md ルール2）。
//  *                                      省略した場合は正本の references がそのまま
//  *                                      表示される（ビルド側で引き継ぐ）
//  * @property {string} translation_method - 'ai' | 'ai+review' | 'human' 等
//  * @property {string} model_name         - 使用モデル（品質追跡用。例: 'claude-sonnet-…'）
//  * @property {string} [notes]
//  *
//  * @typedef {Object} TranslationProvider
//  * @property {string} id                 - 例: 'file-inbox', 'claude-api', 'openai-api'
//  * @property {(input: TranslationInput) => Promise<TranslationOutput>} translate
//  */
import fs from 'node:fs/promises';
import path from 'node:path';

const REQUIRED = ['slug', 'title', 'body'];

export function validateTranslation(t) {
  const errors = [];
  if (!t || typeof t !== 'object') return { ok: false, errors: ['not an object'] };
  for (const k of REQUIRED) if (!t[k] || typeof t[k] !== 'string') errors.push(`missing or non-string field: ${k}`);
  if (t.slug && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(t.slug)) errors.push(`unsafe slug: ${t.slug}`);
  return { ok: errors.length === 0, errors };
}

// ファイル受け渡しプロバイダ。翻訳は別工程（人手・対話型AI・将来のAPI）が
// i18n/inbox/<lang>/<slug>.json に TranslationOutput 形式で置き、
// scripts/i18n-import.mjs が検証して翻訳ストアへ取り込む。
export class FileInboxProvider {
  constructor(inboxDir) {
    this.id = 'file-inbox';
    this.inboxDir = inboxDir;
  }
  async listPending(lang) {
    const dir = path.join(this.inboxDir, lang);
    try {
      return (await fs.readdir(dir)).filter(f => f.endsWith('.json')).map(f => path.join(dir, f));
    } catch { return []; }
  }
  async load(filePath) {
    const t = JSON.parse(await fs.readFile(filePath, 'utf8'));
    const v = validateTranslation(t);
    if (!v.ok) throw new Error(`invalid translation file ${filePath}: ${v.errors.join('; ')}`);
    return t;
  }
}
