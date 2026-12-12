'use strict';
/* Amount in words, English and Arabic, for SAR + halalas. */

const EN_ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
  'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen',
  'Eighteen', 'Nineteen'];
const EN_TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function enChunk(n) {
  let s = '';
  if (n >= 100) { s += EN_ONES[Math.floor(n / 100)] + ' Hundred'; n %= 100; if (n) s += ' '; }
  if (n >= 20) { s += EN_TENS[Math.floor(n / 10)]; n %= 10; if (n) s += '-' + EN_ONES[n]; }
  else if (n > 0) s += EN_ONES[n];
  return s;
}

function enNum(n) {
  n = Math.floor(Math.abs(n));
  if (n === 0) return 'Zero';
  const groups = [[1e9, 'Billion'], [1e6, 'Million'], [1e3, 'Thousand']];
  let out = [];
  for (const [v, label] of groups) {
    if (n >= v) { out.push(enChunk(Math.floor(n / v)) + ' ' + label); n %= v; }
  }
  if (n > 0) out.push(enChunk(n));
  return out.join(' ');
}

const AR_ONES = ['', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة',
  'عشرة', 'أحد عشر', 'اثنا عشر', 'ثلاثة عشر', 'أربعة عشر', 'خمسة عشر', 'ستة عشر',
  'سبعة عشر', 'ثمانية عشر', 'تسعة عشر'];
const AR_TENS = ['', '', 'عشرون', 'ثلاثون', 'أربعون', 'خمسون', 'ستون', 'سبعون', 'ثمانون', 'تسعون'];
const AR_HUND = ['', 'مائة', 'مائتان', 'ثلاثمائة', 'أربعمائة', 'خمسمائة', 'ستمائة', 'سبعمائة',
  'ثمانمائة', 'تسعمائة'];

function arChunk(n) {
  const parts = [];
  if (n >= 100) { parts.push(AR_HUND[Math.floor(n / 100)]); n %= 100; }
  if (n >= 20) {
    const t = AR_TENS[Math.floor(n / 10)], o = n % 10;
    parts.push(o ? AR_ONES[o] + ' و' + t : t);
  } else if (n > 0) parts.push(AR_ONES[n]);
  return parts.join(' و');
}

function arNum(n) {
  n = Math.floor(Math.abs(n));
  if (n === 0) return 'صفر';
  const out = [];
  const push = (count, one, two, plural) => {
    if (!count) return;
    if (count === 1) out.push(one);
    else if (count === 2) out.push(two);
    else if (count <= 10) out.push(arChunk(count) + ' ' + plural);
    else out.push(arChunk(count) + ' ' + one);
  };
  const bn = Math.floor(n / 1e9); n %= 1e9;
  const mn = Math.floor(n / 1e6); n %= 1e6;
  const th = Math.floor(n / 1e3); n %= 1e3;
  push(bn, 'مليار', 'ملياران', 'مليارات');
  push(mn, 'مليون', 'مليونان', 'ملايين');
  push(th, 'ألف', 'ألفان', 'آلاف');
  if (n > 0) out.push(arChunk(n));
  return out.join(' و');
}

/* "Saudi Riyal Twenty-Two Thousand Three Hundred Thirty-Eight and Seventy-Five Halalas" */
function amountWordsEn(amount) {
  const neg = amount < 0;
  const cents = Math.round(Math.abs(amount) * 100);
  const riyals = Math.floor(cents / 100), hal = cents % 100;
  let s = 'Saudi Riyal ' + enNum(riyals);
  s += hal ? ' and ' + enNum(hal) + ' Halalas' : ' Only';
  return (neg ? 'Minus ' : '') + s;
}

function amountWordsAr(amount) {
  const neg = amount < 0;
  const cents = Math.round(Math.abs(amount) * 100);
  const riyals = Math.floor(cents / 100), hal = cents % 100;
  let s = 'فقط ' + arNum(riyals) + ' ريال سعودي';
  if (hal) s += ' و' + arNum(hal) + ' هللة';
  s += ' لا غير';
  return (neg ? 'سالب ' : '') + s;
}

const money = (n) => (Math.round((Number(n) || 0) * 100) / 100)
  .toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

module.exports = { amountWordsEn, amountWordsAr, enNum, arNum, money };
