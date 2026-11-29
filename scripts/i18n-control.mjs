// THE MEN'S ARCHIVE 多言語基盤: 緊急公開停止（キルスイッチ）等の制御CLI。
//
// 使い方:
//   node scripts/i18n-control.mjs list
//   node scripts/i18n-control.mjs suspend-article <slug> --lang <code>   記事×言語を公開停止
//   node scripts/i18n-control.mjs suspend-article <slug> --all           全言語の翻訳を公開停止
//   node scripts/i18n-control.mjs suspend-article <slug> --all --include-source
//        原文に重大な問題がある場合: 正本（日本語）も含め全言語版を生成対象から外す
//   node scripts/i18n-control.mjs resume-article <slug> [--lang <code>|--all]
//   node scripts/i18n-control.mjs suspend-language <code>                言語全体を停止
//   node scripts/i18n-control.mjs resume-language <code>
//
// 状態は i18n/translations/<lang>/_index.json、i18n/languages.json、
// i18n/control.json を書き換えることで切り替える。ビルドは次回実行時に
// その状態を反映する（公開停止にしたページは生成されず、hreflang・
// サイトマップ・内部リンクからも自動的に外れる）。
// すべての操作は i18n/control-log.jsonl に記録される。
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const args = process.argv.slice(2);
const i18nDirIndex = args.indexOf('--i18n-dir');
const i18nDir = i18nDirIndex >= 0 ? path.resolve(root, args[i18nDirIndex + 1]) : path.join(root, 'i18n');
const positional = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--i18n-dir' && args[i - 1] !== '--lang');
const [command, target] = positional;
const langOpt = (() => { const i = args.indexOf('--lang'); return i >= 0 ? args[i + 1] : null; })();
const all = args.includes('--all');
const includeSource = args.includes('--include-source');
const now = () => new Date().toISOString();

async function readJson(p, fallback) { try { return JSON.parse(await fs.readFile(p, 'utf8')); } catch { return fallback; } }
async function writeJson(p, obj) { await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, JSON.stringify(obj, null, 2) + '\n'); }
async function log(record) { await fs.appendFile(path.join(i18nDir, 'control-log.jsonl'), JSON.stringify({ at: now(), ...record }) + '\n'); }

async function languageDirs() {
  const dir = path.join(i18nDir, 'translations');
  try { return (await fs.readdir(dir, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name); } catch { return []; }
}

async function suspendEntry(lang, slug, reason) {
  const p = path.join(i18nDir, 'translations', lang, '_index.json');
  const index = await readJson(p, {});
  const entry = index[slug];
  if (!entry) return false;
  if (entry.status !== 'suspended') {
    entry.previous_status = entry.status;
    entry.status = 'suspended';
    entry.updated_at = now();
    if (reason) entry.suspend_reason = reason;
    index[slug] = entry;
    await writeJson(p, index);
  }
  return true;
}

async function resumeEntry(lang, slug) {
  const p = path.join(i18nDir, 'translations', lang, '_index.json');
  const index = await readJson(p, {});
  const entry = index[slug];
  if (!entry || entry.status !== 'suspended') return false;
  entry.status = entry.previous_status || 'draft'; // 復旧先が不明な場合は安全側（未公開の draft）に戻す
  entry.previous_status = null;
  delete entry.suspend_reason;
  entry.updated_at = now();
  index[slug] = entry;
  await writeJson(p, index);
  return true;
}

async function main() {
  if (!command || command === 'list') {
    const languages = await readJson(path.join(i18nDir, 'languages.json'), []);
    const control = await readJson(path.join(i18nDir, 'control.json'), {});
    console.log('Languages:');
    for (const l of languages) console.log(`  ${l.code}${l.isSource ? ' (source)' : ''}: status=${l.status}, prefix=${l.prefix || '(none)'}`);
    console.log(`Blocked articles (all languages incl. source): ${(control.blocked_articles || []).join(', ') || '(none)'}`);
    for (const lang of await languageDirs()) {
      const index = await readJson(path.join(i18nDir, 'translations', lang, '_index.json'), {});
      console.log(`Translations [${lang}]:`);
      for (const [slug, e] of Object.entries(index)) console.log(`  ${slug}: ${e.status} (current_version=${e.current_version ?? '-'}, published_version=${e.published_version ?? '-'})`);
    }
    return;
  }

  if (command === 'suspend-article' || command === 'resume-article') {
    if (!target) throw new Error('slug is required');
    const suspend = command === 'suspend-article';
    const langs = all ? await languageDirs() : [langOpt].filter(Boolean);
    if (!langs.length) throw new Error('specify --lang <code> or --all');
    let changed = 0;
    for (const lang of langs) {
      const ok = suspend ? await suspendEntry(lang, target) : await resumeEntry(lang, target);
      if (ok) changed++;
    }
    if (all) {
      const control = await readJson(path.join(i18nDir, 'control.json'), { blocked_articles: [] });
      const set = new Set(control.blocked_articles || []);
      if (suspend && includeSource) set.add(target);
      if (!suspend) set.delete(target);
      control.blocked_articles = [...set];
      await writeJson(path.join(i18nDir, 'control.json'), control);
    }
    await log({ action: command, slug: target, langs, include_source: includeSource, changed });
    console.log(`${command}: slug=${target} langs=${langs.join(',')} changed=${changed}${suspend && includeSource ? ' (source blocked)' : ''}. Run a build to apply.`);
    return;
  }

  if (command === 'suspend-language' || command === 'resume-language') {
    if (!target) throw new Error('language code is required');
    const p = path.join(i18nDir, 'languages.json');
    const languages = await readJson(p, []);
    const def = languages.find(l => l.code === target);
    if (!def) throw new Error(`language not found: ${target}`);
    if (def.isSource) throw new Error('the source language cannot be suspended with this command');
    if (command === 'suspend-language') { if (def.status !== 'suspended') { def._previous_status = def.status; def.status = 'suspended'; } }
    else { def.status = def._previous_status || 'active'; delete def._previous_status; }
    await writeJson(p, languages);
    await log({ action: command, lang: target });
    console.log(`${command}: ${target} -> status=${def.status}. Run a build to apply.`);
    return;
  }

  throw new Error(`unknown command: ${command}`);
}

main().catch(err => { console.error(err.message || err); process.exit(1); });
