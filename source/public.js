// Progressive enhancement only. Published article content already exists in static HTML.
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

function normalize(v='') { return String(v).toLowerCase().normalize('NFKC'); }

// 検索ボックスは、トップページに描画された新着カードの中だけを絞り込む（従来どおり）。
function filterCards() {
  const q = normalize($('#search')?.value || '');
  let shown = 0;
  $$('.story[data-search]').forEach(card => {
    const show = !q || normalize(card.dataset.search).includes(q);
    card.hidden = !show;
    if (show) shown++;
  });
  const count = $('#resultCount');
  if (count) count.textContent = `${shown} ARTICLES`;
  const empty = $('#filterEmpty');
  if (empty) empty.hidden = shown !== 0;
}

$('#search')?.addEventListener('input', filterCards);

// トピック／年代の選択はカード内絞り込みではなく、全件から生成された
// 静的ページ（/topics/<slug>/、/eras/<slug>/）へ遷移させる（案C）。
// 遷移先URLはビルド時に各 option / ボタンの data-url へ埋め込まれる（言語プレフィックス付き）。
function navigateToOption(select) {
  const opt = select?.options?.[select.selectedIndex];
  const url = opt?.dataset?.url || '';
  if (url) location.href = url;
}
$('#topicFilter')?.addEventListener('change', (e) => navigateToOption(e.target));
$('#eraFilter')?.addEventListener('change', (e) => navigateToOption(e.target));
$$('[data-topic-jump]').forEach(btn => btn.addEventListener('click', () => {
  const url = btn.dataset.topicUrl || '';
  if (url) { location.href = url; return; }
  const select = $('#topicFilter');
  if (select) select.value = btn.dataset.topicJump;
  filterCards();
  $('#archive')?.scrollIntoView({behavior:'smooth'});
}));

const year = $('#year');
if (year) year.textContent = new Date().getFullYear();
