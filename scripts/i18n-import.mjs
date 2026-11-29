// THE MEN'S ARCHIVE 多言語基盤: 翻訳プロバイダの出力（ファイル）を
// 翻訳ストアへ取り込む。プロバイダのインターフェースは
// i18n/providers/provider-interface.mjs を参照。
//
// 使い方:
//   node scripts/i18n-import.mjs --lang en --file <translation.json> [--fixture <snapshot.json>] [--i18n-dir <dir>]
//
// 動作:
//   - 原文（正本）を取得し、原文ハッシュを計算して新しい「版」として追加する
//   - ステータスは draft（生成済み・未確認）になる。公開中の記事に新しい版が
//     来た場合は published_version は旧版のまま維持し、公開は差し替えない
//   - 公開（published への遷移）は品質確認を経て i18n-control / 管理画面側の
//     操作で行う。このスクリプトは自動で公開しない
//   - 処理は i18n/jobs.jsonl に記録する（translation_jobs のファイル版）
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { validateTranslation } from '../i18n/providers/provider-interface.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const lang = opt('--lang');
const file = opt('--file');
const fixture = opt('--fixture');
const i18nDir = path.resolve(root, opt('--i18n-dir') || 'i18n');
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://vgyefpswvnkzhciudium.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_u8lrye0It1b3CuutwEPN8w_uigAGHnD';

const articleBody = a => a?.body || a?.content || '';
function sourceHashOf(a) {
  const norm = [a?.title || '', a?.subtitle || '', articleBody(a), a?.description || '', (a?.tags || []).join(','), a?.imageAlt || '', a?.references || ''].join('\n---\n');
  return 'sha256:' + crypto.createHash('sha256').update(norm, 'utf8').digest('hex');
}
async function readJson(p, fallback) { try { return JSON.parse(await fs.readFile(p, 'utf8')); } catch { return fallback; } }
async function writeJson(p, obj) { await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, JSON.stringify(obj, null, 2) + '\n'); }
async function fetchData() {
  if (fixture) return JSON.parse(await fs.readFile(path.resolve(root, fixture), 'utf8'));
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/archive_read_public`, { method: 'POST', headers: { apikey: SUPABASE_PUBLISHABLE_KEY, 'Content-Type': 'application/json' }, body: '{}' });
  if (!res.ok) throw new Error(`archive_read_public failed: ${res.status}`);
  return res.json();
}

async function main() {
  if (!lang || !file) throw new Error('usage: i18n-import.mjs --lang <code> --file <translation.json>');
  const t = JSON.parse(await fs.readFile(path.resolve(root, file), 'utf8'));
  const v = validateTranslation(t);
  if (!v.ok) throw new Error(`invalid translation file: ${v.errors.join('; ')}`);
  const raw = await fetchData();
  const data = raw?.data || raw || {};
  const src = (data.articles || []).find(a => a.slug === t.slug);
  if (!src) throw new Error(`source article not found: ${t.slug}`);
  const hash = sourceHashOf(src);
  const dir = path.join(i18nDir, 'translations', lang);
  const versionFilePath = path.join(dir, `${t.slug}.json`);
  const vf = await readJson(versionFilePath, { article_id: src.id, slug: t.slug, lang, versions: [] });
  const version_no = (vf.versions.reduce((m, x) => Math.max(m, x.version_no || 0), 0) || 0) + 1;
  vf.versions.push({
    version_no,
    title: t.title, subtitle: t.subtitle || '', body: t.body,
    meta_description: t.meta_description || '', seo_title: t.seo_title || null,
    image_alt: t.image_alt || '', image_caption: t.image_caption || '',
    references: t.references || null,
    source_hash: hash, source_updated_at: src.updatedAt || null,
    translation_method: t.translation_method || 'ai',
    model_name: t.model_name || 'unknown',
    notes: t.notes || '',
    created_at: new Date().toISOString(), published_at: null
  });
  await writeJson(versionFilePath, vf);
  const indexPath = path.join(dir, '_index.json');
  const index = await readJson(indexPath, {});
  const prev = index[t.slug] || { article_id: src.id, slug: t.slug, status: 'not_started', current_version: null, published_version: null, quality_checked_by: null, quality_checked_at: null, published_at: null };
  const wasPublished = prev.status === 'published';
  index[t.slug] = {
    ...prev,
    status: wasPublished ? 'published' : 'draft',
    current_version: version_no,
    source_hash: prev.published_version ? prev.source_hash : hash,
    current_source_hash: hash,
    quality_checked_by: wasPublished ? prev.quality_checked_by : null,
    quality_checked_at: wasPublished ? prev.quality_checked_at : null,
    updated_at: new Date().toISOString()
  };
  await writeJson(indexPath, index);
  await fs.appendFile(path.join(i18nDir, 'jobs.jsonl'), JSON.stringify({ at: new Date().toISOString(), type: 'import', lang, slug: t.slug, version_no, source_hash: hash, model_name: t.model_name || 'unknown', status: 'succeeded' }) + '\n');
  console.log(`imported: ${lang}/${t.slug} version ${version_no} (status: ${index[t.slug].status}${wasPublished ? ', published version unchanged' : ''})`);
}

main().catch(err => { console.error(err.message || err); process.exit(1); });
