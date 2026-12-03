// 見積書の窓（単品・複数商品）の中身を、太陽ポータルで共通の御見積書の部品（public/taiyo-estimate.js・window.TaiyoEstimate）の doc にする。
// ユーザーの指示「販売受注簿作成ツールでも、申請書作成アプリと全く同じ、色合いや配置などにする。申請書作成アプリの見積書式が最もわかりやすい」2026-12-03。
// 窓の中身は estimateXlsx.mjs の readEstimateDoc で読む（打ち直した値もそのまま）。金額・消費税は窓の値をそのまま使い、計算し直さない。

import {estimateNumber} from './estimateXlsx.mjs';

const num = (s) => estimateNumber(s) ?? NaN;
const rateOf = (r) => (r === 0 ? '非課税' : Math.abs(r - 0.08) < 1e-9 ? '8%' : '10%');

/** 「2026年12月3日」「2026/12/3」→ 2026-12-03（読めなければ空） */
export function kitDate(s) {
  const m = /(\d{4})\D+(\d{1,2})\D+(\d{1,2})/.exec(String(s ?? '').normalize('NFKC'));
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : '';
}

/** 会社の欄の行（〒…・住所・TEL・FAX・登録番号・所長・担当）を issuer に */
export function kitIssuer(company, officeLines) {
  const is = {company: company[0] || '太陽シルバーサービス㈱', office: company[1] || ''};
  for (const raw of officeLines) {
    const l = (Array.isArray(raw) ? raw.map((r) => r.t).join('') : String(raw ?? '')).trim();
    if (!l) continue;
    let m;
    if ((m = /^〒\s*(.+)$/.exec(l))) is.postal = m[1].trim();
    else if ((m = /^TEL[\s:：]*(.+)$/i.exec(l))) is.tel = m[1].trim();
    else if ((m = /^FAX[\s:：]*(.+)$/i.exec(l))) is.fax = m[1].trim();
    else if ((m = /^登録番号[\s:：]*(.+)$/.exec(l))) is.regNo = m[1].trim();
    else if ((m = /^所長[\s　:：]*(.+)$/.exec(l))) is.manager = m[1].trim();
    else if ((m = /^担当[\s　:：]*(.+)$/.exec(l))) is.staff = m[1].trim();
    else if (!is.address) is.address = l;
    else is.address += `　${l}`;
  }
  if (!is.regNo) is.regNo = 'T1290001044462';
  return is;
}

/** readEstimateDoc の結果 → TaiyoEstimate の doc */
export function kitDocFromEstimate(est) {
  const meta = Object.fromEntries((est.meta || []).map(([k, v]) => [String(k || '').trim(), String(v || '').trim()]));
  const cond = Object.fromEntries((est.conditions || []).map(([k, v]) => [String(k || '').trim(), String(v || '').trim()]));
  const name = (est.client || []).map((c) => String(c.name || '').trim()).filter(Boolean).join('　');
  const items = [];
  for (const r of est.rows || []) {
    const qty = num(r.qty);
    const price = num(r.unit);
    const amount = num(r.amount);
    const tax = num(r.tax);
    if (!String(r.name || '').trim() && !Number.isFinite(amount)) continue;
    const it = {lines: [String(r.name || '').trim(), ...String(r.sub || '').split('\n').map((s) => s.trim()).filter(Boolean)], rate: rateOf(Number(r.rate))};
    if (Number.isFinite(qty)) it.qty = qty;
    if (Number.isFinite(price)) it.price = price;
    if (Number.isFinite(amount)) it.amount = amount;
    else if (Number.isFinite(qty) && Number.isFinite(price)) it.amount = Math.round(qty * price);
    if (Number.isFinite(tax)) it.tax = tax;
    items.push(it);
  }
  // 窓の「合計（税込）」を打ち直していれば、その差は消費税のいちばん大きい行で受け持つ（窓と1円も違わないように）
  const shownTotal = num((est.summary || []).find((s) => /合計/.test(s.label || ''))?.value ?? est.totalValue);
  const sum = items.reduce((a, i) => a + (i.amount || 0) + (i.tax || 0), 0);
  const priced = items.filter((i) => Number.isFinite(i.tax) && i.rate !== '非課税');
  if (Number.isFinite(shownTotal) && shownTotal !== sum) {
    if (priced.length) {
      const big = priced.reduce((a, b) => (b.tax > a.tax ? b : a));
      big.tax += shownTotal - sum;
    } else {
      // どの行も非課税（消費税のない見積書）は、金額のいちばん大きい行で受け持つ（前は差を捨てて、窓の合計と印刷の合計がちがった。2026-12-03 のデバッグ）
      const withAmount = items.filter((i) => Number.isFinite(i.amount));
      if (withAmount.length) withAmount.reduce((a, b) => (b.amount > a.amount ? b : a)).amount += shownTotal - sum;
    }
  }
  const notes = [];
  if (cond['納期']) notes.push(`納期：${cond['納期']}`);
  for (const l of est.remarks || []) if (String(l || '').trim()) notes.push(String(l).trim());
  const quoteNo = meta['見積番号'] && !/^[—\-–ー]+$/.test(meta['見積番号']) ? meta['見積番号'] : '';
  return {
    name,
    honorific: String(est.honorific || '様').trim() || '様',
    quoteNo,
    date: kitDate(meta['発行日']),
    payment: cond['お支払条件'] || undefined,
    validity: cond['見積有効期限'] || undefined,
    issuer: kitIssuer(est.company || [], est.office || []),
    items,
    notes,
    tax: 'lineFloor',
    maxPages: 10,
  };
}
