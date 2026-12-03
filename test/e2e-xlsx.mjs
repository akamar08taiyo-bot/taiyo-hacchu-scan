// 受注簿と見積書の「Excel保存」を、ビルドした dist/ で実際に押して確かめる（Playwright。node --test には含めない）。
//   npm run build && node test/e2e-xlsx.mjs <出力フォルダ>
// 架空のデータ（見本 花子・見本商事）だけを使う。保存した .xlsx は出力フォルダに置くので、
// taiyo-excel-export スキルの validate.py・recalc.py・render.sh で検査・画像にできる。
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {existsSync, mkdirSync, readFileSync} from 'node:fs';
import {extname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const {chromium} = await import('playwright').catch(() => import('/opt/node22/lib/node_modules/playwright/index.mjs'));
const root = fileURLToPath(new URL('../dist', import.meta.url));
const out = process.argv[2] || fileURLToPath(new URL('../dist-xlsx-check', import.meta.url));
mkdirSync(out, {recursive: true});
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
// 日本語のファイル名で保存させる（LANG が C だと「download」になる）
const browser = await chromium.launch({env: {...process.env, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8'}});

/** 受注簿を入れる。products は [商品名, 型番, 定価, 仕切り] の並び。paste なら最初の商品に画像を貼り付ける */
async function fillOrder(page, products, {paste = false} = {}) {
  await page.goto(base);
  await page.waitForTimeout(800);
  const S = '(//section[@aria-label="販売受注簿入力"])[1]';
  const cell = (label) => page.locator(`xpath=${S}//div[contains(concat(' ', @class, ' '), ' sheetCell ')][b[normalize-space()="${label}"]]//*[self::input[not(@type="radio") and not(@type="checkbox")] or self::textarea or self::select]`).first();
  const mgmt = (label) => page.locator(`xpath=${S}//dt[normalize-space()="${label}"]/following-sibling::dd[1]//*[self::input or self::select]`).first();
  await cell('顧客名').fill('見本 花子');
  await cell('住所（任意）').fill('福岡県行橋市中央1-1');
  await cell('電話番号（任意）').fill('0930-00-0000');
  for (const [i, [name, model, list, cost]] of products.entries()) {
    if (paste && i === 0) {
      // 架空のカタログの画面（字と四角だけ）を画像にして貼り付ける
      await page.evaluate(async () => {
        const c = document.createElement('canvas');
        c.width = 480;
        c.height = 320;
        const g = c.getContext('2d');
        g.fillStyle = '#ffffff';
        g.fillRect(0, 0, 480, 320);
        g.fillStyle = '#3b82d6';
        g.fillRect(20, 20, 200, 200);
        g.fillStyle = '#111111';
        g.font = '28px sans-serif';
        g.fillText('見本の商品', 240, 80);
        const blob = await new Promise((done) => c.toBlob(done, 'image/png'));
        const dt = new DataTransfer();
        dt.items.add(new File([blob], 'sample.png', {type: 'image/png'}));
        window.dispatchEvent(new ClipboardEvent('paste', {clipboardData: dt, bubbles: true}));
      });
      await page.waitForTimeout(1500);
    }
    await page.locator(`xpath=${S}//div[contains(@class, "productNameBlock")]/textarea`).first().fill(name);
    await page.locator(`xpath=${S}//table//tbody/tr[1]/td[3]//input`).first().fill(model);
    await mgmt('定価(税抜)').fill(String(list));
    await mgmt('仕切り(税抜)').fill(String(cost));
    if (products.length > 1) {
      await page.getByRole('button', {name: '商品を追加'}).first().click();
      await page.waitForTimeout(300);
    }
  }
}

/** 上の段の「保存」「メール」を押して、出た一覧の項目（「📗 Excelで保存」など）を押す（2026-10-28 から上の段は5つ） */
async function pick(page, menu, item) {
  await page.locator('.actions .actionMenuButton', {hasText: menu}).click();
  await page.getByRole('menuitem', {name: item}).click();
}

/** mailto: を開いた（メールのソフトに渡した）ことを覚える。ブラウザのテストではほかのアプリを開かない */
const catchMailto = () => {
  window.__mailto = [];
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.href.startsWith('mailto:')) return void window.__mailto.push(this.href);
    return click.call(this);
  };
};

/** mailto: を読み戻す */
function readMailto(url) {
  const [head, query] = url.replace(/^mailto:/, '').split('?');
  return {to: head, ...Object.fromEntries(query.split('&').map((kv) => kv.split('=')).map(([k, v]) => [k, decodeURIComponent(v)]))};
}

const save = async (download, name) => {
  const file = join(out, name);
  await download.saveAs(file);
  const bytes = readFileSync(file);
  assert.equal(bytes.subarray(0, 2).toString(), 'PK', `${name} は zip（xlsx）`);
  // 共通の部品の Excel（御見積書）は zip を圧縮しているので、中身の XML を python で取り出してつなぐ
  let text = bytes.toString('utf8');
  if (!text.includes('<worksheet')) text = execFileSync('python3', ['-I', '-c', 'import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1])\nprint("".join(z.read(n).decode("utf8","replace") for n in z.namelist() if n.endswith(".xml")))', file], {encoding: 'utf8', maxBuffer: 1 << 26});
  return {file, text};
};

// 1) 商品2つ（画像つき）：受注簿の Excel（1点1ページ＋集計）
{
  const ctx = await browser.newContext({viewport: {width: 1366, height: 900}, locale: 'ja-JP'});
  await ctx.route('https://cdn.jsdelivr.net/**', (r) => r.abort());
  await ctx.addInitScript(catchMailto);
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  page.on('pageerror', (e) => console.log('pageerror', e.message));
  await fillOrder(page, [['シャワーチェア 見本A', 'A-100', 15800, 9480], ['浴槽台 見本B', 'B-200', 13800, 8280]], {paste: true});
  const [dl] = await Promise.all([page.waitForEvent('download'), pick(page, '保存', '📗 Excelで保存')]);
  const name = dl.suggestedFilename();
  assert.match(name, /^販売受注簿_見本花子_.*\.xlsx$/, name); // PDF保存と同じ名前（拡張子だけ .xlsx）
  const {text} = await save(dl, '受注簿_2点.xlsx');
  assert.match(text, /<sheet name="受注簿"[^>]*\/><sheet name="集計"/);
  assert.match(text, /シャワーチェア 見本A/);
  assert.match(text, /浴槽台 見本B/);
  assert.match(text, /<rowBreaks count="1"/, '2点なので受注簿のシートに改ページが1つ');
  assert.match(text, /xl\/media\/image1\.jpeg/, '貼り付けた画像も入る');
  assert.match(text, /<f>SUM\(/, '集計の合計は式');
  console.log('受注簿（2点）:', name);

  // メール（Excel付き・PDF付き）：パソコンは、添付の Excel・PDF を保存（Excel保存・PDF保存と同じもの）して、メールのソフトで宛先・件名・本文の入った
  // 新しいメールを開く（mailto:）。前の .eml は Edge が「デバイスに問題を起こす可能性があります」と止めた（ユーザーの報告 2026-10-28）
  for (const [i, [item, ext, magic]] of [['📗 Excelでメール', 'xlsx', 'PK'], ['📄 PDFでメール', 'pdf', '%PDF-']].entries()) {
    const [att] = await Promise.all([page.waitForEvent('download', {timeout: 60000}), pick(page, 'メール', item)]);
    assert.match(att.suggestedFilename(), new RegExp(`^販売受注簿_見本花子_.*\\.${ext}$`), att.suggestedFilename());
    await att.saveAs(join(out, `メール_${ext}.${ext}`));
    assert.equal(readFileSync(join(out, `メール_${ext}.${ext}`)).subarray(0, magic.length).toString('latin1'), magic);
    await page.waitForFunction((n) => window.__mailto.length === n, i + 1);
    const url = (await page.evaluate(() => window.__mailto))[i];
    assert.ok(url.length <= 2000, `mailto: は ${url.length} 字（Edge・Chrome は Windows で 2048 字まで）`);
    const mail = readMailto(url);
    assert.equal(mail.subject, '発注依頼（販売受注簿送付）の件 見本 花子様');
    for (const t of ['表題の通り、発注をお願いします。', `販売受注簿を添付しております（${ext === 'pdf' ? 'PDF' : 'Excel'}）。`, '顧客名：見本 花子 様', '・シャワーチェア 見本A（A-100）', '・浴槽台 見本B（B-200）']) assert.ok(mail.body.includes(t), mail.body);
    assert.ok(mail.body.includes('\r\n'), '改行は CRLF');
    console.log(`${item}: OK（添付 ${att.suggestedFilename()}・mailto ${url.length} 字）`);
  }

  // 2) 同じ受注簿から見積書を開き、数量を全角で直してから Excel保存（複数商品の表）
  const [pop] = await Promise.all([ctx.waitForEvent('page'), page.getByRole('button', {name: '見積もり作成'}).click()]);
  await pop.waitForLoadState();
  await pop.waitForTimeout(800);
  await pop.getByRole('button', {name: '✏ 内容を直す'}).click(); // 直せる見積書に切りかえる（初めは共通の御見積書の紙。2026-12-03）
  const qty = pop.locator('[data-field="quantity-0"]');
  await qty.click();
  await pop.keyboard.press('Control+A');
  await pop.keyboard.type('２');
  await pop.locator('[data-field="remarks"]').click();
  await pop.waitForTimeout(300);
  const shown = await pop.evaluate(() => ({amount: document.querySelector('[data-field="saleTotal-0"]').textContent, total: document.querySelector('[data-field="grandTotalTable"]').textContent}));
  assert.equal(shown.amount, '¥25,280');
  const [dl2] = await Promise.all([pop.waitForEvent('download'), pop.locator('#xlsxButton').click()]);
  const {text: est} = await save(dl2, '見積書_複数.xlsx');
  assert.match(dl2.suggestedFilename(), /\.xlsx$/);
  // 申請書・見積書作成（特定福祉用具の販売見積書）と同じ御見積書の Excel（共通の部品 public/taiyo-estimate.js。2026-12-03）
  assert.match(est, /<f>IF\(F\d+\*H\d+,F\d+\*H\d+,""\)<\/f><v>25280<\/v>/, '金額＝数量×単価の式（直した数量で）');
  assert.match(est, new RegExp(`<v>${shown.total.replace(/[^0-9]/g, '')}</v>`), '合計（税込）は見積書の表示と同じ');
  assert.ok(est.includes('見本 花子'), '宛名');
  console.log('見積書（複数）:', dl2.suggestedFilename(), '合計', shown.total);
  await ctx.close();
}

// 3) 商品1つ：単品の見積書（.itemTable）と、1ページの受注簿
{
  const ctx = await browser.newContext({viewport: {width: 1366, height: 900}, locale: 'ja-JP'});
  await ctx.route('https://cdn.jsdelivr.net/**', (r) => r.abort());
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  page.on('pageerror', (e) => console.log('pageerror', e.message));
  await fillOrder(page, [['シャワーチェア 見本A', 'A-100', 15800, 9480]]);
  const [dl] = await Promise.all([page.waitForEvent('download'), pick(page, '保存', '📗 Excelで保存')]);
  const {text} = await save(dl, '受注簿_1点.xlsx');
  assert.doesNotMatch(text, /<sheet name="集計"/, '1点のときは集計のシートなし');
  assert.doesNotMatch(text, /<rowBreaks/, '1ページ');
  const [pop] = await Promise.all([ctx.waitForEvent('page'), page.getByRole('button', {name: '見積もり作成'}).click()]);
  await pop.waitForLoadState();
  await pop.waitForTimeout(800);
  await pop.getByRole('button', {name: '✏ 内容を直す'}).click(); // 直せる見積書に切りかえる（初めは共通の御見積書の紙。2026-12-03）
  const [dl2] = await Promise.all([pop.waitForEvent('download'), pop.locator('#xlsxButton').click()]);
  const {text: est} = await save(dl2, '見積書_単品.xlsx');
  assert.match(est, /シャワーチェア 見本A/);
  assert.match(est, /<v>1264<\/v>/, '消費税＝金額×10%の切り捨て（見積書の表示と同じ）');
  console.log('受注簿（1点）・見積書（単品）: OK');
  await ctx.close();
}

// 4) タブレット（ユーザーの話「タブレットからもおくります」）：共有メニュー（メールのアプリ）に Excel・PDF と件名・本文を渡す（下書きのファイルは保存しない）。
//    Android のタブレットの「PC版サイト」の表示（名前は Linux のパソコン）・iPad（名前はパソコンの Mac と同じ）。
//    ファイルを作っているあいだに押した操作の続きと見なされなくなったとき（iPad の Safari など）は「📤 メールのアプリに渡す」をもう一度押す
for (const [name, userAgent, refuse] of [
  ['android', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36', 0],
  ['ipad', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15', 1],
]) {
  const ctx = await browser.newContext({viewport: {width: 1180, height: 820}, locale: 'ja-JP', userAgent, hasTouch: true});
  await ctx.route('https://cdn.jsdelivr.net/**', (r) => r.abort());
  await ctx.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'maxTouchPoints', {get: () => 5});
    window.__shared = [];
    window.__refuse = 0;
    navigator.canShare = (d) => !!d?.files?.length;
    navigator.share = async (d) => {
      if (window.__refuse-- > 0) throw new DOMException('not allowed', 'NotAllowedError');
      const files = await Promise.all(d.files.map(async (f) => ({name: f.name, type: f.type, head: new TextDecoder().decode((await f.arrayBuffer()).slice(0, 5))})));
      window.__shared.push({title: d.title, text: d.text, files});
    };
  });
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  page.on('pageerror', (e) => console.log('pageerror', e.message));
  let downloaded = false;
  page.on('download', () => (downloaded = true));
  await fillOrder(page, [['シャワーチェア 見本A', 'A-100', 15800, 9480]]);
  for (const [item, ext] of [['📗 Excelでメール', 'xlsx'], ['📄 PDFでメール', 'pdf']]) {
    await page.evaluate((n) => (window.__refuse = n), refuse); // メールごとに、最初の共有を断る
    await pick(page, 'メール', item);
    if (refuse) {
      const again = page.getByRole('dialog', {name: 'メールのアプリに渡す'});
      await again.getByRole('button', {name: '📤 メールのアプリに渡す'}).click({timeout: 60000});
      await again.waitFor({state: 'detached'});
    }
    await page.waitForFunction((n) => window.__shared.length === n, ext === 'xlsx' ? 1 : 2, {timeout: 60000});
  }
  const shared = await page.evaluate(() => window.__shared);
  assert.deepEqual(shared.map((x) => x.files.map((f) => f.head.slice(0, 2))), [['PK'], ['%P']], name);
  assert.match(shared[0].files[0].name, /\.xlsx$/);
  assert.equal(shared[1].files[0].type, 'application/pdf');
  for (const x of shared) {
    assert.equal(x.title, '発注依頼（販売受注簿送付）の件 見本 花子様');
    assert.ok(x.text.includes('・シャワーチェア 見本A（A-100）'), x.text);
  }
  assert.equal(downloaded, false, `${name}：ファイルは保存しない（共有メニューで添付まで渡す）`);
  console.log(`タブレット（${name}）：共有メニューに Excel・PDF を渡す OK`);
  await ctx.close();
}

// 5) 仕切りの入っていない商品があっても、メールは作れる（ユーザーの指示「すべて入力しなくても、メールでとばせるようにする」2026-10-28）。
//    PDF保存は今までどおり「仕切り未入力の商品があります」で止める
{
  const ctx = await browser.newContext({viewport: {width: 1366, height: 900}, locale: 'ja-JP'});
  await ctx.route('https://cdn.jsdelivr.net/**', (r) => r.abort());
  await ctx.addInitScript(catchMailto);
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  page.on('pageerror', (e) => console.log('pageerror', e.message));
  // 2つめの商品は仕切りなし（「商品を追加」は仕切りがないと足さないので、2つめのページに残る）
  await fillOrder(page, [['シャワーチェア 見本A', 'A-100', 15800, 9480], ['浴槽台 見本B', 'B-200', 13800, '']]);
  let downloads = 0;
  page.on('download', () => downloads++);
  await pick(page, '保存', '📄 PDFで保存');
  await page.waitForTimeout(800);
  assert.equal(downloads, 0, 'PDF保存は止める');
  assert.match(await page.locator('.imagePanel .status').innerText(), /仕切り未入力の商品があります/);
  const [att] = await Promise.all([page.waitForEvent('download', {timeout: 60000}), pick(page, 'メール', '📄 PDFでメール')]);
  assert.match(att.suggestedFilename(), /\.pdf$/);
  await page.waitForFunction(() => window.__mailto.length === 1);
  const mail = readMailto((await page.evaluate(() => window.__mailto))[0]);
  assert.ok(mail.body.includes('・浴槽台 見本B（B-200）'), mail.body);
  console.log('仕切りなしの商品があってもメール: OK（PDF保存は止める）');
  await ctx.close();
}

// 6) 見積書の窓の「閉じる」（ユーザーの指示「閉じるボタンがほしい」2026-10-30）：直していなければすぐ閉じる。
//    打ち直し・行の追加のあと保存していなければ聞く（キャンセルなら残る）。PDF保存・Excel保存のあとは聞かない。単品・複数商品の両方
for (const products of [[['シャワーチェア 見本A', 'A-100', 15800, 9480]], [['シャワーチェア 見本A', 'A-100', 15800, 9480], ['浴槽台 見本B', 'B-200', 12000, 7200]]]) {
  const ctx = await browser.newContext({viewport: {width: 1366, height: 900}, locale: 'ja-JP'});
  await ctx.route('https://cdn.jsdelivr.net/**', (r) => r.abort());
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  page.on('pageerror', (e) => console.log('pageerror', e.message));
  await fillOrder(page, products);
  const open = async () => {
    const [pop] = await Promise.all([ctx.waitForEvent('page'), page.getByRole('button', {name: '見積もり作成'}).click()]);
    await pop.waitForLoadState();
    await pop.waitForTimeout(800);
    const asked = [];
    pop.on('dialog', (d) => {
      asked.push(d.message());
      pop.__answer === 'dismiss' ? d.dismiss() : d.accept();
    });
    return {pop, asked};
  };
  // 「閉じる」を押すと窓がすぐ閉じるので、クリックの終わりの確かめより先に窓がなくなることがある（そのときの「閉じた」は正しい）。窓が閉じたかで見る
  const close = (pop) =>
    Promise.all([
      pop.waitForEvent('close', {timeout: 5000}),
      pop.locator('#closeButton').click({noWaitAfter: true}).catch((e) => {
        if (!pop.isClosed()) throw e;
      }),
    ]);
  let {pop, asked} = await open();
  for (const width of [1366, 820, 390]) {
    await pop.setViewportSize({width, height: 700});
    const r = await pop.evaluate(() => ({right: document.querySelector('#closeButton').getBoundingClientRect().right, sw: document.documentElement.scrollWidth}));
    assert.ok(r.right <= width && r.sw <= width, `${width}px で「閉じる」が窓の中・横にはみ出さない`);
  }
  await close(pop);
  assert.equal(asked.length, 0, '直していなければ聞かない');
  ({pop, asked} = await open());
  await pop.getByRole('button', {name: '✏ 内容を直す'}).click(); // 直せる見積書に切りかえる（2026-12-03）
  await pop.locator('[data-field="quantity"], [data-field="quantity-0"]').first().click();
  await pop.keyboard.press('Control+A');
  await pop.keyboard.type('２');
  pop.__answer = 'dismiss';
  await pop.locator('#closeButton').click();
  await pop.waitForTimeout(600);
  assert.equal(asked.length, 1);
  assert.match(asked[0], /保存していません/);
  assert.ok(!pop.isClosed(), 'キャンセルなら閉じない');
  // PDF は受注簿の画面の jsPDF で保存するので、保存は受注簿の画面に来る
  await Promise.all([page.waitForEvent('download', {timeout: 60000}), pop.locator('#pdfButton').click()]);
  await close(pop);
  assert.equal(asked.length, 1, 'PDF保存のあとは聞かない');
  ({pop, asked} = await open());
  await pop.getByRole('button', {name: '✏ 内容を直す'}).click();
  await pop.locator('#addRowButton').click();
  await close(pop);
  assert.equal(asked.length, 1, '行を足したら聞く（OK で閉じる）');
  ({pop, asked} = await open());
  await pop.getByRole('button', {name: '✏ 内容を直す'}).click();
  await pop.locator('#addRemarkButton').click();
  await Promise.all([pop.waitForEvent('download'), pop.locator('#xlsxButton').click()]);
  await close(pop);
  assert.equal(asked.length, 0, 'Excel保存のあとは聞かない');
  assert.ok(!page.isClosed(), '受注簿の画面は残る');
  console.log(`見積書（${products.length === 1 ? '単品' : '複数'}）の閉じる: OK`);
  await ctx.close();
}

await browser.close();
server.close();
console.log('保存したファイル:', out);
