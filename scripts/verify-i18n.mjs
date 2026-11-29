// THE MEN'S ARCHIVE 多言語基盤: ビルド結果の自動検証。
// 設計資料04 第11章の検証項目を、生成済みツリーに対して機械的に確認する。
//
// 使い方:
//   node scripts/verify-i18n.mjs --out <dir> [--fixture <snapshot.json>] [--i18n-dir <dir>]
//
// 検証内容:
//   1. 公開中（published）の翻訳だけがページとして存在し、それ以外は存在しない
//   2. 未公開の翻訳がサイトマップ・hreflang・内部リンクに現れていない
//   3. hreflang の参照先がすべて実在し、相互参照（双方向・自己参照）が閉じている
//   4. 全記事ページの canonical が自ページのURLと一致する
//   5. サイトマップ（索引・言語別）の URL がすべて実在するファイルに対応する
//   6. robots.txt が言語パスを拒否していない
//   7. キルスイッチ対象（blocked_articles）の記事が全言語で生成されていない
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const outDir = path.resolve(root, opt('--out') || 'site');
const i18nDir = path.resolve(root, opt('--i18n-dir') || 'i18n');
const fixture = opt('--fixture');
const SITE_URL = (process.env.SITE_URL || 'https://themensarchive.com').replace(/\/$/, '');
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://vgyefpswvnkzhciudium.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_u8lrye0It1b3CuutwEPN8w_uigAGHnD';

let failures = 0, checks = 0;
function check(ok, label, detail = '') {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
}
async function readJson(p, fallback) { try { return JSON.parse(await fs.readFile(p, 'utf8')); } catch { return fallback; } }
async function exists(p) { try { await fs.access(p); return true; } catch { return false; } }
async function walk(dir, base = dir) {
  const out = [];
  let entries = [];
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...await walk(p, base));
    else out.push(path.relative(base, p));
  }
  return out;
}
const urlToFile = url => {
  const rel = url.replace(SITE_URL, '').replace(/^\/+|\/+$/g, '');
  return rel ? path.join(outDir, rel, 'index.html') : path.join(outDir, 'index.html');
};

async function fetchData() {
  if (fixture) return JSON.parse(await fs.readFile(path.resolve(root, fixture), 'utf8'));
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/archive_read_public`, { method: 'POST', headers: { apikey: SUPABASE_PUBLISHABLE_KEY, 'Content-Type': 'application/json' }, body: '{}' });
  if (!res.ok) throw new Error(`archive_read_public failed: ${res.status}`);
  return res.json();
}

async function main() {
  const languages = await readJson(path.join(i18nDir, 'languages.json'), []);
  const control = await readJson(path.join(i18nDir, 'control.json'), { blocked_articles: [] });
  const blocked = new Set(control.blocked_articles || []);
  const raw = await fetchData();
  const data = raw?.data || raw || {};
  const sourcePublished = (data.articles || []).filter(a => a?.published === true || a?.status === 'published').map(a => a.slug).filter(s => !blocked.has(s));
  const files = await walk(outDir);
  const htmlFiles = files.filter(f => f.endsWith('.html'));
  const htmlByUrl = new Map();
  for (const f of htmlFiles) {
    const rel = path.dirname(f);
    const url = SITE_URL + (rel === '.' ? '/' : `/${rel.replace(/\\/g, '/')}/`);
    htmlByUrl.set(url, f);
  }
  const allHtml = new Map();
  for (const [url, f] of htmlByUrl) allHtml.set(url, await fs.readFile(path.join(outDir, f), 'utf8'));

  const activeLangs = languages.filter(l => l.status === 'active');
  const sourceDef = languages.find(l => l.isSource) || { code: 'ja', prefix: '' };

  // 1+2: 翻訳の公開状態とページ存在の一致、未公開の漏れ
  for (const def of activeLangs.filter(l => !l.isSource)) {
    const index = await readJson(path.join(i18nDir, 'translations', def.code, '_index.json'), {});
    for (const [slug, entry] of Object.entries(index)) {
      const pageFile = path.join(outDir, def.prefix, 'articles', slug, 'index.html');
      if (entry.status === 'published') {
        check(await exists(pageFile), `[${def.code}] published translation has a page: ${slug}`);
      } else {
        check(!(await exists(pageFile)), `[${def.code}] non-published (${entry.status}) translation has NO page: ${slug}`);
        const needle = `/${def.prefix}/articles/${slug}/`;
        const leaks = [];
        for (const [url, html] of allHtml) if (html.includes(needle)) leaks.push(url);
        check(leaks.length === 0, `[${def.code}] non-published translation appears nowhere (sitemap/hreflang/links): ${slug}`, leaks.join(', '));
      }
    }
  }

  // 3+4: hreflang の相互参照と canonical（記事ページ）
  const articlePages = [...allHtml.keys()].filter(u => u.includes('/articles/'));
  let hreflangChecked = 0, canonicalBad = [];
  const altSets = new Map();
  for (const url of articlePages) {
    const html = allHtml.get(url);
    const alts = [...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/g)].map(m => ({ lang: m[1], url: m[2] }));
    altSets.set(url, alts);
    const canon = html.match(/<link rel="canonical" href="([^"]+)">/)?.[1];
    if (canon !== url) canonicalBad.push(`${url} -> ${canon}`);
  }
  for (const [url, alts] of altSets) {
    for (const a of alts) {
      if (a.lang === 'x-default') continue;
      hreflangChecked++;
      if (!allHtml.has(a.url)) { check(false, `hreflang target exists: ${url} -> ${a.url}`); continue; }
      const back = (altSets.get(a.url) || []).some(b => b.url === url);
      if (!back) check(false, `hreflang reciprocity: ${a.url} points back to ${url}`);
    }
    if (alts.length) {
      const self = alts.some(a => a.url === url);
      if (!self) check(false, `hreflang self-reference: ${url}`);
    }
  }
  check(true, `hreflang targets exist and reciprocate (${hreflangChecked} links checked across ${articlePages.length} article pages)`);
  check(canonicalBad.length === 0, 'canonical is self-referential on all article pages', canonicalBad.join(', '));

  // 5: サイトマップ
  const sitemapMain = await fs.readFile(path.join(outDir, 'sitemap.xml'), 'utf8').catch(() => '');
  const isIndex = sitemapMain.includes('<sitemapindex');
  const sitemapFiles = isIndex
    ? [...sitemapMain.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1].replace(SITE_URL + '/', ''))
    : ['sitemap.xml'];
  let smUrls = 0, smBad = [];
  for (const sf of sitemapFiles) {
    const xml = await fs.readFile(path.join(outDir, sf), 'utf8').catch(() => null);
    if (xml === null) { check(false, `sitemap listed in index exists: ${sf}`); continue; }
    for (const m of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
      smUrls++;
      if (!(await exists(urlToFile(m[1])))) smBad.push(m[1]);
    }
  }
  check(smBad.length === 0, `all sitemap URLs resolve to generated files (${smUrls} URLs)`, smBad.join(', '));

  // 6: robots
  const robots = await fs.readFile(path.join(outDir, 'robots.txt'), 'utf8').catch(() => '');
  const blockedPrefixes = activeLangs.filter(l => l.prefix).filter(l => new RegExp(`Disallow:\\s*/${l.prefix}(/|\\s|$)`).test(robots));
  check(blockedPrefixes.length === 0, 'robots.txt does not block any language prefix');

  // 7: キルスイッチ
  for (const slug of blocked) {
    const found = files.filter(f => f.includes(`articles/${slug}/`));
    check(found.length === 0, `blocked article is absent in all languages: ${slug}`, found.join(', '));
  }

  // 参考: 正本の公開記事がすべて生成されているか
  const missingSource = sourcePublished.filter(s => !htmlByUrl.has(`${SITE_URL}/articles/${s}/`));
  check(missingSource.length === 0, `all ${sourcePublished.length} published source articles are generated`, missingSource.join(', '));

  console.log(`\n${checks - failures}/${checks} checks passed${failures ? ` — ${failures} FAILED` : ''}`);
  process.exit(failures ? 1 : 0);
}

main().catch(err => { console.error(err); process.exit(1); });
