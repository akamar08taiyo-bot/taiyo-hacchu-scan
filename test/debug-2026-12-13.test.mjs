// 2026-12-13 の全体のデバッグで見つけた不具合の再発防止（ブラウザでの確かめは test/e2e-pages.mjs の⑤〜⑨）
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/main.jsx", import.meta.url), "utf8");
const styles = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

/** styles.css の、そのセレクタだけの指定（@media の外の最初のもの）の中身 */
const rule = (selector) => {
  const at = styles.indexOf(`\n${selector} {`);
  assert.ok(at >= 0, `${selector} の指定がある`);
  return styles.slice(at, styles.indexOf("}", at));
};

test("設定の保存：販売金額の作り方を変えたときだけ、開いている商品の販売単価を作り直す", () => {
  const line = source.split("\n").find((l) => l.startsWith("function pricingSettingsChanged("));
  assert.ok(line, "pricingSettingsChanged がある");
  const changed = new Function(`${line}\nreturn pricingSettingsChanged;`)();
  const base = { pricingMode: "discount", defaultDiscountRate: 20, costMarkupRate: 25, salesPeople: ["見本"] };
  // 営業名を足しただけ・何も変えずに保存 → 作り直さない（前は手で打った販売単価 7,500円が設定の2割引き 8,000円に戻った）
  assert.equal(changed(base, { ...base, salesPeople: ["見本", "見本2"] }), false);
  assert.equal(changed(base, { ...base, defaultDiscountRate: "20", costMarkupRate: "25" }), false, "数字が文字で届いても同じ");
  assert.equal(changed({}, base), false, "初めの設定（値なし）と同じ率");
  // 作り方・率を変えた → 作り直す（今までどおり）
  assert.equal(changed(base, { ...base, defaultDiscountRate: 15 }), true);
  assert.equal(changed(base, { ...base, costMarkupRate: 30 }), true);
  assert.equal(changed(base, { ...base, pricingMode: "profit" }), true);
  // 保存の処理がこの判定を通す
  assert.match(source, /pricingChanged=pricingSettingsChanged\(n,a\);r\(a\),localStorage\.setItem\(ze,JSON\.stringify\(a\)\),pricingChanged&&t\(e=>\{/);
});

test("「商品を追加」：入れてある商品のページを見ているときは、同じ商品をもう1つ足さない", () => {
  assert.match(source, /function addProduct\(\)\{if\(multiPageIndex<multiSaved\.length\)\{goMultiPage\(multiSaved\.length\);return\}/);
});

test("見積書の窓の題名：顧客名に「$&」などがあっても、置きかえの記号として読まない", () => {
  assert.match(source, /html\.replace\(\/<title>\[\^<\]\*<\\\/title>\/, \(\) => '<title>' \+ simpleEstimateEscape\(custName \|\| 'お客様'\) \+ '御見積<\/title>'\)/);
  // 同じ書き方で確かめる（文字列のままだと「$&」が元の題名に置きかわる）
  const html = "<title>御見積書</title>";
  const name = "見本 $& 花子";
  assert.equal(html.replace(/<title>[^<]*<\/title>/, () => `<title>${name}御見積</title>`), "<title>見本 $& 花子御見積</title>");
});

test("ページが多いときは、ページの切り替えを折り返す（題名・「商品を追加」「このページを削除」は1行のまま）", () => {
  assert.match(rule(".multiPageNav"), /flex-wrap: wrap;/);
  assert.match(rule(".multiPageNav"), /min-width: 0;/);
  assert.match(rule(".orderTitleWithAdd h2"), /white-space: nowrap;/);
  assert.match(rule(".addProductNearTitle"), /white-space: nowrap;/);
  assert.match(rule(".deleteProductNearTitle"), /white-space: nowrap;/);
});

test("画像の欄の見出しの横のお知らせ：長い文は折り返す（見出しを1文字幅に潰さない）", () => {
  const status = rule(".status");
  assert.doesNotMatch(status, /white-space: nowrap/);
  assert.match(status, /flex: 0 0 auto;/);
  assert.match(status, /max-width: calc\(100% - 106px\);/);
  // お知らせの指定は1か所（ほかの所で1行に戻していない）
  assert.doesNotMatch(styles.replace(status, ""), /\.status \{[^}]*white-space/);
});
