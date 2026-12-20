// recipes/*.json を検証し、docs/ にHTMLを書き出す（実行: node scripts/build.mjs）
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const RECIPES = join(ROOT, 'recipes');
const DOCS = join(ROOT, 'docs');
const DAY_NAMES = ['月', '火', '水', '木', '金'];
const DAY_MS = 86400000;
const RECENT_WEEKS = 4;
// 献立づくりに使う在庫の編集ページ。非公開なので、本人以外が開いても中身は見えない
const STOCK_URL = 'https://claude.ai/artifact/QGK9k84ijdbm2RnECKkC9n';
// 冷凍で食感や風味が変わりやすい食材。FREEZE_OK は名前が部分一致する例外
const FREEZE_NG = ['じゃがいも', 'こんにゃく', 'しらたき', '豆腐', '厚揚げ', 'ゆで卵', '大根', 'きゅうり', 'レタス', 'もやし', 'たけのこ', '生クリーム'];
const FREEZE_OK = ['高野豆腐', '切り干し大根'];

const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// 時差で日付がずれないようUTCで計算する
const addDays = (iso, n) => new Date(Date.parse(iso) + n * DAY_MS).toISOString().slice(0, 10);
const short = (iso) => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`;
const range = (w) => `${short(w.weekStart)}〜${short(w.days[4].date)}`;
const filled = (v) => typeof v === 'string' && v.trim() !== '';

function validate(week, file, previous) {
  const errors = [];
  const check = (ok, message) => { if (!ok) errors.push(message); };
  check(`${week.weekStart}.json` === file, 'weekStart とファイル名が一致しません');
  check(new Date(week.weekStart).getUTCDay() === 1, 'weekStart が月曜日ではありません');
  check(Number.isInteger(week.totalMinutes), 'totalMinutes は整数にしてください');
  check(filled(week.tools), 'tools がありません');
  check(week.days?.length === 5, 'days は5日分必要です');
  (week.days ?? []).forEach((d, i) => {
    const at = `${DAY_NAMES[i]}曜: `;
    check(d.day === DAY_NAMES[i] && d.date === addDays(week.weekStart, i), `${at}曜日か日付が違います`);
    check(d.storage === (i === 0 ? '冷蔵' : '冷凍'), `${at}保存方法が違います`);
    check(filled(d.name) && filled(d.pack) && filled(d.point) && filled(d.addOn), `${at}name/pack/point/addOn が必要です`);
    check(filled(d.reheat?.thawed) && (i === 0 || filled(d.reheat?.frozen)), `${at}reheat が必要です`);
    check([d.reheat?.thawed, i === 0 ? '' : d.reheat?.frozen].every((x) => !x || x.startsWith('650Wで')), `${at}reheat は650Wで書いてください`);
    check(['kcal', 'protein', 'salt'].every((k) => Number.isFinite(d.nutrition?.[k]) && d.nutrition[k] > 0), `${at}nutrition の kcal/protein/salt を数値で入れてください`);
    check(d.ingredients?.length > 0 && d.ingredients.every((x) => filled(x.name) && filled(x.amount)), `${at}材料か分量が足りません`);
    check(d.steps?.length > 0 && d.steps.every(filled), `${at}作り方が足りません`);
    // 材料欄の分量（かっこ書きと「各」を除く）が、手順の文中にも書かれているかを見る
    for (const { name, amount } of d.ingredients ?? []) {
      const core = String(amount).replace(/（.*?）/g, '').replace(/^各/, '');
      check(d.steps?.join('').includes(core), `${at}手順に「${name}」の分量（${core}）がありません`);
    }
    check(!previous.some((w) => w.days.some((p) => p.name === d.name)), `${at}「${d.name}」は直近${RECENT_WEEKS}週に登場済みです`);
    // 月曜は冷蔵で食べるので、冷凍向きかどうかは調べない
    if (i === 0) return;
    for (const { name = '' } of d.ingredients ?? []) {
      const rest = FREEZE_OK.reduce((s, ok) => s.replaceAll(ok, ''), String(name));
      check(!FREEZE_NG.some((ng) => rest.includes(ng)), `${at}「${name}」は冷凍に向きません`);
    }
  });
  check(week.shopping?.length > 0 && week.shopping.every((g) => filled(g.category) && g.items?.length > 0 && g.items.every((x) => filled(x.name) && filled(x.use))), 'shopping が不完全です');
  check(week.plan?.length > 0 && week.plan.every((p) => filled(p.time) && filled(p.title) && p.tasks?.length > 0), 'plan が不完全です');
  const tasks = (week.plan ?? []).flatMap((p) => p.tasks ?? []);
  check(tasks.every((t) => filled(t.note) || t.prep?.length > 0 || DAY_NAMES.includes(t.day)), 'plan の tasks には day、note、prep のどれかが必要です');
  const cuts = tasks.flatMap((t) => t.prep ?? []).flatMap((p) => (p.cuts ?? []).map((c) => ({ name: p.name, ...c })));
  for (const c of cuts) {
    const item = week.days?.find((d) => d.day === c.day)?.ingredients?.find((x) => x.name === c.name);
    check(item && filled(c.how), `prep の「${c.name}」（${c.day}）が材料欄にないか、切り方がありません`);
  }
  (week.days ?? []).forEach((d) => {
    const own = tasks.filter((t) => t.day === d.day);
    const mine = cuts.filter((c) => c.day === d.day);
    for (const { name } of d.ingredients ?? []) {
      const listed = mine.filter((c) => c.name === name).length;
      // 「水気をふく」の「水」を材料の水と取り違えないようにする
      const needed = name !== '水' && d.steps?.[0]?.includes(name) && !mine.some((c) => c.how?.includes(name));
      check(listed === 1 || (listed === 0 && !needed), `${d.day}曜: 手順1の「${name}」を prep に1回だけ入れてください`);
    }
    // 手順1（下ごしらえ）は prep で材料ごとに示すので、手順2以降だけを並べる
    const expected = (d.steps ?? []).map((_, i) => i + 1).slice(1).join();
    check(own.flatMap((t) => t.steps ?? []).join() === expected, `${d.day}曜: plan に手順2以降を1回ずつ番号順に入れてください`);
    check(own.filter((t) => t.pack).length === 1 && own.at(-1).pack === true, `${d.day}曜: 最後の作業にだけ pack: true を付けてください`);
  });
  // 複数の曜日で分ける材料は、各曜日の材料欄に share（買う量全体に対する割合）があり、合計が1を超えないこと
  for (const x of (week.shopping ?? []).flatMap((g) => g.items ?? [])) {
    const uses = String(x.use).split('・');
    if (!x.amount || uses.length < 2) continue;
    let total = 0;
    for (const day of uses) {
      const item = week.days?.find((d) => d.day === day)?.ingredients?.find((g) => g.name === x.name);
      const part = String(item?.share ?? '').match(/^(\d+)\/(\d+)$/);
      check(part, `${day}曜: 材料「${x.name}」に share（例: 1/4）がありません`);
      if (part) total += part[1] / part[2];
    }
    check(total < 1.001, `「${x.name}」の share の合計が1を超えています`);
  }
  if (errors.length) throw new Error(`${file}\n- ${errors.join('\n- ')}`);
}

function dayHtml(d) {
  const frozen = d.storage === '冷凍';
  return [
    `<details class="dish" data-date="${esc(d.date)}">`,
    `<summary><span class="day">${esc(d.day)}<small>${short(d.date)}</small></span>`,
    `<span class="dish-name">${esc(d.name)}<span class="heat"><b class="${frozen ? 'frozen' : 'chilled'}">${esc(d.storage)}</b> ${esc(d.reheat.thawed)}</span></span></summary>`,
    '<div class="body">',
    '<h3>食べる日</h3>',
    frozen ? `<p>前の晩に冷蔵庫へ移して解凍し、${esc(d.reheat.thawed)}加熱する。凍ったままなら${esc(d.reheat.frozen)}。途中で一度混ぜるか、上下を返す。</p>` : `<p>冷蔵庫から出し、${esc(d.reheat.thawed)}加熱する。途中で一度混ぜる。</p>`,
    `<p class="note">あれば足す: ${esc(d.addOn)}</p>`,
    `<h3>栄養の概算</h3><p>${d.nutrition.kcal}kcal、たんぱく質${d.nutrition.protein}g、塩分${d.nutrition.salt}g</p>`,
    '<h3>材料（1人分）</h3>',
    ingredientsHtml(d),
    '<h3>作り方</h3>',
    `<ol>${d.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>`,
    `<h3>詰め方</h3><p>${esc(d.pack)}</p>`,
    `<p class="note">${esc(d.point)}</p>`,
    '</div></details>',
  ].join('\n');
}

const amountText = (x) => {
  if (!x.share) return x.amount;
  return x.amount.endsWith('）') ? x.amount.replace(/）$/, `、全体の${x.share}）`) : `${x.amount}（全体の${x.share}）`;
};
const ingredientsHtml = (d) => `<dl>${d.ingredients.map((x) => `<div><dt>${esc(x.name)}</dt><dd>${esc(amountText(x))}</dd></div>`).join('')}</dl>`;

// 同じ料理の分量表は複数回出るので、同じ data-key にしてチェックを連動させる
const checkAmountsHtml = (d, base) => `<ul class="shop">${d.ingredients.map((x, i) => `<li><label><input type="checkbox" data-key="${esc(`${base}${d.day}-item-${i}`)}"><span>${esc(x.name)}</span><span class="amount">${esc(amountText(x))}</span></label></li>`).join('')}</ul>`;

function rowHtml(key, tag, name, text) {
  return `<li><label><input type="checkbox" data-key="${esc(key)}">${tag ? `<span class="tag">${esc(tag)}</span>` : ''}<span>${name ? `<b>${esc(name)}</b>` : ''}${esc(text)}</span></label></li>`;
}

// 下ごしらえを材料ごとにまとめる。チェックは各料理の分量表と連動する
function prepHtml(prep, week, base) {
  const bought = week.shopping.flatMap((g) => g.items);
  return prep.map((p) => {
    const total = bought.find((x) => x.name === p.name)?.amount ?? '';
    const rows = p.cuts.map((c) => {
      const d = week.days.find((x) => x.day === c.day);
      const i = d.ingredients.findIndex((x) => x.name === p.name);
      return `<li><label><input type="checkbox" data-key="${esc(`${base}${c.day}-item-${i}`)}"><span class="tag">${esc(c.day)}</span><span><b>${esc(c.how)}</b>${esc(amountText(d.ingredients[i]))}</span></label></li>`;
    });
    return `<li class="group"><h4>${esc(p.name)}<span>${esc(total)}</span></h4><ul>${rows.join('')}</ul></li>`;
  }).join('\n');
}

// 1手順を1行にする。料理名は料理が切り替わる行にだけ付ける
function taskHtml(t, week, noteKey) {
  const base = `${week.weekStart}-plan-`;
  if (t.prep) return prepHtml(t.prep, week, base);
  if (!t.day) return rowHtml(base + noteKey, '', '', t.note);
  const d = week.days.find((x) => x.day === t.day);
  const rows = (t.steps ?? []).map((n) => [`${d.day}-${n}`, d.steps[n - 1]]);
  if (t.pack) rows.push([`${d.day}-pack`, `詰める: ${d.pack}`]);
  const html = rows.map(([key, text], i) => rowHtml(base + key, d.day, i === 0 ? d.name : '', text));
  // 加熱の始めに、開閉できる分量表を付ける
  if (t.steps?.includes(2)) html.unshift(`<li><details class="amounts"><summary>${esc(d.name)}の分量</summary>${checkAmountsHtml(d, base)}</details></li>`);
  return html.join('\n');
}

function pageHtml(week, weeks, base) {
  const items = week.shopping.map((g, gi) => [
    `<h3>${esc(g.category)}</h3><ul class="shop">`,
    ...g.items.map((x, i) => `<li><label><input type="checkbox" data-key="${esc(week.weekStart)}-${gi}-${i}"><span>${esc(x.name)}</span><span class="amount">${esc(x.amount ?? '')}</span><span class="use">${esc(x.use)}</span></label></li>`),
    '</ul>',
  ].join('\n')).join('\n');
  return [
    '<!DOCTYPE html>',
    '<html lang="ja"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex">',
    `<title>${range(week)}の作り置き</title>`,
    `<link rel="stylesheet" href="${base}style.css"><script src="${base}app.js" defer></script></head><body>`,
    `<header><h1>${range(week)}の作り置き</h1><p>1人分、5品。調理は約${week.totalMinutes}分。${esc(week.tools)}を使います。</p></header>`,
    '<nav><a href="#menu">献立</a><a href="#shopping">買い物</a><a href="#plan">作る順番</a></nav>',
    `<main><section id="menu"><h2>献立</h2>${week.days.map(dayHtml).join('\n')}`,
    '<p class="note">加熱時間は目安です。中心まで熱くなっていなければ30秒ずつ追加してください。容器とふたが電子レンジ対応かも確認してください。</p><p class="note">栄養は材料からの概算で、たれや煮汁を含み、ごはんや後から足すものは含みません。</p></section>',
    `<section id="shopping"><h2>買い物</h2><p class="note"><a href="${STOCK_URL}">冷蔵庫のストックを編集</a>（管理者用）</p>${items}<button type="button" class="clear">チェックをすべて外す</button></section>`,
    `<section id="plan"><h2>作る順番</h2>${week.plan.map((p, pi) => `<h3><span class="time">${esc(p.time)}</span>${esc(p.title)}</h3><ul class="rows">${p.tasks.map((t, ti) => taskHtml(t, week, `note-${pi}-${ti}`)).join('\n')}</ul>`).join('\n')}<button type="button" class="clear">チェックをすべて外す</button></section>`,
    `<section id="archive"><h2>ほかの週</h2><ul>${weeks.map((w) => `<li><a href="${base}weeks/${w.weekStart}.html"${w === week ? ' aria-current="page"' : ''}>${w.weekStart.slice(0, 4)}年 ${range(w)}</a><span>${w.days.map((d) => esc(d.name)).join('、')}</span></li>`).join('\n')}</ul></section>`,
    '</main>',
    '<footer><h2>免責事項</h2><p>当サイトのレシピに沿って作った料理を食べて健康被害が生じた場合も、当方は一切の責任を負いません。食材の状態、加熱の具合、アレルギーの有無をご自身で確認し、自己責任でご利用ください。</p></footer>',
    '<dialog id="confirm" aria-labelledby="confirm-text"><form method="dialog"><p id="confirm-text"></p><div class="actions"><button value="cancel" autofocus>キャンセル</button><button value="ok" class="primary">すべて外す</button></div></form></dialog>',
    '</body></html>',
  ].join('\n') + '\n';
}

const files = readdirSync(RECIPES).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
if (!files.length) throw new Error('recipes にレシピがありません');
const weeks = [];
for (const file of files) {
  const week = JSON.parse(readFileSync(join(RECIPES, file), 'utf8'));
  validate(week, file, weeks.slice(-RECENT_WEEKS));
  weeks.push(week);
}
weeks.reverse();
mkdirSync(join(DOCS, 'weeks'), { recursive: true });
for (const week of weeks) writeFileSync(join(DOCS, 'weeks', `${week.weekStart}.html`), pageHtml(week, weeks, '../'));
writeFileSync(join(DOCS, 'index.html'), pageHtml(weeks[0], weeks, './'));
console.log(`OK: ${weeks.length}週分を書き出しました（最新: ${weeks[0].weekStart}）`);
