import { guessCategory } from './quickAdd';

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = n => String(n).padStart(2, '0');
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const TOTAL_LINE_RX = /\b(grand\s*total|net\s*(?:amount|payable)|amount\s*(?:payable|paid|due)|total\s*(?:amount|payable|inr|rs)?|bill\s*amount|paid\s+to|payment\s+successful|debited|credited|total)\b/i;
const NOISE_LINE_RX = /\b(gstin|gst|tin|cin|fssai|invoice\s*no|bill\s*no|receipt\s*no|order\s*id|txn\s*id|transaction\s*id|utr|ref\s*no|phone|mob|mobile|tel|pin|thank\s*you|visit\s*again|powered\s*by|upi\s*id)\b/i;
const CURRENCY_AMT_RX = /(?:₹|rs\.?|inr|\$|usd|€|eur|£|gbp)\s*([\d,]+(?:\.\d{1,2})?)/gi;

function extractDate(text) {
  let y; let m; let d;
  let hit = text.match(/\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (hit) {
    [, y, m, d] = hit.map(Number);
  } else if ((hit = text.match(/\b(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})\b/))) {
    [, d, m, y] = hit.map(Number);
    if (y < 100) y += 2000;
  } else if ((hit = text.match(/\b(\d{1,2})[\s-]([A-Za-z]{3})[a-z]*[\s,-]+(\d{2,4})\b/))) {
    d = Number(hit[1]);
    m = MONTHS[hit[2].toLowerCase()];
    y = Number(hit[3]);
    if (y < 100) y += 2000;
  } else if ((hit = text.match(/\b([A-Za-z]{3})[a-z]*\s+(\d{1,2}),?\s+(\d{4})\b/))) {
    m = MONTHS[hit[1].toLowerCase()];
    d = Number(hit[2]);
    y = Number(hit[3]);
  }

  if (y >= 2000 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
    const dt = new Date(y, m - 1, d);
    if (dt.getMonth() === m - 1 && dt.getDate() === d) return iso(dt);
  }
  return iso(new Date());
}

function numsOnLine(line) {
  const out = [];
  for (const m of line.matchAll(CURRENCY_AMT_RX)) {
    const n = Math.round(Number(m[1].replace(/,/g, '')) * 100) / 100;
    if (Number.isFinite(n) && n > 0 && n <= 1e7) out.push(n);
  }
  if (out.length) return out;
  for (const m of line.matchAll(/\b(\d[\d,]*(?:\.\d{1,2})?)\b/g)) {
    const raw = m[1].replace(/,/g, '');
    // Skip long digit strings like phone numbers, UTRs, or dates.
    if (raw.replace('.', '').length > 7) continue;
    const n = Math.round(Number(raw) * 100) / 100;
    if (Number.isFinite(n) && n >= 1 && n <= 1e7) out.push(n);
  }
  return out;
}

function extractAmount(lines) {
  // 1. Prefer lines with explicit Total / Paid keywords (from bottom up).
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!TOTAL_LINE_RX.test(line)) continue;
    const nums = numsOnLine(line);
    if (nums.length) return nums[nums.length - 1];
  }

  // 2. Otherwise prefer explicit currency-marked amounts anywhere.
  const currencyHits = [];
  lines.forEach(line => {
    for (const m of line.matchAll(CURRENCY_AMT_RX)) {
      const n = Math.round(Number(m[1].replace(/,/g, '')) * 100) / 100;
      if (Number.isFinite(n) && n > 0 && n <= 1e7) currencyHits.push(n);
    }
  });
  if (currencyHits.length) return Math.max(...currencyHits);

  // 3. Fallback: largest clean decimal number on non-noise lines.
  const decimals = [];
  lines.forEach(line => {
    if (NOISE_LINE_RX.test(line)) return;
    for (const m of line.matchAll(/\b(\d[\d,]*\.\d{2})\b/g)) {
      const n = Number(m[1].replace(/,/g, ''));
      if (Number.isFinite(n) && n > 0 && n <= 1e7) decimals.push(n);
    }
  });
  return decimals.length ? Math.max(...decimals) : null;
}

function extractTitle(text, lines, type) {
  const upiHit = text.match(/\b(?:paid\s+to|sent\s+to|received\s+from|to)\s*:?\s*([A-Za-z][A-Za-z0-9 &'.-]{1,45})/i);
  if (upiHit?.[1]) {
    const clean = upiHit[1].split(/\n|@|\b(?:upi|on|at|ref)\b/i)[0].trim();
    if (clean.length >= 2) return clean;
  }

  const header = lines.find(line => {
    if (line.length < 3 || line.length > 50) return false;
    if (NOISE_LINE_RX.test(line) || TOTAL_LINE_RX.test(line)) return false;
    if (/^\d[\d\s/.-]+$/.test(line)) return false;
    return /[A-Za-z]{2,}/.test(line);
  });
  if (header) return header.slice(0, 100);
  return type === 'income' ? 'Scanned receipt' : 'Receipt expense';
}

/**
 * Extracts transaction fields from OCR text produced by Tesseract on a bill or UPI screenshot.
 */
export function parseReceiptText(rawText, customCategories = []) {
  const text = String(rawText || '').trim();
  const lines = text.split(/\r?\n/).map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (!lines.length) return null;

  const type = /\b(received\s+from|credited\s+to\s+your|money\s+received)\b/i.test(text) && !/\bpaid\s+to\b/i.test(text)
    ? 'income'
    : 'expense';

  const amount = extractAmount(lines);
  const title = extractTitle(text, lines, type);
  const date = extractDate(text);
  const txCustom = customCategories.filter(c => c.type === 'expense' || c.type === 'income');
  const category = guessCategory(`${title} ${text}`, type, txCustom);

  return { type, title, amount, category, date };
}
