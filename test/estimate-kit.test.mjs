// 見積書の窓の中身 → 共通の御見積書の部品の doc（src/lib/estimateKit.mjs。2026-12-03）。架空の値だけ
import test from 'node:test';
import assert from 'node:assert/strict';
import {kitDate, kitDocFromEstimate, kitIssuer} from '../src/lib/estimateKit.mjs';

const est = {
  client: [{name: '見本 花子'}, {name: ''}],
  honorific: '様',
  meta: [['見積番号', '—'], ['発行日', '2026年12月3日']],
  conditions: [['見積有効期限', 'お見積日より30日間'], ['お支払条件', '月末締め翌月末払い'], ['納期', 'ご注文後、通常2〜3営業日']],
  company: ['太陽シルバーサービス㈱', '見本営業所'],
  office: [[{t: '〒800-0000'}], [{t: '福岡県見本市1-2-3'}], [{t: 'TEL 000-000-0000'}], [{t: 'FAX 000-000-0001'}], [], [{t: '所長　見本 所長'}], [{t: '担当　見本 担当'}]],
  rows: [
    {name: '見本 マット / AB-1', sub: '定価7,000円（税抜）', qty: '１', unit: '¥4,900', amount: '¥4,900', tax: '¥490', rate: 0.1},
    {name: '送料', sub: '', qty: '1', unit: '¥500', amount: '¥500', tax: '¥50', rate: 0.1},
  ],
  summary: [{label: '合計（税込）', value: '¥5,941'}],
  remarks: ['本見積書の記載金額（合計）は、消費税込みの金額となっております。'],
};

test('窓の中身を共通の doc に（宛名・日付・条件・会社・明細・備考）', () => {
  const d = kitDocFromEstimate(est);
  assert.equal(d.name, '見本 花子');
  assert.equal(d.honorific, '様');
  assert.equal(d.quoteNo, '');
  assert.equal(d.date, '2026-12-03');
  assert.equal(d.payment, '月末締め翌月末払い');
  assert.equal(d.validity, 'お見積日より30日間');
  assert.deepEqual(d.issuer, {company: '太陽シルバーサービス㈱', office: '見本営業所', postal: '800-0000', address: '福岡県見本市1-2-3', tel: '000-000-0000', fax: '000-000-0001', manager: '見本 所長', staff: '見本 担当', regNo: 'T1290001044462'});
  assert.deepEqual(d.items[0], {lines: ['見本 マット / AB-1', '定価7,000円（税抜）'], rate: '10%', qty: 1, price: 4900, amount: 4900, tax: 491}); // 消費税は下のテスト（合計の差）
  assert.deepEqual(d.notes, ['納期：ご注文後、通常2〜3営業日', '本見積書の記載金額（合計）は、消費税込みの金額となっております。']);
});

test('窓で打ち直した合計（税込）との差は、消費税のいちばん大きい行で受け持つ', () => {
  const d = kitDocFromEstimate(est);
  assert.equal(d.items[0].tax, 491); // 4900+491+500+50 = 5941
  assert.equal(d.items[1].tax, 50);
});

test('日付・会社の欄の読み方', () => {
  assert.equal(kitDate('2026/1/5'), '2026-01-05');
  assert.equal(kitDate(''), '');
  assert.equal(kitIssuer([], ['TEL：1', '登録番号 T0000000000000']).regNo, 'T0000000000000');
});

test('どの行も非課税の見積書で打ち直した合計は、金額のいちばん大きい行で受け持つ（差を捨てない）', () => {
  const d = kitDocFromEstimate({
    client: [{name: '見本 花子'}],
    rows: [
      {name: '見本の歩行器', qty: '1', unit: '10000', amount: '10000', tax: '0', rate: '0'},
      {name: '見本の杖', qty: '1', unit: '3000', amount: '3000', tax: '0', rate: '0'},
    ],
    summary: [{label: '合計（税込）', value: '12,999'}],
  });
  assert.equal(d.items.every((i) => i.rate === '非課税'), true);
  assert.equal(d.items.reduce((a, i) => a + i.amount + (i.tax || 0), 0), 12999);
  assert.equal(d.items[0].amount, 9999);
});
