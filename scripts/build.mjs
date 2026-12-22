import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const source = path.join(root, 'source');
const args = process.argv.slice(2);
const fixtureIndex = args.indexOf('--fixture');
const fixture = fixtureIndex >= 0 ? args[fixtureIndex + 1] : null;
const outIndex = args.indexOf('--out');
const out = outIndex >= 0 ? path.resolve(root, args[outIndex + 1]) : path.join(root, 'site');
const i18nDirIndex = args.indexOf('--i18n-dir');
const i18nDir = i18nDirIndex >= 0 ? path.resolve(root, args[i18nDirIndex + 1]) : path.join(root, 'i18n');

const SITE_URL = (process.env.SITE_URL || 'https://themensarchive.com').replace(/\/$/, '');

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://vgyefpswvnkzhciudium.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_u8lrye0It1b3CuutwEPN8w_uigAGHnD';
const PAGE_SIZE = 24;

const esc = (v='') => String(v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const attr = esc;
const slugify = (v='') => String(v).normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').replace(/-+/g,'-') || 'archive';
const jsonScript = obj => `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g,'\\u003c').replace(/>/g,'\\u003e').replace(/&/g,'\\u0026')}</script>`;
const abs = p => /^https?:\/\//i.test(p||'') ? p : p ? `${SUPABASE_URL}/storage/v1/object/public/archive-media/${encodeURIComponent(p).replace(/%2F/g,'/')}` : '';

// 画像配信最適化（2026-12-20）: 公開画像は事前生成したWebP（images/）を
// Cloudflare Pagesから配信し、Supabase egressを公開アクセスから切り離す。
// マニフェストにない画像（新規追加直後など）は従来のSupabase URLへ
// フォールバックするため表示は壊れない。原本はSupabaseに保持する。
const imageManifest = (() => {
  try {
    const list = JSON.parse(fsSync.readFileSync(path.join(root, 'images', 'image-manifest.json'), 'utf8'));
    const map = new Map();
    for (const e of list) map.set(e.name.replace(/\.[^.]+$/, ''), e);
    return map;
  } catch { return new Map(); }
})();
const imgEntry = p => {
  if (!p) return null;
  const name = String(p).split('/').pop().split('?')[0];
  return imageManifest.get(name.replace(/\.[^.]+$/, '')) || null;
};
const imgAbs = p => { const e = imgEntry(p); return e ? SITE_URL + e.large.path : abs(p); };
const imgTag = (p, alt, variant, extra) => {
  const e = imgEntry(p);
  if (!e) return `<img src="${attr(abs(p))}" alt="${attr(alt)}" ${extra}>`;
  const main = variant === 'thumb' ? e.thumb : e.large;
  const sizes = variant === 'thumb' ? '(max-width: 720px) 100vw, 800px' : '(max-width: 720px) 100vw, 1200px';
  return `<img src="${attr(main.path)}" srcset="${attr(e.thumb.path)} ${e.thumb.width}w, ${attr(e.large.path)} ${e.large.width}w" sizes="${sizes}" width="${main.width}" height="${main.height}" alt="${attr(alt)}" ${extra}>`;
};
const iso = v => { const d = new Date(v || ''); return Number.isNaN(d.getTime()) ? '' : d.toISOString(); };
const dateLabel = (v, locale='ja-JP') => { const d = new Date(v || ''); return Number.isNaN(d.getTime()) ? '' : new Intl.DateTimeFormat(locale,{dateStyle:'long',timeZone:'Asia/Tokyo'}).format(d); };
const isPublished = a => a?.published === true || a?.status === 'published';
const articleTitle = a => a?.title || a?.name || '無題';
const articleBody = a => a?.body || a?.content || '';
// 説明文（メタディスクリプション等）は切り捨てない（2026-11-29 国際SEO P0修正）。
// 旧実装の末尾の slice(0,180) が、180字を超える英語メタを文の途中（単語の途中を含む）で
// 切っていた（日・仏・伊・韓は全本180字以内のため無症状だった）。長さの管理は文面側
// （翻訳ストア／正本データ）で行い、上限超過はビルド時の警告で知らせる（記事生成時）。
const desc = a => (a?.description || a?.excerpt || articleBody(a).replace(/[#*_>`\n]/g,' ').replace(/\s+/g,' ').trim());

// ---------------------------------------------------------------------------
// 多言語基盤（Phase 1）
// 言語は i18n/languages.json のデータで管理する。日本語（正本）の文言は
// JA_UI の既定値＝現行サイトの文字列そのものであり、翻訳が1件も公開されて
// いない状態では生成物は現行と完全一致する。
// 翻訳データは i18n/translations/<lang>/ に正本とは分離して置く。
// ステータスが "published" の翻訳だけがページ生成・サイトマップ・hreflang・
// 内部リンクの対象になる。それ以外は一切生成されない。
// ---------------------------------------------------------------------------

const JA_UI = {
  skipToContent: '本文へ',
  logoTagline: '服は、時代を語る。',
  searchPlaceholder: 'キーワードで検索',
  searchAriaLabel: '記事を検索',
  breadcrumbLabel: 'パンくず',
  home: {
    title: 'THE MEN’S ARCHIVE | 服を読む。時代を知る。',
    description: '王室からストリートまで。服飾史、音楽、文化、デザインを横断するメンズファッション・アーカイブ。',
    heroTitle: null, // null の場合は設定データ（data.hero）を使う
    heroText: null,
    exploreHeading: '文化から探す。',
    exploreIntro: '王室のドレスコードから、仕立て、音楽、ヴィンテージ、モード、ストリートまで。',
    latestHeading: '新着記事。',
    filterEmpty: '条件に合う記事はありません。',
    visionHeading: '服を読む。<br>時代を知る。<br>スタイルを受け継ぐ。',
    visionText1: '英国王室のクラシック、イタリアの仕立て、アメリカのアイビー・ワーク・サーフ、日本のモードとストリート。服は、それぞれの時代と場所の価値観を映します。',
    visionText2: 'THE MEN’S ARCHIVEは、世界のメンズファッションを歴史・音楽・文化・技術と結びながら読み解く独立した編集アーカイブです。'
  },
  collection: {
    archiveTitle: '全記事 | THE MEN’S ARCHIVE',
    archiveHeading: '記事を探す。',
    archiveDescription: 'THE MEN’S ARCHIVEの公開記事一覧。メンズファッションの歴史・文化・音楽・技術を横断して探せます。',
    archiveIntro: '公開中の記事を新しい順に掲載しています。',
    topicDescription: 'THE MEN’S ARCHIVEの「{topic}」関連記事一覧。',
    topicIntro: '{topic}に関する公開記事をまとめています。',
    eraDescription: 'THE MEN’S ARCHIVEの{era}関連記事一覧。',
    eraIntro: '{era}のメンズファッションと文化に関する公開記事をまとめています。',
    empty: '公開記事はまだありません。',
    pageSuffix: ' | {page}ページ目',
    paginationLabel: 'ページ送り'
  },
  article: {
    referencesHeading: '参考文献・出典',
    publishedLabel: '公開',
    updatedLabel: '更新'
  }
};


// ---------------------------------------------------------------------------
// 運営主体・ブランド基盤（2026-12-22 テツヤ正式決定）
// 運営主体は株式会社かたおか。THE MEN'S ARCHIVEは独立した専門文化メディア
// として、世界のメンズファッション・服飾史・文化の研究・記録・発信を行う。
// WABISUKEの商品宣伝や経営情報は掲載しない。住所は京都市までとし、
// 詳細住所・電話番号は公開しない。sameAsは公式確認済みInstagramのみ。
// ---------------------------------------------------------------------------
const OFFICIAL_INSTAGRAM = 'https://www.instagram.com/themensarchive.jp/';
const ABOUT_CONTENT = {
  ja: {
    title: 'About | THE MEN’S ARCHIVE',
    heading: 'THE MEN’S ARCHIVEについて',
    description: 'THE MEN’S ARCHIVEは、京都の株式会社かたおかが運営する、世界のメンズファッションの歴史と文化を記録する独立した文化アーカイブです。',
    slogan: '服を読む。時代を知る。',
    footerOperator: '運営：株式会社かたおか（京都）',
    sections: [
      ['THE MEN’S ARCHIVEとは', 'THE MEN’S ARCHIVEは、京都の株式会社かたおかが運営する、世界のメンズファッションの歴史と文化を記録する独立した文化アーカイブです。公式サイトは themensarchive.com、公式Instagramは @themensarchive.jp です。'],
      ['活動目的', '王室のドレスコードから仕立て、音楽、ヴィンテージ、モード、ストリートまで。服を通じて、時代と場所の価値観を読み解き、記録し、次へ受け継ぐこと。標語は「服を読む。時代を知る。」です。'],
      ['編集方針', '歴史・文化・音楽・技術を横断して記事を編み、出典を示し、事実と解釈を分けて書きます。日本語を正本とし、英語・フランス語・イタリア語・韓国語へ翻訳して世界へ届けます。'],
      ['沿革', '2026年9月27日に最初の記事を公開し、制作を開始しました。同年10月13日に公式ドメイン themensarchive.com を登録し、公式Instagramを開始しました。以後、5言語で記事を公開しています。'],
      ['運営', '株式会社かたおか（京都市）']
    ]
  },
  en: {
    title: 'About | THE MEN’S ARCHIVE',
    heading: 'About THE MEN’S ARCHIVE',
    description: 'THE MEN’S ARCHIVE is an independent cultural archive of men’s fashion history and culture, operated by Kataoka Co., Ltd. in Kyoto, Japan.',
    slogan: 'Read the clothes. Know the era.',
    footerOperator: 'Operated by Kataoka Co., Ltd., Kyoto',
    sections: [
      ['What THE MEN’S ARCHIVE is', 'THE MEN’S ARCHIVE is an independent cultural archive of men’s fashion history and culture, operated by Kataoka Co., Ltd. in Kyoto, Japan. Official website: themensarchive.com. Official Instagram: @themensarchive.jp.'],
      ['Purpose', 'From royal dress codes to tailoring, music, vintage, designer fashion and street culture: to read the values of each era and place through clothing, record them, and pass them on. Our motto is “Read the clothes. Know the era.”'],
      ['Editorial policy', 'We write across history, culture, music and craft, cite our sources, and distinguish fact from interpretation. Japanese is the master text; articles are translated into English, French, Italian and Korean for readers worldwide.'],
      ['History', 'The first article was published on 27 September 2026. The official domain themensarchive.com was registered and the official Instagram account launched on 13 October 2026. Articles are now published in five languages.'],
      ['Operator', 'Kataoka Co., Ltd., Kyoto, Japan']
    ]
  },
  fr: {
    title: 'À propos | THE MEN’S ARCHIVE',
    heading: 'À propos de THE MEN’S ARCHIVE',
    description: 'THE MEN’S ARCHIVE est une archive culturelle indépendante de l’histoire et de la culture de la mode masculine, exploitée par Kataoka Co., Ltd. à Kyoto, au Japon.',
    slogan: 'Lire le vêtement. Connaître l’époque.',
    footerOperator: 'Exploité par Kataoka Co., Ltd., Kyoto',
    sections: [
      ['Présentation', 'THE MEN’S ARCHIVE est une archive culturelle indépendante de l’histoire et de la culture de la mode masculine, exploitée par Kataoka Co., Ltd. à Kyoto, au Japon. Site officiel : themensarchive.com. Instagram officiel : @themensarchive.jp.'],
      ['Objet', 'Des codes vestimentaires royaux à la coupe, à la musique, au vintage, à la mode et à la culture street : lire, à travers le vêtement, les valeurs de chaque époque et de chaque lieu, les enregistrer et les transmettre. Notre devise : « Lire le vêtement. Connaître l’époque. »'],
      ['Politique éditoriale', 'Nous écrivons à la croisée de l’histoire, de la culture, de la musique et des savoir-faire, en citant nos sources et en distinguant les faits de l’interprétation. Le japonais est le texte de référence ; les articles sont traduits en anglais, français, italien et coréen.'],
      ['Historique', 'Le premier article a été publié le 27 septembre 2026. Le domaine officiel themensarchive.com a été enregistré et le compte Instagram officiel lancé le 13 octobre 2026. Les articles paraissent désormais en cinq langues.'],
      ['Exploitant', 'Kataoka Co., Ltd., Kyoto, Japon']
    ]
  },
  it: {
    title: 'Chi siamo | THE MEN’S ARCHIVE',
    heading: 'Chi è THE MEN’S ARCHIVE',
    description: 'THE MEN’S ARCHIVE è un archivio culturale indipendente di storia e cultura della moda maschile, gestito da Kataoka Co., Ltd. a Kyoto, in Giappone.',
    slogan: 'Leggere gli abiti. Conoscere l’epoca.',
    footerOperator: 'Gestito da Kataoka Co., Ltd., Kyoto',
    sections: [
      ['Presentazione', 'THE MEN’S ARCHIVE è un archivio culturale indipendente di storia e cultura della moda maschile, gestito da Kataoka Co., Ltd. a Kyoto, in Giappone. Sito ufficiale: themensarchive.com. Instagram ufficiale: @themensarchive.jp.'],
      ['Scopo', 'Dai codici di abbigliamento reali alla sartoria, alla musica, al vintage, alla moda e alla cultura street: leggere attraverso gli abiti i valori di ogni epoca e luogo, registrarli e trasmetterli. Il nostro motto: «Leggere gli abiti. Conoscere l’epoca.»'],
      ['Linea editoriale', 'Scriviamo all’incrocio di storia, cultura, musica e artigianato, citando le fonti e distinguendo i fatti dall’interpretazione. Il giapponese è il testo principale; gli articoli sono tradotti in inglese, francese, italiano e coreano.'],
      ['Storia', 'Il primo articolo è stato pubblicato il 27 settembre 2026. Il dominio ufficiale themensarchive.com è stato registrato e l’account Instagram ufficiale lanciato il 13 ottobre 2026. Gli articoli sono ora pubblicati in cinque lingue.'],
      ['Gestore', 'Kataoka Co., Ltd., Kyoto, Giappone']
    ]
  },
  ko: {
    title: '소개 | THE MEN’S ARCHIVE',
    heading: 'THE MEN’S ARCHIVE 소개',
    description: 'THE MEN’S ARCHIVE는 일본 교토의 가타오카 주식회사(Kataoka Co., Ltd.)가 운영하는, 세계 남성 패션의 역사와 문화를 기록하는 독립 문화 아카이브입니다.',
    slogan: '옷을 읽는다. 시대를 안다.',
    footerOperator: '운영: 가타오카 주식회사(교토)',
    sections: [
      ['THE MEN’S ARCHIVE란', 'THE MEN’S ARCHIVE는 일본 교토의 가타오카 주식회사(Kataoka Co., Ltd.)가 운영하는, 세계 남성 패션의 역사와 문화를 기록하는 독립 문화 아카이브입니다. 공식 사이트는 themensarchive.com, 공식 인스타그램은 @themensarchive.jp 입니다.'],
      ['활동 목적', '왕실의 드레스 코드부터 테일러링, 음악, 빈티지, 패션, 스트리트 문화까지. 옷을 통해 시대와 장소의 가치관을 읽고 기록하여 다음 세대로 전하는 것입니다. 표어는 「옷을 읽는다. 시대를 안다.」입니다.'],
      ['편집 방침', '역사·문화·음악·기술을 넘나들며 기사를 쓰고, 출처를 밝히며, 사실과 해석을 구분합니다. 일본어를 원본으로 하여 영어·프랑스어·이탈리아어·한국어로 번역해 세계에 전합니다.'],
      ['연혁', '2026년 9월 27일에 첫 기사를 공개하며 제작을 시작했습니다. 같은 해 10월 13일에 공식 도메인 themensarchive.com을 등록하고 공식 인스타그램을 시작했습니다. 이후 5개 언어로 기사를 발행하고 있습니다.'],
      ['운영', '가타오카 주식회사(Kataoka Co., Ltd.), 일본 교토시']
    ]
  }
};
const aboutContentOf = view => ABOUT_CONTENT[view.code] || ABOUT_CONTENT.ja;
// Organization / WebSite ノード（全ページ共通・@id は現行維持）。
// 運営主体・発行主体・公式URL・公式SNSを統一し、主体識別を強める。
function organizationNode(view) {
  const c = aboutContentOf(view);
  return {
    '@type': 'Organization', '@id': SITE_URL + '/#organization',
    name: 'THE MEN’S ARCHIVE', alternateName: ['メンズアーカイブ'],
    legalName: '株式会社かたおか', url: SITE_URL + '/',
    description: c.description, slogan: c.slogan,
    address: { '@type': 'PostalAddress', addressLocality: '京都市', addressCountry: 'JP' },
    sameAs: [OFFICIAL_INSTAGRAM]
  };
}
function websiteNode(view) {
  const c = aboutContentOf(view);
  return {
    '@type': 'WebSite', '@id': SITE_URL + '/#website', url: SITE_URL + '/',
    name: 'THE MEN’S ARCHIVE', alternateName: ['メンズアーカイブ'],
    description: c.description, inLanguage: view.hreflang,
    publisher: { '@id': SITE_URL + '/#organization' }
  };
}

const warnings = [];
async function readJsonIfExists(p) {
  try { return JSON.parse(await fs.readFile(p, 'utf8')); } catch { return null; }
}

async function loadI18n() {
  const languages = await readJsonIfExists(path.join(i18nDir, 'languages.json'));
  const uiStrings = await readJsonIfExists(path.join(i18nDir, 'ui-strings.json')) || {};
  const control = await readJsonIfExists(path.join(i18nDir, 'control.json')) || {};
  return {
    languages: Array.isArray(languages) ? languages : [],
    uiStrings,
    blocked: new Set(Array.isArray(control.blocked_articles) ? control.blocked_articles : [])
  };
}

function makeView(langDef, uiStrings) {
  const isSource = !!langDef.isSource;
  const ui = isSource ? JA_UI : (uiStrings[langDef.code] || {});
  return {
    lang: langDef,
    code: langDef.code,
    hreflang: langDef.hreflang || langDef.code,
    ogLocale: langDef.ogLocale || '',
    prefix: langDef.prefix || '',
    isSource,
    dateLocale: langDef.dateLocale || 'ja-JP',
    ui: {
      skipToContent: ui.skipToContent ?? JA_UI.skipToContent,
      logoTagline: ui.logoTagline ?? JA_UI.logoTagline,
      searchPlaceholder: ui.searchPlaceholder ?? JA_UI.searchPlaceholder,
      searchAriaLabel: ui.searchAriaLabel ?? JA_UI.searchAriaLabel,
      breadcrumbLabel: ui.breadcrumbLabel ?? JA_UI.breadcrumbLabel,
      home: { ...JA_UI.home, ...(ui.home || {}) },
      collection: { ...JA_UI.collection, ...(ui.collection || {}) },
      article: { ...JA_UI.article, ...(ui.article || {}) }
    }
  };
}

const prefixPath = (view, p) => view.prefix ? `/${view.prefix}${p}` : p;
const absUrl = (view, p) => `${SITE_URL}${prefixPath(view, p)}`;

// 原文ハッシュ（設計資料05/06）: 翻訳対象フィールドを正規化して SHA-256。
// 翻訳側の source_hash と比較し、原文更新の検知（要更新の判定）に使う。
function sourceHashOf(a) {
  const norm = [a?.title || '', a?.subtitle || '', articleBody(a), a?.description || '', (a?.tags || []).join(','), a?.imageAlt || '', a?.references || ''].join('\n---\n');
  return 'sha256:' + crypto.createHash('sha256').update(norm, 'utf8').digest('hex');
}

// 翻訳ストア（i18n/translations/<lang>/_index.json + <slug>.json）を読み、
// 公開中（status === 'published' かつ published_version が存在）の版だけを返す。
async function loadTranslationStore(langCode) {
  const dir = path.join(i18nDir, 'translations', langCode);
  const index = await readJsonIfExists(path.join(dir, '_index.json')) || {};
  const published = new Map();
  for (const [slug, entry] of Object.entries(index)) {
    if (!entry || entry.status !== 'published' || !entry.published_version) continue;
    const vf = await readJsonIfExists(path.join(dir, `${slug}.json`));
    const version = (vf?.versions || []).find(v => v.version_no === entry.published_version);
    if (!version) { warnings.push(`[i18n] ${langCode}/${slug}: status is published but version ${entry.published_version} was not found. Skipped.`); continue; }
    published.set(slug, { entry, version });
  }
  return { index, published };
}

function localizeArticle(a, { entry, version }) {
  return {
    ...a,
    title: version.title ?? a.title,
    subtitle: version.subtitle ?? '',
    description: version.meta_description ?? a.description,
    body: version.body ?? '',
    imageAlt: version.image_alt ?? '',
    imageCaption: version.image_caption ?? '',
    references: version.references ?? a.references,
    publishedAt: a.publishedAt,
    updatedAt: version.published_at || version.created_at || a.updatedAt,
    _translation: { entry, version }
  };
}

// hreflang ブロック。言語版が1つだけのときは空文字（現行出力と同一にするため）。
function hreflangLinks(alts, sourceUrl) {
  if (!alts || alts.length < 2) return '';
  const lines = alts.map(a => `\n  <link rel="alternate" hreflang="${attr(a.hreflang)}" href="${attr(a.url)}">`).join('');
  return lines + `\n  <link rel="alternate" hreflang="x-default" href="${attr(sourceUrl)}">`;
}

function ogLocaleTags(view, allViews) {
  if (view.isSource) return ''; // 正本は現行どおり og:locale を出さない（現行出力との同一性を優先）
  let s = `\n  <meta property="og:locale" content="${attr(view.ogLocale)}">`;
  for (const v of allViews) if (v.code !== view.code && v.ogLocale) s += `\n  <meta property="og:locale:alternate" content="${attr(v.ogLocale)}">`;
  return s;
}

// 言語切替（ドロップダウン形式）。表示名は languages.json の nativeName（自国語表記）を
// データとして持つため、言語の追加はデータ側だけで完結する。alts は「そのページが
// 実在する言語」だけを含む（呼び出し側で生成済み）ため、未公開ページへは誘導しない。
// 開閉は <details>/<summary> の標準挙動で JavaScript なしでも動作し、下の小さな
// スクリプトは「外側クリックで閉じる」「Escで閉じてフォーカスを戻す」
// 「aria-expanded の同期」「パネルが画面左端からはみ出す場合の反転」だけを補う。
const LANG_GLOBE_SVG = '<svg class="lang-globe" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.5 2.6 3.9 5.7 3.9 9s-1.4 6.4-3.9 9c-2.5-2.6-3.9-5.7-3.9-9S9.5 5.6 12 3z"/></svg>';
const LANG_CHEVRON_SVG = '<svg class="lang-chevron" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M5 9l7 7 7-7"/></svg>';
const LANG_MENU_SCRIPT = '<script>(function(){var m=document.querySelector(".lang-menu");if(!m)return;var s=m.querySelector("summary");var l=m.querySelector(".lang-list");function sync(){s.setAttribute("aria-expanded",m.open?"true":"false");}function place(){l.classList.remove("lang-flip");var r=l.getBoundingClientRect();if(r.left<0){l.classList.add("lang-flip");if(l.getBoundingClientRect().right>window.innerWidth)l.classList.remove("lang-flip");}}sync();m.addEventListener("toggle",function(){sync();if(m.open)place();});document.addEventListener("click",function(e){if(m.open&&!m.contains(e.target))m.open=false;});document.addEventListener("keydown",function(e){if(e.key==="Escape"&&m.open){m.open=false;s.focus();}});})();</script>';

function langSwitcher(alts, currentCode, langDefs) {
  if (!alts || alts.length < 2) return '';
  const byCode = new Map(langDefs.map(d => [d.code, d]));
  const nameOf = code => byCode.get(code)?.nativeName || code;
  const langAttrOf = a => byCode.get(a.code)?.hreflang || a.hreflang || a.code;
  const items = alts.map(a => {
    const name = esc(nameOf(a.code));
    if (a.code === currentCode) {
      return `<li class="lang-item is-current"><span class="lang-entry" aria-current="true"><span class="lang-check" aria-hidden="true">\u2713</span><span lang="${attr(langAttrOf(a))}">${name}</span></span></li>`;
    }
    return `<li class="lang-item"><a class="lang-entry" href="${attr(a.url.replace(SITE_URL, ''))}" hreflang="${attr(langAttrOf(a))}" lang="${attr(langAttrOf(a))}"><span class="lang-check" aria-hidden="true"></span><span lang="${attr(langAttrOf(a))}">${name}</span></a></li>`;
  }).join('');
  return `<details class="lang-menu"><summary class="lang-toggle" aria-expanded="false" aria-label="Language">${LANG_GLOBE_SVG}<span class="lang-current-name">${esc(nameOf(currentCode))}</span>${LANG_CHEVRON_SVG}</summary><ul class="lang-list">${items}</ul></details>${LANG_MENU_SCRIPT}`;
}

function parseImgAttrs(spec='') {
  const attrs = {};
  const re = /(\w+)="([^"]*)"/g;
  let m; while ((m = re.exec(spec))) attrs[m[1]] = m[2];
  return attrs;
}
function renderImageToken(spec='') {
  const a = parseImgAttrs(spec);
  if (!a.src) return '';
  const cap = [a.caption, a.credit].filter(Boolean).join(' — ');
  return `<figure class="article-figure body-figure">${imgTag(a.src, a.alt||'', 'large', 'loading="lazy"')}${cap?`<figcaption>${esc(cap)}</figcaption>`:''}</figure>`;
}

function renderInline(line, linkTargets, view) {
  const parts = String(line).split(/(\[\[link\s+[^\]]+\]\])/g);
  return parts.map(part => {
    const m = part.match(/^\[\[link\s+(.+)\]\]$/);
    if (!m) return esc(part);
    const a = parseImgAttrs(m[1]);
    const slug = a.slug || '';
    const title = linkTargets ? linkTargets.get(slug) : undefined;
    if (!title) return esc(a.text || slug);
    return `<a href="${prefixPath(view, `/articles/${slug}/`)}">${esc(a.text || title)}</a>`;
  }).join('');
}

function renderTimeline(rows) {
  const items = rows.map(line => {
    const idx = line.search(/[|｜]/);
    if (idx < 0) return `<div class="timeline-row"><div class="timeline-event">${esc(line.trim())}</div></div>`;
    const year = line.slice(0, idx).trim();
    const event = line.slice(idx + 1).trim();
    return `<div class="timeline-row"><div class="timeline-year">${esc(year)}</div><div class="timeline-event">${esc(event)}</div></div>`;
  }).join('');
  return `<div class="timeline">${items}</div>`;
}

function renderTextBody(text='', linkTargets=new Map(), view) {
  const lines = String(text).replace(/\r/g,'').split('\n');
  const out = [];
  let para = [];
  const flush = () => { if (para.length) { out.push(`<p>${para.map(l => renderInline(l, linkTargets, view)).join('<br>')}</p>`); para=[]; } };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '[[timeline]]') {
      const rows = [];
      let j = i + 1, closed = false;
      for (; j < lines.length; j++) {
        if (lines[j].trim() === '[[/timeline]]') { closed = true; break; }
        if (lines[j].trim()) rows.push(lines[j]);
      }
      if (closed) { flush(); out.push(renderTimeline(rows)); i = j; continue; }
    }
    if (!line.trim()) { flush(); continue; }
    if (/^###\s+/.test(line)) { flush(); out.push(`<h3>${esc(line.replace(/^###\s+/,''))}</h3>`); continue; }
    if (/^##\s+/.test(line)) { flush(); out.push(`<h2>${esc(line.replace(/^##\s+/,''))}</h2>`); continue; }
    if (/^>\s+/.test(line)) { flush(); out.push(`<blockquote>${esc(line.replace(/^>\s+/,''))}</blockquote>`); continue; }
    const img = line.trim().match(/^\[\[img\s+(.+?)\]\]$/);
    if (img) { flush(); out.push(renderImageToken(img[1])); continue; }
    para.push(line);
  }
  flush();
  return out.join('\n');
}

function relatedArticles(a, published) {
  const tags = new Set(a.tags || []);
  const scored = [];
  for (const b of published) {
    if (!b.slug || b.slug === a.slug) continue;
    let s = 0;
    if (b.topic && b.topic === a.topic) s += 3;
    s += 2 * (b.tags || []).filter(t => tags.has(t)).length;
    if (b.era && b.era === a.era) s += 1;
    if (b.region && b.region === a.region) s += 1;
    // 最低関連度：同じTOPIC（3点）以上を必須とし、時代・地域だけの弱い一致は表示しない。
    if (s >= 3) scored.push({ b, s });
  }
  scored.sort((x, y) => y.s - x.s);
  return scored.slice(0, 4).map(x => x.b);
}

function cardLite(a, view) {
  const url = prefixPath(view, `/articles/${a.slug}/`);
  const image = abs(a.image || a.imagePath || '');
  return `<article class="story"><a class="stretched" href="${url}"><div class="story-image ${image?'':'placeholder'}">${image?imgTag(a.image || a.imagePath || '', a.imageAlt||articleTitle(a), 'thumb', 'loading="lazy"'):'<span>THE MEN’S ARCHIVE</span>'}</div><div class="story-copy"><div class="eyebrow">${esc(a.topic||'')}${a.topic&&a.era?' / ':''}${esc(a.era||'')}</div><h3>${esc(articleTitle(a))}</h3>${a.subtitle?`<p class="story-sub">${esc(a.subtitle)}</p>`:''}<p>${esc(desc(a))}</p><div class="story-foot"><span>${esc(dateLabel(a.publishedAt||a.updatedAt, view.dateLocale))}</span><span>READ ↗</span></div></div></a></article>`;
}

function relatedSection(a, published, view) {
  const rel = relatedArticles(a, published);
  if (!rel.length) return '';
  return `<section class="related-archives"><h2>RELATED ARCHIVES</h2><div class="story-grid related-grid">${rel.map(x => cardLite(x, view)).join('')}</div></section>`;
}

async function readText(name) { return fs.readFile(path.join(source,name),'utf8'); }
async function write(rel, content) { const p=path.join(out,rel); await fs.mkdir(path.dirname(p),{recursive:true}); await fs.writeFile(p,content); }
function replaceAll(t, vars) { for (const [k,v] of Object.entries(vars)) t=t.split(`{{${k}}}`).join(String(v ?? '')); return t; }

async function fetchData() {
  if (fixture) return JSON.parse(await fs.readFile(path.resolve(root, fixture),'utf8'));
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/archive_read_public`, {
    method:'POST',
    headers:{apikey:SUPABASE_PUBLISHABLE_KEY,'Content-Type':'application/json'},
    body:'{}'
  });
  if (!res.ok) throw new Error(`archive_read_public failed: ${res.status} ${await res.text()}`);
  return res.json();
}

function card(a, view) {
  const url = prefixPath(view, `/articles/${a.slug}/`);
  const image = abs(a.image || a.imagePath || '');
  const search = [articleTitle(a),a.subtitle,a.description,articleBody(a),a.topic,a.era,(a.tags||[]).join(' ')].join(' ');
  return `<article class="story" data-search="${attr(search)}" data-topic="${attr(a.topic||'')}" data-era="${attr(a.era||'')}"><a class="stretched" href="${url}"><div class="story-image ${image?'':'placeholder'}">${image?imgTag(a.image || a.imagePath || '', a.imageAlt||articleTitle(a), 'thumb', 'loading="lazy"'):'<span>THE MEN’S ARCHIVE</span>'}</div><div class="story-copy"><div class="eyebrow">${esc(a.topic||'')}${a.topic&&a.era?' / ':''}${esc(a.era||'')}</div><h3>${esc(articleTitle(a))}</h3>${a.subtitle?`<p class="story-sub">${esc(a.subtitle)}</p>`:''}<p>${esc(desc(a))}</p><div class="story-foot"><span>${esc(dateLabel(a.publishedAt||a.updatedAt, view.dateLocale))}</span><span>READ ↗</span></div></div></a></article>`;
}

function collectionJsonLd({title,description,url,items,view}) {
  return jsonScript({
    '@context':'https://schema.org','@graph':[
      organizationNode(view),
      websiteNode(view),
      {'@type':'CollectionPage','@id':url+'#page',url,name:title,description,inLanguage:view.hreflang,isPartOf:{'@id':SITE_URL+'/#website'}},
      {'@type':'ItemList',itemListElement:items.map((a,i)=>({'@type':'ListItem',position:i+1,url:absUrl(view, `/articles/${a.slug}/`),name:articleTitle(a)}))}
    ]
  });
}

const fmt = (tpl, vars) => String(tpl || '').replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');

async function main() {
  const raw = await fetchData();
  const data = raw?.data || raw || {};
  const i18n = await loadI18n();
  const allPublished = (Array.isArray(data.articles)?data.articles:[]).filter(isPublished);
  const seen = new Set();
  for (const a of allPublished) {
    if (!a.slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(a.slug)) throw new Error(`Published article has invalid slug: ${articleTitle(a)} -> ${a.slug||'(empty)'}`);
    if (seen.has(a.slug)) throw new Error(`Duplicate slug: ${a.slug}`);
    seen.add(a.slug);
  }
  // 緊急公開停止（キルスイッチ）: control.json の blocked_articles にある記事は
  // 全言語（正本を含む）で生成対象から外す。通常は空であり、その場合は無影響。
  const published = allPublished.filter(a => !i18n.blocked.has(a.slug));
  for (const slug of i18n.blocked) if (seen.has(slug)) warnings.push(`[i18n] KILL SWITCH: article "${slug}" is blocked in control.json and was excluded from ALL languages.`);
  published.sort((a,b)=>String(b.publishedAt||b.updatedAt||'').localeCompare(String(a.publishedAt||a.updatedAt||'')));
  const sourceBySlug = new Map(published.map(a => [a.slug, a]));

  // 言語コンテキストの構築。正本は常に対象。翻訳言語は「言語が active かつ
  // 公開中の翻訳が1件以上ある」場合だけ生成対象になる。
  const langDefs = i18n.languages.length ? i18n.languages : [{code:'ja',hreflang:'ja',ogLocale:'ja_JP',prefix:'',isSource:true,status:'active',dateLocale:'ja-JP',nativeName:'日本語'}];
  const contexts = [];
  for (const def of langDefs) {
    const view = makeView(def, i18n.uiStrings);
    if (def.isSource) {
      contexts.push({ view, articles: published, bySlug: sourceBySlug, store: null });
      continue;
    }
    if (def.status !== 'active') { warnings.push(`[i18n] language "${def.code}" is suspended in languages.json. No pages generated.`); continue; }
    const store = await loadTranslationStore(def.code);
    if (!store.published.size) continue;
    const articles = [];
    for (const [slug, pair] of store.published) {
      const src = sourceBySlug.get(slug);
      if (!src) { warnings.push(`[i18n] ${def.code}/${slug}: translation exists but the source article is not published. Skipped.`); continue; }
      articles.push(localizeArticle(src, pair));
      const cur = sourceHashOf(src);
      if (pair.version.source_hash && pair.version.source_hash !== cur) warnings.push(`[i18n] ${def.code}/${slug}: source has changed since this translation was made (needs_update). The published translation is kept as-is.`);
    }
    articles.sort((a,b)=>String(b.publishedAt||b.updatedAt||'').localeCompare(String(a.publishedAt||a.updatedAt||'')));
    contexts.push({ view, articles, bySlug: new Map(articles.map(a => [a.slug, a])), store });
  }
  const builtViews = contexts.map(c => c.view);
  const sourceView = contexts.find(c => c.view.isSource)?.view || makeView(langDefs.find(d => d.isSource) || langDefs[0], i18n.uiStrings);
  const alternatesFor = (pathOf) => contexts.map(c => ({ code: c.view.code, hreflang: c.view.hreflang, url: absUrl(c.view, pathOf(c.view)) }));

  await fs.rm(out,{recursive:true,force:true}); await fs.mkdir(out,{recursive:true});
  for (const name of ['style.css','public.js','admin.html','admin.js','config.js','store.js','document.js','favicon.svg','naver0e0364c32c0cfaff92c88e476ce15ab3.html','92bdcefb8be1ca4ce8242582ec6bbfaa.txt']
) await fs.copyFile(path.join(source,name),path.join(out,name));
  // 事前生成WebPを出力へコピー（images/ はリポジトリ保管、言語間共有）
  try {
    const imgDir = path.join(root, 'images');
    await fs.mkdir(path.join(out, 'images'), { recursive: true });
    for (const name of await fs.readdir(imgDir)) {
      if (name.endsWith('.webp')) await fs.copyFile(path.join(imgDir, name), path.join(out, 'images', name));
    }
  } catch { /* images/ がなければ従来配信のまま */ }

  const topics = Array.isArray(data.topics)&&data.topics.length ? data.topics : [...new Set(published.map(a=>a.topic).filter(Boolean))];
  const eras = Array.isArray(data.eras)&&data.eras.length ? data.eras : [...new Set(published.map(a=>a.era).filter(Boolean))];
  const homeTemplateRaw = await readText('index.template.html');
  // public.js は素のパスで参照すると、配信側の max-age=14400（4時間）キャッシュにより
  // 更新後も来訪者のブラウザが旧版を使い続ける（2026-12-07 案C修正が iPhone に届かなかった原因）。
  // 内容ハッシュ付きURLで参照し、内容が変われば必ず新しいURLになるようにする。
  const publicJsVersion = crypto.createHash('sha256').update(await fs.readFile(path.join(source, 'public.js'))).digest('hex').slice(0, 10);
  const homeTemplate = homeTemplateRaw.replace('src="/public.js"', `src="/public.js?v=${publicJsVersion}"`);
  const articleTemplate = await readText('article.template.html');
  const collectionTemplate = await readText('collection.template.html');
  const aboutTemplate = await readText('about.template.html');
  const sitemapUrls = new Map(); // langCode -> [{loc,lastmod}]

  // ---- ホーム ----
  for (const ctx of contexts) {
    const view = ctx.view;
    const list = ctx.articles;
    const homeTitle = view.ui.home.title;
    const homeDescription = view.ui.home.description;
    const homeUrl = absUrl(view, '/');
    const alts = alternatesFor(() => '/');
    const homeGraph = {'@context':'https://schema.org','@graph':[
      organizationNode(view),
      websiteNode(view),
      {'@type':'CollectionPage','@id':homeUrl+'#webpage',url:homeUrl,name:homeTitle,description:homeDescription,isPartOf:{'@id':SITE_URL+'/#website'},inLanguage:view.hreflang},
      {'@type':'ItemList',itemListElement:list.slice(0,12).map((a,i)=>({'@type':'ListItem',position:i+1,url:absUrl(view, `/articles/${a.slug}/`),name:articleTitle(a)}))}
    ]};
    const topicCards = topics.map((t,i)=>{const n=list.filter(a=>a.topic===t).length;return `<button class="topic-card" data-topic-jump="${attr(t)}" data-topic-url="${attr(prefixPath(view, `/topics/${slugify(t)}/`))}"><span class="topic-no">${String(i+1).padStart(2,'0')}</span><strong>${esc(t)}</strong><span>${n} ARTICLES</span></button>`;}).join('');
    const nav = topics.slice(0,7).map(t=>`<a href="${prefixPath(view, `/topics/${slugify(t)}/`)}">${esc(t)}<span>${list.filter(a=>a.topic===t).length} articles</span></a>`).join('');
    const home = replaceAll(homeTemplate,{
      HTML_LANG:attr(view.hreflang),DIR_ATTR:view.lang.dir==='rtl'?' dir="rtl"':'',HREFLANG_LINKS:hreflangLinks(alts, absUrl(sourceView, '/')),OG_LOCALE:ogLocaleTags(view, builtViews),
      SKIP_LABEL:esc(view.ui.skipToContent),LOGO_TAGLINE:esc(view.ui.logoTagline),HOME_PATH:prefixPath(view, '/'),ARCHIVE_PATH:prefixPath(view, '/archive/'),ABOUT_PATH:prefixPath(view, '/about/'),FOOTER_OPERATOR:esc(aboutContentOf(view).footerOperator),LANG_SWITCHER:langSwitcher(alts, view.code, langDefs),
      SEARCH_PLACEHOLDER:attr(view.ui.searchPlaceholder),SEARCH_ARIA:attr(view.ui.searchAriaLabel),
      EXPLORE_HEADING:esc(view.ui.home.exploreHeading),EXPLORE_INTRO:esc(view.ui.home.exploreIntro),LATEST_HEADING:esc(view.ui.home.latestHeading),FILTER_EMPTY:esc(view.ui.home.filterEmpty),
      VISION_HEADING:view.ui.home.visionHeading,VISION_TEXT_1:esc(view.ui.home.visionText1),VISION_TEXT_2:esc(view.ui.home.visionText2),
      HOME_TITLE:esc(homeTitle),HOME_DESCRIPTION:attr(homeDescription),HOME_CANONICAL:homeUrl,HOME_JSONLD:jsonScript(homeGraph),CATEGORY_NAV:nav,
      HERO_TITLE:esc(view.ui.home.heroTitle ?? data.hero?.title ?? '服を読む。時代を知る。').replace(/\n/g,'<br>'),HERO_TEXT:esc(view.ui.home.heroText ?? data.hero?.text ?? '王室からストリートまで。メンズファッションを通じて、歴史・文化・音楽・デザインのつながりを読み解く。'),
      TOPIC_CARDS:topicCards,ARTICLE_COUNT:list.length,TOPIC_OPTIONS:'<option value="">ALL TOPICS</option>'+topics.map(t=>`<option value="${attr(t)}" data-url="${attr(prefixPath(view, `/topics/${slugify(t)}/`))}">${esc(t)}</option>`).join(''),ERA_OPTIONS:'<option value="">ALL ERAS</option>'+eras.map(e=>`<option value="${attr(e)}" data-url="${attr(prefixPath(view, `/eras/${slugify(e)}/`))}">${esc(e)}</option>`).join(''),ARTICLE_CARDS:list.slice(0,12).map(a => card(a, view)).join('')||`<p class="empty">${esc(view.ui.collection.empty)}</p>`
    });
    // Naver Search Advisor ownership verification: meta tag method, root homepage only.
    const homeOut = view.prefix ? home : home.replace('<head>', '<head>\n  <meta name="naver-site-verification" content="75188fd44592deed3b8ef771b2e009d7c0697799" />');
    await write(view.prefix ? path.join(view.prefix, 'index.html') : 'index.html', homeOut);
  }

  // ---- 記事 ----
  for (const ctx of contexts) {
    const view = ctx.view;
    const list = ctx.articles;
    const linkTargets = new Map(list.map(x => [x.slug, articleTitle(x)]));
    for (const a of list) {
      const canonical = absUrl(view, `/articles/${a.slug}/`);
      const image = imgAbs(a.image||a.imagePath||'');
      const publishedAt = iso(a.publishedAt||a.createdAt||a.updatedAt) || new Date().toISOString();
      const updatedAt = iso(a.updatedAt||a.publishedAt||a.createdAt) || publishedAt;
      const titleFull = `${articleTitle(a)} | THE MEN’S ARCHIVE`;
      const description = desc(a);
      // 再発防止: 説明文が目安（180字）を超えたら切り捨てず警告する。文面の短縮はストア側で行う。
      if (description.length > 180) warnings.push(`[seo] ${view.code}/${a.slug}: description is ${description.length} chars, over the 180-char guideline. It was NOT truncated; shorten the stored text.`);
      const author = a.author ? {'@type':'Person',name:a.author,...(a.authorUrl?{url:a.authorUrl}:{})} : {'@type':'Organization','@id':SITE_URL+'/#organization',name:'THE MEN’S ARCHIVE'};
      const blog = {'@type':'BlogPosting','@id':canonical+'#article',headline:articleTitle(a),description,url:canonical,mainEntityOfPage:{'@id':canonical+'#webpage'},datePublished:publishedAt,dateModified:updatedAt,author,publisher:{'@id':SITE_URL+'/#organization'},inLanguage:view.hreflang,articleSection:a.topic||undefined,keywords:Array.isArray(a.tags)?a.tags.join(', '):undefined,image:image?[image]:undefined};
      const crumbs = {'@type':'BreadcrumbList',itemListElement:[
        {'@type':'ListItem',position:1,name:'HOME',item:absUrl(view, '/')},
        {'@type':'ListItem',position:2,name:'ARCHIVE',item:absUrl(view, '/archive/')},
        ...(a.topic?[{'@type':'ListItem',position:3,name:a.topic,item:absUrl(view, `/topics/${slugify(a.topic)}/`)}]:[]),
        {'@type':'ListItem',position:a.topic?4:3,name:articleTitle(a),item:canonical}
      ]};
      const graph={'@context':'https://schema.org','@graph':[
        organizationNode(view),
        websiteNode(view),
        {'@type':'WebPage','@id':canonical+'#webpage',url:canonical,name:titleFull,description,isPartOf:{'@id':SITE_URL+'/#website'},breadcrumb:{'@id':canonical+'#breadcrumb'},inLanguage:view.hreflang,datePublished:publishedAt,dateModified:updatedAt,mainEntity:{'@id':canonical+'#article'}},
        {...blog}, {...crumbs,'@id':canonical+'#breadcrumb'}
      ]};
      const alts = contexts.filter(c => c.bySlug.has(a.slug)).map(c => ({ code: c.view.code, hreflang: c.view.hreflang, url: absUrl(c.view, `/articles/${a.slug}/`) }));
      const caption = a.imageCaption || a.imageAlt;
      const html=replaceAll(articleTemplate,{
        HTML_LANG:attr(view.hreflang),DIR_ATTR:view.lang.dir==='rtl'?' dir="rtl"':'',HREFLANG_LINKS:hreflangLinks(alts, absUrl(sourceView, `/articles/${a.slug}/`)),OG_LOCALE:ogLocaleTags(view, builtViews),
        SKIP_LABEL:esc(view.ui.skipToContent),LOGO_TAGLINE:esc(view.ui.logoTagline),HOME_PATH:prefixPath(view, '/'),ARCHIVE_PATH:prefixPath(view, '/archive/'),ABOUT_PATH:prefixPath(view, '/about/'),FOOTER_OPERATOR:esc(aboutContentOf(view).footerOperator),LANG_SWITCHER:langSwitcher(alts, view.code, langDefs),BREADCRUMB_LABEL:attr(view.ui.breadcrumbLabel),
        TITLE:esc(titleFull),DESCRIPTION:attr(description),CANONICAL:attr(canonical),OG_TITLE:attr(articleTitle(a)),OG_IMAGE:image?`<meta property="og:image" content="${attr(image)}"><meta property="og:image:alt" content="${attr(a.imageAlt||articleTitle(a))}">`:'',PUBLISHED_AT:attr(publishedAt),UPDATED_AT:attr(updatedAt),TWITTER_CARD:image?'summary_large_image':'summary',TWITTER_IMAGE:image?`<meta name="twitter:image" content="${attr(image)}">`:'',JSONLD:jsonScript(graph),TITLE_SHORT:esc(articleTitle(a)),BREAD_TOPIC:a.topic?`<span>›</span><a href="${prefixPath(view, `/topics/${slugify(a.topic)}/`)}">${esc(a.topic)}</a>`:'',ARTICLE_META:esc([a.topic,a.era,a.region].filter(Boolean).join(' / ')),SUBTITLE:a.subtitle?`<p class="article-subtitle">${esc(a.subtitle)}</p>`:'',HERO_IMAGE:image?`<figure class="article-figure">${imgTag(a.image||a.imagePath||'', a.imageAlt||articleTitle(a), 'large', 'fetchpriority="high"')}${caption?`<figcaption>${esc(caption)}</figcaption>`:''}</figure>`:'',ARTICLE_BODY:renderTextBody(articleBody(a),linkTargets,view),REFERENCES:a.references?`<section class="article-references"><h2>${esc(view.ui.article.referencesHeading)}</h2><pre>${esc(a.references)}</pre></section>`:'',RELATED_ARCHIVES:relatedSection(a,list,view),PUBLISHED_CAPTION:esc(view.ui.article.publishedLabel),UPDATED_CAPTION:esc(view.ui.article.updatedLabel),PUBLISHED_LABEL:esc(dateLabel(publishedAt, view.dateLocale)),UPDATED_LABEL:esc(dateLabel(updatedAt, view.dateLocale))
      });
      await write(path.join(...(view.prefix ? [view.prefix] : []), 'articles', a.slug, 'index.html'), html);
    }
  }

  // ---- コレクション（アーカイブ／トピック／年代） ----
  const collectionDefs = [
    { rel: 'archive', per: (view, list) => ({ title: view.ui.collection.archiveTitle, heading: view.ui.collection.archiveHeading, description: view.ui.collection.archiveDescription, intro: view.ui.collection.archiveIntro, eyebrow: 'ALL STORIES', items: list, breadcrumb: '<span aria-current="page">ARCHIVE</span>' }) },
    ...topics.map(t => ({ rel: `topics/${slugify(t)}`, per: (view, list) => ({ title: `${t} | THE MEN’S ARCHIVE`, heading: t, description: fmt(view.ui.collection.topicDescription, { topic: t }), intro: fmt(view.ui.collection.topicIntro, { topic: t }), eyebrow: 'TOPIC', items: list.filter(a => a.topic === t), breadcrumb: `<a href="${prefixPath(view, '/archive/')}">ARCHIVE</a><span>›</span><span aria-current="page">${esc(t)}</span>` }) })),
    ...eras.map(e => ({ rel: `eras/${slugify(e)}`, per: (view, list) => ({ title: `${e} | THE MEN’S ARCHIVE`, heading: e, description: fmt(view.ui.collection.eraDescription, { era: e }), intro: fmt(view.ui.collection.eraIntro, { era: e }), eyebrow: 'ERA', items: list.filter(a => a.era === e), breadcrumb: `<a href="${prefixPath(view, '/archive/')}">ARCHIVE</a><span>›</span><span aria-current="page">${esc(e)}</span>` }) }))
  ];
  for (const def of collectionDefs) {
    const perLang = contexts.map(ctx => ({ ctx, ...def.per(ctx.view, ctx.articles) }));
    const pageCounts = new Map(perLang.map(p => [p.ctx.view.code, Math.max(1, Math.ceil(p.items.length / PAGE_SIZE))]));
    for (const p of perLang) {
      const view = p.ctx.view;
      const pageCount = pageCounts.get(view.code);
      for (let page = 1; page <= pageCount; page++) {
        const slice = p.items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
        const relPath = page === 1 ? def.rel : `${def.rel}/page/${page}`;
        const url = absUrl(view, `/${relPath}/`);
        const pageTitle = page === 1 ? p.title : p.title + fmt(view.ui.collection.pageSuffix, { page });
        const pagination = pageCount > 1 ? `<nav class="pagination" aria-label="${attr(view.ui.collection.paginationLabel)}">${Array.from({length: pageCount}, (_, i) => { const n = i + 1; const href = n === 1 ? prefixPath(view, `/${def.rel}/`) : prefixPath(view, `/${def.rel}/page/${n}/`); return n === page ? `<strong>${n}</strong>` : `<a href="${href}">${n}</a>`; }).join('')}</nav>` : '';
        const alts = perLang.filter(q => pageCounts.get(q.ctx.view.code) >= page).map(q => ({ code: q.ctx.view.code, hreflang: q.ctx.view.hreflang, url: absUrl(q.ctx.view, `/${relPath}/`) }));
        const html = replaceAll(collectionTemplate, {
          HTML_LANG: attr(view.hreflang), DIR_ATTR: view.lang.dir === 'rtl' ? ' dir="rtl"' : '', HREFLANG_LINKS: hreflangLinks(alts, absUrl(sourceView, `/${relPath}/`)), OG_LOCALE: ogLocaleTags(view, builtViews),
          SKIP_LABEL: esc(view.ui.skipToContent), LOGO_TAGLINE: esc(view.ui.logoTagline), HOME_PATH: prefixPath(view, '/'), ARCHIVE_PATH: prefixPath(view, '/archive/'), ABOUT_PATH: prefixPath(view, '/about/'), FOOTER_OPERATOR: esc(aboutContentOf(view).footerOperator), LANG_SWITCHER: langSwitcher(alts, view.code, langDefs), BREADCRUMB_LABEL: attr(view.ui.breadcrumbLabel),
          TITLE: esc(pageTitle), DESCRIPTION: attr(p.description), CANONICAL: attr(url), JSONLD: collectionJsonLd({ title: pageTitle, description: p.description, url, items: slice, view }),
          BREADCRUMB: p.breadcrumb, EYEBROW: esc(p.eyebrow), HEADING: esc(p.heading), INTRO: esc(p.intro), ARTICLE_CARDS: slice.map(a => card(a, view)).join('') || `<p class="empty">${esc(view.ui.collection.empty)}</p>`, PAGINATION: pagination
        });
        await write(path.join(...(view.prefix ? [view.prefix] : []), ...relPath.split('/'), 'index.html'), html);
      }
    }
  }


  // ---- About／運営者情報ページ（2026-12-22 運営主体正式決定） ----
  for (const ctx of contexts) {
    const view = ctx.view;
    const c = aboutContentOf(view);
    const url = absUrl(view, '/about/');
    const alts = alternatesFor(() => '/about/');
    const graph = {'@context':'https://schema.org','@graph':[
      organizationNode(view),
      websiteNode(view),
      {'@type':'AboutPage','@id':url+'#webpage',url,name:c.title,description:c.description,isPartOf:{'@id':SITE_URL+'/#website'},inLanguage:view.hreflang,about:{'@id':SITE_URL+'/#organization'},breadcrumb:{'@id':url+'#breadcrumb'}},
      {'@type':'BreadcrumbList','@id':url+'#breadcrumb',itemListElement:[
        {'@type':'ListItem',position:1,name:'HOME',item:absUrl(view, '/')},
        {'@type':'ListItem',position:2,name:'ABOUT',item:url}
      ]}
    ]};
    const body = c.sections.map(([h, t]) => `<h2>${esc(h)}</h2><p>${esc(t)}</p>`).join('\n');
    const html = replaceAll(aboutTemplate, {
      HTML_LANG: attr(view.hreflang), DIR_ATTR: view.lang.dir === 'rtl' ? ' dir="rtl"' : '',
      HREFLANG_LINKS: hreflangLinks(alts, absUrl(sourceView, '/about/')), OG_LOCALE: ogLocaleTags(view, builtViews),
      SKIP_LABEL: esc(view.ui.skipToContent), LOGO_TAGLINE: esc(view.ui.logoTagline),
      HOME_PATH: prefixPath(view, '/'), ARCHIVE_PATH: prefixPath(view, '/archive/'),
      ABOUT_PATH: prefixPath(view, '/about/'), FOOTER_OPERATOR: esc(c.footerOperator),
      LANG_SWITCHER: langSwitcher(alts, view.code, langDefs), BREADCRUMB_LABEL: attr(view.ui.breadcrumbLabel),
      TITLE: esc(c.title), DESCRIPTION: attr(c.description), CANONICAL: attr(url),
      JSONLD: jsonScript(graph), HEADING: esc(c.heading), ABOUT_BODY: body
    });
    await write(path.join(...(view.prefix ? [view.prefix] : []), 'about', 'index.html'), html);
  }

  // ---- サイトマップ ----
  for (const ctx of contexts) {
    const view = ctx.view;
    const list = ctx.articles;
    const urls = [
      { loc: absUrl(view, '/'), lastmod: '' }, { loc: absUrl(view, '/archive/'), lastmod: '' }, { loc: absUrl(view, '/about/'), lastmod: '' },
      ...topics.map(t => ({ loc: absUrl(view, `/topics/${slugify(t)}/`), lastmod: '' })),
      ...eras.map(e => ({ loc: absUrl(view, `/eras/${slugify(e)}/`), lastmod: '' })),
      ...list.map(a => ({ loc: absUrl(view, `/articles/${a.slug}/`), lastmod: iso(a.updatedAt || a.publishedAt) }))
    ];
    sitemapUrls.set(view.code, urls);
  }
  const urlsetXml = urls => `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map(u => `  <url><loc>${esc(u.loc)}</loc>${u.lastmod ? `<lastmod>${esc(u.lastmod)}</lastmod>` : ''}</url>`).join('\n')}\n</urlset>\n`;
  if (contexts.length === 1) {
    // 翻訳が公開されていない間は現行の単一サイトマップと完全同一にする。
    await write('sitemap.xml', urlsetXml(sitemapUrls.get(sourceView.code)));
  } else {
    for (const ctx of contexts) await write(path.join('sitemaps', `${ctx.view.code}.xml`), urlsetXml(sitemapUrls.get(ctx.view.code)));
    const indexXml = `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${contexts.map(c => `  <sitemap><loc>${SITE_URL}/sitemaps/${c.view.code}.xml</loc></sitemap>`).join('\n')}\n</sitemapindex>\n`;
    await write('sitemap.xml', indexXml);
  }

  const robots=`User-agent: *\nAllow: /\nDisallow: /admin.html\n\nUser-agent: OAI-SearchBot\nAllow: /\nDisallow: /admin.html\n\nUser-agent: GPTBot\nAllow: /\nDisallow: /admin.html\n\nSitemap: ${SITE_URL}/sitemap.xml\n`;
  await write('robots.txt',robots);

  const homeDescription = sourceView.ui.home.description;
  const rss=`<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>THE MEN’S ARCHIVE</title><link>${SITE_URL}/</link><description>${esc(homeDescription)}</description><language>ja</language>${published.slice(0,50).map(a=>`<item><title>${esc(articleTitle(a))}</title><link>${SITE_URL}/articles/${a.slug}/</link><guid>${SITE_URL}/articles/${a.slug}/</guid><pubDate>${new Date(a.publishedAt||a.updatedAt).toUTCString()}</pubDate><description>${esc(desc(a))}</description></item>`).join('')}</channel></rss>`;
  await write('rss.xml',rss);
  const feed={version:'https://jsonfeed.org/version/1.1',title:'THE MEN’S ARCHIVE',home_page_url:SITE_URL+'/',feed_url:SITE_URL+'/feed.json',language:'ja',items:published.slice(0,100).map(a=>({id:`${SITE_URL}/articles/${a.slug}/`,url:`${SITE_URL}/articles/${a.slug}/`,title:articleTitle(a),summary:desc(a),date_published:iso(a.publishedAt||a.updatedAt),date_modified:iso(a.updatedAt||a.publishedAt),tags:Array.isArray(a.tags)?a.tags:[]}))};
  await write('feed.json',JSON.stringify(feed,null,2));
  const llms=`# THE MEN’S ARCHIVE\n\nTHE MEN’S ARCHIVE is an independent cultural archive of men's fashion history and culture, operated by Kataoka Co., Ltd. (株式会社かたおか) in Kyoto, Japan. Official website: ${SITE_URL}/ Official Instagram: @themensarchive.jp (${OFFICIAL_INSTAGRAM}).\n\n## Primary resources\n- Home: ${SITE_URL}/\n- About / Operator: ${SITE_URL}/about/\n- Archive: ${SITE_URL}/archive/\n- Sitemap: ${SITE_URL}/sitemap.xml\n- RSS: ${SITE_URL}/rss.xml\n- JSON Feed: ${SITE_URL}/feed.json\n\n## Published articles\n${published.map(a=>`- [${articleTitle(a)}](${SITE_URL}/articles/${a.slug}/): ${desc(a)}`).join('\n')}\n`;
  await write('llms.txt',llms);
  await write('404.html','<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>404 | THE MEN’S ARCHIVE</title><style>body{font-family:system-ui;padding:10vw;background:#f4f2ec;color:#151515}a{color:inherit}</style><h1>404</h1><p>ページが見つかりません。</p><p><a href="/">THE MEN’S ARCHIVEへ戻る</a></p>');
  await write('_headers',`/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n  Permissions-Policy: camera=(), microphone=(), geolocation=()\n  X-Frame-Options: DENY\n  Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self'; img-src 'self' data: https://*.supabase.co; connect-src 'self' https://*.supabase.co; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'\n\n/images/*\n  Cache-Control: public, max-age=31536000, immutable\n\n/admin.html\n  X-Robots-Tag: noindex, nofollow, noarchive\n`);
  console.log(`Built ${published.length} published articles into ${out}`);
  for (const ctx of contexts) if (!ctx.view.isSource) console.log(`  [i18n] ${ctx.view.code}: ${ctx.articles.length} published translations generated under /${ctx.view.prefix}/`);
  for (const w of warnings) console.warn(w);
}

main().catch(err=>{console.error(err);process.exit(1);});
