// 複数ページ・集計・見積書の金額を、ビルドした dist/ で実際に操作して確かめる（Playwright。node --test には含めない）。
//   npm run build && node test/e2e-pages.mjs
// 2026-11-17 のコードの読み直しで見つけた不具合の再発防止：
//   ① 全額自己負担のページを見たあと別のページへ戻っても、そのページの給付内訳が変わらない
//   ② 単品の見積書の送料の行は数量1。欄を出入りしても送料が2倍にならない
//   ③ 集計の明細の合計金額(税込)は各ページと同じ。販売合計(税込)は開いているページによらない
//   ④ 複数商品の見積書も、受注簿で打った合計金額(税込)どおり（明細の消費税の和＝消費税）
// 2026-12-13 の全体のデバッグで見つけた不具合の再発防止：
//   ⑤ 入れてある商品のページで「商品を追加」を押しても、同じ商品が2つにならない
//   ⑥ 設定を何も変えずに保存しても、手で打った販売単価は変わらない
//   ⑦ 次の商品のページの書きかけは、ほかのページを見ている間に閉じても残る
//   ⑧ ページが多くても題名・ボタンは1行、長いお知らせでも画像の欄の見出しが潰れない
//   ⑨ 顧客名に「$&」があっても、見積書の窓の題名が崩れない
// 架空のデータ（見本 花子・見本A/B）だけを使う。外への通信はしない。
import {createServer} from 'node:http';
import {existsSync, readFileSync} from 'node:fs';
import {extname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const {chromium} = await import('playwright').catch(() => import('/opt/node22/lib/node_modules/playwright/index.mjs'));
const root = fileURLToPath(new URL('../dist', import.meta.url));
const types = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png', '.webmanifest': 'application/json'};
const server = createServer((req, res) => {
  let p = decodeURIComponent((req.url ?? '/').split('?')[0]).replace(/^\/taiyo-hacchu-scan/, '');
  if (p.endsWith('/')) p += 'index.html';
  const f = join(root, p);
  if (!existsSync(f)) {
    res.writeHead(404);
    return res.end();
  }
  res.writeHead(200, {'content-type': types[extname(f)] ?? 'application/octet-stream'});
  res.end(readFileSync(f));
});
await new Promise((done) => server.listen(0, done));
const base = `http://localhost:${server.address().port}/taiyo-hacchu-scan/`;
const browser = await chromium.launch({env: {...process.env, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8'}});
const errors = [];

async function open(seed, url = base) {
  const ctx = await browser.newContext({viewport: {width: 1366, height: 900}, locale: 'ja-JP'});
  await ctx.route(/^https?:\/\/(?!localhost)/, (r) => r.abort());
  await ctx.addInitScript((s) => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    for (const [k, v] of Object.entries(s)) localStorage.setItem(k, JSON.stringify(v));
  }, seed);
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForTimeout(600);
  return {ctx, page};
}
/** 見えているページの給付内訳（見出し → 金額） */
const benefit = (page) =>
  page.evaluate(() => {
    const dl = document.querySelector('section[aria-label="販売受注簿入力"] .benefitBreakdown');
    return Object.fromEntries([...dl.querySelectorAll('div')].map((d) => [d.querySelector('dt').textContent.trim(), d.querySelector('dd').textContent.trim()]));
  });
const goPage = (page, label) => page.getByRole('navigation', {name: '商品ページ'}).first().getByRole('button', {name: label}).click();
const blank = {createdAt: '2026-11-17', orderType: '販売', rentalStatus: '無', paymentMethod: '集金', customerName: '見本 花子', furigana: '', address: '', tel: '', sales: '', staff: '', purchaser: '', supplier: '', salesOrderNumber: '', orderNumber: '', requester: '', deliveryDate: '', arrivalDate: '', receiptCheck: '', salesDate: '', catalogNumber: '', webCode: '', maker: '', modelNumber: '', color: '', size: '', unit: '台', note: ''};
const page = (over) => ({...blank, productName: '見本A', listPrice: '10000', listPriceTaxIn: '', cost: '6000', taxType: '10%', discountRate: 0, saleUnitPrice: 10000, quantity: 1, shippingFee: 0, ...over});

// ① 特定福祉用具から2点（2点目は今年度の残りが0＝全額自己負担）→ 1ページ目 → 2ページ目 → 1ページ目
{
  const now = Date.now();
  const item = (name, price, balance, b) => ({productName: name, quantity: 1, unit: '台', listPrice: price, cost: Math.round(price * 0.6), saleUnitPrice: price, taxType: '10%', discountRate: 0, totalTaxIn: Math.floor(price * 1.1), careInsuranceBalance: balance, benefit: b});
  const data = {kind: 'taiyo-tokutei-order', v: 1, createdAt: now, saleId: 'e2e-1', title: '見本 花子様 特定福祉用具', customerName: '見本 花子', burdenRatio: 1,
    items: [item('見本A', 4546, 200000, {target: 5000, userBurden: 500, aid: 0, insurerBurden: 4500}), item('見本B', 10000, 0, {target: 0, userBurden: 0, aid: 0, insurerBurden: 0})]};
  const {ctx, page: p} = await open({'taiyo-hacchu-import-v1': data}, `${base}?from=tokutei`);
  await p.getByRole('button', {name: '受注簿に入れる'}).click();
  await p.waitForTimeout(300);
  const first = await benefit(p);
  assert.equal(first['利用者負担額(1割・税込)'], '500円');
  await goPage(p, '2/3');
  await p.waitForTimeout(200);
  assert.equal((await benefit(p))['利用者負担額(1割・税込)'], '11,000円', '2ページ目は全額自己負担');
  await goPage(p, '1/3');
  await p.waitForTimeout(200);
  assert.deepEqual(await benefit(p), first, '1ページ目に戻っても給付内訳は同じ（全額自己負担を持ち越さない）');
  await goPage(p, '3/3'); // 次の商品の空のページにも持ち越さない
  await p.waitForTimeout(200);
  await goPage(p, '1/3');
  await p.waitForTimeout(200);
  assert.deepEqual(await benefit(p), first);
  console.log('① 全額自己負担のページを見たあとも、ほかのページの給付内訳は変わらない: OK');
  await ctx.close();
}

// ② 単品の見積書：数量2・送料500円
{
  const draft = {order: page({quantity: 2, saleUnitPrice: 8000, discountRate: 20, shippingFee: 500}), multiSaved: [], multiPageIndex: 0, image: '', pricing: 2, savedAt: Date.now()};
  const {ctx, page: p} = await open({'hatchu-ai-scan-draft-v1': draft});
  await p.getByRole('button', {name: '続きから入力する'}).click();
  await p.waitForTimeout(300);
  const [pop] = await Promise.all([ctx.waitForEvent('page'), p.getByRole('button', {name: '見積もり作成'}).click()]);
  await pop.waitForLoadState();
  await pop.waitForTimeout(600);
  await pop.getByRole('button', {name: '✏ 内容を直す'}).click(); // 直せる見積書に切りかえる（初めは共通の御見積書の紙。2026-12-03）
  const ship = () => pop.evaluate(() => [...document.querySelectorAll('tr.shippingRow td')].slice(1).map((td) => td.textContent.trim()).join(' | '));
  const total = () => pop.evaluate(() => document.querySelector('.totalValue').textContent.trim());
  assert.equal(await ship(), '1 | ¥500 | ¥500 | ¥50');
  const before = await total();
  await pop.locator('tr.shippingRow [data-field="shippingUnitPrice"]').click();
  await pop.locator('tr.shippingRow [data-field="shippingQuantity"]').click();
  await pop.locator('.toolbar').click({position: {x: 5, y: 5}});
  await pop.waitForTimeout(200);
  assert.equal(await ship(), '1 | ¥500 | ¥500 | ¥50', '欄を出入りしても送料は変わらない');
  assert.equal(await total(), before);
  assert.match(before, /18,150/);
  console.log('② 単品の見積書の送料の行は数量1・出入りしても変わらない: OK');
  await ctx.close();
}

// ③ 集計：見本A（8%・送料500円）・見本B（10%・送料なし）
{
  const a = page({productName: '見本A', taxType: '8%', shippingFee: 500, _multiId: 'a'});
  const b = page({productName: '見本B', taxType: '10%', _multiId: 'b'});
  const draft = {order: a, multiSaved: [a, b], multiPageIndex: 0, image: '', pricing: 2, savedAt: Date.now()};
  const {ctx, page: p} = await open({'hatchu-ai-scan-draft-v1': draft});
  await p.getByRole('button', {name: '続きから入力する'}).click();
  await p.waitForTimeout(400);
  const summary = () => p.evaluate(() => {
    const s = document.querySelector('.multiSummarySheet');
    const rows = [...s.querySelectorAll('.multiSummaryTable tbody tr')].map((tr) => [...tr.children].map((td) => td.textContent.trim()));
    const mg = Object.fromEntries([...s.querySelectorAll('.multiSummaryManagement th')].map((th) => [th.textContent.trim(), th.nextElementSibling.textContent.trim()]));
    return {rows, mg};
  });
  const s1 = await summary();
  assert.equal(s1.rows[0][8], '11,350円', '見本A：10,800円＋送料550円（送料の税は10%）＝受注簿の合計金額(税込)');
  assert.equal(s1.rows[1][8], '11,000円');
  assert.equal(s1.mg['送料込み合計(税込)'], '22,350円', '明細の和＝送料込み合計(税込)');
  assert.equal(s1.mg['販売合計(税込)'], '21,800円', '10,800円＋11,000円');
  await goPage(p, '2/3');
  await p.waitForTimeout(300);
  assert.equal((await summary()).mg['販売合計(税込)'], '21,800円', '開いているページの税区分によらない');
  console.log('③ 集計の金額は各ページと同じ・販売合計(税込)は開いているページによらない: OK');
  await ctx.close();
}

// ④ 複数商品の見積書：受注簿で割り切れない合計金額(税込)を打ったページ（見本A 8,810円）があっても、明細の消費税の和＝消費税・合計＝受注簿の合計
{
  const a = page({productName: '見本A', saleUnitPrice: 8009, discountRate: 19.91, manualGrandTotalTaxIn: '8810', _multiId: 'a'});
  const b = page({productName: '見本B', saleUnitPrice: 8000, discountRate: 20, _multiId: 'b'});
  const draft = {order: a, multiSaved: [a, b], multiPageIndex: 0, image: '', pricing: 2, savedAt: Date.now()};
  const {ctx, page: p} = await open({'hatchu-ai-scan-draft-v1': draft});
  await p.getByRole('button', {name: '続きから入力する'}).click();
  await p.waitForTimeout(400);
  const [pop] = await Promise.all([ctx.waitForEvent('page'), p.getByRole('button', {name: '見積もり作成'}).click()]);
  await pop.waitForLoadState();
  await pop.waitForTimeout(600);
  await pop.getByRole('button', {name: '✏ 内容を直す'}).click(); // 直せる見積書に切りかえる（初めは共通の御見積書の紙。2026-12-03）
  const yen = (t) => Number(String(t).replace(/[^0-9]/g, '')) || 0;
  const read = () => pop.evaluate(() => ({
    taxes: [...document.querySelectorAll('.estimateItemsTable [data-field^="tax-"]')].map((e) => e.textContent.trim()),
    tax: document.querySelector('[data-field="taxTable"]')?.textContent.trim(),
    total: document.querySelector('[data-field="grandTotalTable"]')?.textContent.trim(),
  }));
  const r1 = await read();
  assert.equal(yen(r1.total), 17610, '受注簿の合計 8,810円＋8,800円');
  assert.equal(r1.taxes.map(yen).reduce((x, y) => x + y, 0), yen(r1.tax), '明細の消費税の和＝消費税');
  // 打ち直しても受注簿で打った合計の1円が消えない（数量の欄を出入りする）
  await pop.locator('.estimateItemsTable [data-field^="saleTotal-"]').first().click();
  await pop.locator('.toolbar').click({position: {x: 5, y: 5}});
  await pop.waitForTimeout(200);
  assert.equal(yen((await read()).total), 17610);
  // 共通の御見積書（紙・印刷・PDF・Excel）も同じ合計（2026-12-03）。「✔ 直し終わる」で紙に戻ると、紙の御見積合計も同じ
  const kit = await pop.evaluate(() => window.TaiyoEstimate.totals(window.opener.__taiyoKitDoc(document)));
  assert.equal(kit.total, 17610, JSON.stringify(kit));
  assert.equal(kit.taxTotal, yen(r1.tax));
  await pop.getByRole('button', {name: '✔ 直し終わる'}).click();
  assert.ok(await pop.locator('#kitView').isVisible());
  assert.match(await pop.locator('#kitView').innerText(), /17,610/);
  console.log('④ 複数商品の見積書：手入力の合計があっても明細の和＝消費税・合計: OK');
  await ctx.close();
}

// ここから 2026-12-13 の全体のデバッグで見つけた不具合の再発防止
const S = '(//section[@aria-label="販売受注簿入力"])[1]';
const mgmt = (p, label) => p.locator(`xpath=${S}//dt[normalize-space()="${label}"]/following-sibling::dd[1]//*[self::input or self::select]`).first();
const productName = (p) => p.locator(`xpath=${S}//div[contains(@class, "productNameBlock")]/textarea`).first();
const navText = async (p) => (await p.getByRole('navigation', {name: '商品ページ'}).first().innerText()).replace(/\s+/g, ' ').trim();
const summaryNames = (p) => p.evaluate(() => [...document.querySelectorAll('.multiSummarySheet .multiSummaryTable tbody tr')].map((tr) => tr.children[0].textContent.trim()));

// ⑤ 入れてある商品のページ（1/3）で「商品を追加」を押しても、同じ商品が2つにならない（次の商品を入れるページへ移るだけ）
// ⑦ 次の商品のページの書きかけは、入れてある商品のページを見ている間に閉じても残る
{
  const a = page({productName: '見本A', _multiId: 'a'});
  const b = page({productName: '見本B', _multiId: 'b'});
  const draft = {order: a, multiSaved: [a, b], multiPageIndex: 0, image: '', pricing: 2, savedAt: Date.now()};
  const {ctx, page: p} = await open({'hatchu-ai-scan-draft-v1': draft});
  await p.getByRole('button', {name: '続きから入力する'}).click();
  await p.waitForTimeout(300);
  await p.getByRole('button', {name: '商品を追加'}).first().click();
  await p.waitForTimeout(300);
  assert.equal(await navText(p), '1/3 2/3 3/3', 'ページは増えない');
  assert.deepEqual(await summaryNames(p), ['見本A', '見本B'], '見本A が2つにならない');
  assert.equal(await productName(p).inputValue(), '', '次の商品を入れるページ（3/3）に移る');
  console.log('⑤ 入れてある商品のページで「商品を追加」を押しても、同じ商品が2つにならない: OK');

  await productName(p).fill('見本C 書きかけ');
  await goPage(p, '1/3');
  await p.waitForTimeout(1000); // 下書きの保存（600ms）を待つ
  await p.reload();
  await p.waitForTimeout(600);
  await p.getByRole('button', {name: '続きから入力する'}).click();
  await p.waitForTimeout(300);
  assert.equal(await productName(p).inputValue(), '見本A', '閉じる前に見ていたページ');
  await goPage(p, '3/3');
  await p.waitForTimeout(200);
  assert.equal(await productName(p).inputValue(), '見本C 書きかけ', '次の商品のページの書きかけが残っている');
  console.log('⑦ 次の商品のページの書きかけは、ほかのページを見ている間に閉じても残る: OK');
  await ctx.close();
}

// ⑥ 設定を何も変えずに「保存」しても、手で打った販売単価は変わらない。割引率を変えて保存したら、その率で作り直す
{
  const draft = {order: page({saleUnitPrice: 7500, discountRate: 25}), multiSaved: [], multiPageIndex: 0, image: '', pricing: 2, savedAt: Date.now()};
  const {ctx, page: p} = await open({'hatchu-ai-scan-draft-v1': draft});
  await p.getByRole('button', {name: '続きから入力する'}).click();
  await p.waitForTimeout(300);
  assert.equal(await mgmt(p, '販売単価(税抜)').inputValue(), '7500');
  await p.getByRole('button', {name: '⚙ 設定'}).click();
  await p.getByRole('button', {name: '保存', exact: true}).click();
  await p.waitForTimeout(300);
  assert.equal(await mgmt(p, '販売単価(税抜)').inputValue(), '7500', '何も変えずに保存 → 販売単価はそのまま');
  assert.equal(await mgmt(p, '送料込合計(税込)').inputValue(), '8250');
  await p.getByRole('button', {name: '⚙ 設定'}).click();
  await p.locator('xpath=//label[contains(., "割引率で計算")]//input[@type="number"]').fill('10');
  await p.getByRole('button', {name: '保存', exact: true}).click();
  await p.waitForTimeout(300);
  assert.equal(await mgmt(p, '販売単価(税抜)').inputValue(), '9000', '割引率を変えて保存 → その率で作り直す（今までどおり）');
  console.log('⑥ 設定を何も変えずに保存しても、手で打った販売単価は変わらない: OK');
  await ctx.close();
}

// ⑧ ページが多い（住宅改修の部材12点）とき：題名・「商品を追加」「このページを削除」は1行のまま、ページの切り替えは枠の中で折り返す。
//    長いお知らせ（仕切り未入力）が出ても、画像の欄の見出しが1文字幅に潰れず、文が切れない（1366px・1024px・390px）
for (const viewport of [{width: 1366, height: 900}, {width: 1024, height: 768}, {width: 390, height: 844}]) {
  const items = Array.from({length: 12}, (_, i) => ({productName: `見本の部材${i + 1}`, modelNumber: `M-${i + 1}`, quantity: i + 1, unit: '本', listPrice: 1000, cost: i === 5 ? '' : 600}));
  const data = {kind: 'taiyo-jutaku-order', v: 1, createdAt: Date.now(), customerName: '見本 花子', items};
  const {ctx, page: p} = await open({'taiyo-hacchu-import-v1': data}, `${base}?from=jutaku`);
  await p.setViewportSize(viewport);
  await p.getByRole('button', {name: '受注簿に入れる'}).click();
  await p.waitForTimeout(300);
  await p.getByRole('button', {name: '🖨 印刷'}).click(); // 仕切り未入力の部材があるので、長いお知らせが出る
  await p.waitForTimeout(300);
  const m = await p.evaluate(() => {
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return {left: r.left, right: r.right, height: r.height};
    };
    const row = document.querySelector('section[aria-label="販売受注簿入力"] .orderTitleWithAdd');
    const sheet = row.closest('.orderEntrySheet').getBoundingClientRect();
    const status = document.querySelector('.imagePanel .panelHead .status');
    const panel = document.querySelector('.imagePanel').getBoundingClientRect();
    return {
      title: box(row.querySelector('h2')), nav: box(row.querySelector('nav')), add: box(row.querySelector('.addProductNearTitle')), del: box(row.querySelector('.deleteProductNearTitle')),
      sheet: {left: sheet.left, right: sheet.right}, status: {text: status.textContent, ...box(status)}, heading: box(document.querySelector('.imagePanel .panelHead h2')), panel: {left: panel.left, right: panel.right},
      page: {scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth},
    };
  });
  const w = viewport.width;
  assert.ok(m.title.height < 40, `${w}px: 題名は1行（高さ ${m.title.height}）`);
  assert.ok(m.add.height < 50 && m.del.height < 50, `${w}px: 「商品を追加」「このページを削除」は1行（高さ ${m.add.height}・${m.del.height}）`);
  for (const [name, b] of [['題名', m.title], ['ページの切り替え', m.nav], ['商品を追加', m.add], ['このページを削除', m.del]]) {
    assert.ok(b.left >= m.sheet.left - 1 && b.right <= m.sheet.right + 1, `${w}px: ${name}は受注簿の枠の中（${b.left}〜${b.right}／枠 ${m.sheet.left}〜${m.sheet.right}）`);
  }
  assert.match(m.status.text, /^仕切り未入力の商品があります/);
  assert.ok(m.heading.height < 40, `${w}px: 見出し「画像」は横に1行（高さ ${m.heading.height}）`);
  assert.ok(m.status.right <= m.panel.right && m.status.left >= m.panel.left, `${w}px: お知らせは画像の欄の中（切れない）`);
  assert.ok(m.page.scroll <= m.page.client, `${w}px: 横にはみ出さない`);
  await ctx.close();
}
console.log('⑧ ページが多くても題名・ボタンは1行・長いお知らせでも見出しが潰れない（1366・1024・390px）: OK');

// ⑨ 顧客名に「$&」があっても、見積書の窓の題名（PDF・Excel の名前）が崩れない
{
  const draft = {order: page({customerName: '見本 $& 花子'}), multiSaved: [], multiPageIndex: 0, image: '', pricing: 2, savedAt: Date.now()};
  const {ctx, page: p} = await open({'hatchu-ai-scan-draft-v1': draft});
  await p.getByRole('button', {name: '続きから入力する'}).click();
  await p.waitForTimeout(300);
  const [pop] = await Promise.all([ctx.waitForEvent('page'), p.getByRole('button', {name: '見積もり作成'}).click()]);
  await pop.waitForLoadState();
  assert.equal(await pop.title(), '見本 $& 花子御見積');
  console.log('⑨ 顧客名に「$&」があっても見積書の窓の題名が崩れない: OK');
  await ctx.close();
}

await browser.close();
server.close();
assert.deepEqual(errors, [], 'ページのエラーなし');
console.log('ok: e2e-pages');
