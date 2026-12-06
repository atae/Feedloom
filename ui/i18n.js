// Interface language for the core regions. Settings → "Interface language": auto | en | ja.
// Looks can rename the app itself with "brand" in look.json; that is separate from the language.
const JA = {
  'All articles': 'すべての記事', 'Unread': '未読', 'Starred': 'お気に入り', 'Today': '今日',
  'Podcasts & video': 'ポッドキャストと動画', 'Tags': 'タグ', 'Feeds': 'フィード', 'Add': '追加',
  'Add feed': 'フィードを追加', 'Looks (Ctrl+L)': 'ルック (Ctrl+L)', 'Ask the designer (Ctrl+K)': 'デザイナーに頼む (Ctrl+K)',
  'Settings (Ctrl+,)': '設定 (Ctrl+,)', 'Show only unread': '未読のみ表示', 'Search (/)': '検索 (/)',
  'Mark all as read (Shift+A)': 'すべて既読にする (Shift+A)', 'Refresh (R)': '更新 (R)', 'Search all articles…': 'すべての記事を検索…',
  'Search': '検索', 'Search: {q}': '検索: {q}', 'Feed': 'フィード', 'Articles': '記事',
  'Showing unread — click to show all': '未読を表示中 — クリックで全件表示', 'Showing all — click for unread only': '全件を表示中 — クリックで未読のみ',
  'No matches.': '見つかりませんでした。', 'All caught up. ✓': 'すべて読みました ✓', 'Nothing here yet.': 'まだ記事がありません。',
  'Add a feed to get started.': 'フィードを追加して始めましょう。', 'Load more': 'さらに読み込む', 'New articles — show': '新着記事あり — 表示',
  'No feeds yet. Click <b>Add</b> below, or import an OPML file in Settings.': 'フィードがまだありません。下の<b>追加</b>から登録するか、設定でOPMLを読み込んでください。',
  'Previous (K)': '前へ (K)', 'Next (J)': '次へ (J)', 'Star (S)': 'お気に入り (S)', 'Mark unread (M)': '未読にする (M)', 'Mark read (M)': '既読にする (M)',
  'Full article text (F)': '全文表示 (F)', 'Open in browser (O)': 'ブラウザで開く (O)',
  'Showing the full article fetched from the site.': 'サイトから取得した全文を表示しています。',
  'Pick an article.': '記事を選んでください。', '<kbd>J</kbd> / <kbd>K</kbd> to move · <kbd>Ctrl</kbd>+<kbd>K</kbd> to reshape this app': '<kbd>J</kbd> / <kbd>K</kbd> で移動 · <kbd>Ctrl</kbd>+<kbd>K</kbd> でアプリを作り変える',
  'Welcome to Feedloom.': 'Feedloomへようこそ。', 'Add a feed to start reading,': 'フィードを追加して読み始め、',
  'then press <kbd>Ctrl</kbd>+<kbd>K</kbd> to redesign the app by asking.': '<kbd>Ctrl</kbd>+<kbd>K</kbd> で頼めばアプリのデザインを変えられます。',
  'No content in the feed. Use full text (F) or open the original (O).': 'フィードに本文がありません。全文表示 (F) か元の記事 (O) をどうぞ。',
  'Nothing unread here': '未読はありません', 'Marked {n} as read': '{n}件を既読にしました',
  '{n} feeds failed to update': '{n}件のフィードを更新できませんでした', '1 feed failed to update': '1件のフィードを更新できませんでした',
  'Back': '戻る', 'Articles list': '記事一覧', 'Offline — showing saved articles': 'オフライン — 保存済みの記事を表示中',
  'Saved for offline': 'オフライン用に保存済み', 'Font set: {name}': 'フォントセット: {name}', 'Fullscreen is not available here': 'ここでは全画面にできません',
};
const DICTS = { ja: JA };

let lang = 'en';
export function setLanguage(pref) {
  const auto = (navigator.language || 'en').toLowerCase().startsWith('ja') ? 'ja' : 'en';
  lang = pref === 'ja' || pref === 'en' ? pref : auto;
  document.documentElement.lang = lang;
  return lang;
}
export function language() { return lang; }
/** Translate a UI string; {name} placeholders are filled from vars. Unknown strings fall back to English. */
export function t(s, vars) {
  let out = DICTS[lang]?.[s] ?? s;
  if (vars) for (const [k, v] of Object.entries(vars)) out = out.replaceAll(`{${k}}`, String(v));
  return out;
}
