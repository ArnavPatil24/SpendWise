// Parses bank/UPI transaction SMS alerts in memory without persisting raw SMS text.

const EXPENSE_RULES = [
  ['Food & dining', /\b(swiggy|zomato|lunch|dinner|breakfast|coffee|cafe|chai|tea|restaurant|pizza|burger|biryani|snacks?|groceries|grocery|food|dominos|mcdonalds?|kfc|starbucks|bigbasket|blinkit|zepto|instamart|dining)\b/i],
  ['Transport', /\b(uber|ola|rapido|auto|rickshaw|metro|bus|train|irctc|petrol|diesel|fuel|cab|taxi|parking|toll|fastag)\b/i],
  ['Shopping', /\b(amazon|flipkart|myntra|shopping|clothes|shoes|mall|meesho|ajio|nykaa|dmart|reliance)\b/i],
  ['Entertainment', /\b(movie|movies|cinema|pvr|inox|game|gaming|concert|bookmyshow)\b/i],
  ['Bills & utilities', /\b(rent|electricity|wifi|broadband|internet|bill|recharge|gas|jio|airtel|vi|bsnl|postpaid|prepaid|maintenance|emi|insurance)\b/i],
  ['Health', /\b(doctor|medicine|medicines|pharmacy|medical|hospital|gym|clinic|dentist|apollo|medplus|1mg|pharmeasy)\b/i],
  ['Education', /\b(fees?|tuition|course|udemy|coursera|books?|exam|stationery|college)\b/i],
  ['Travel', /\b(flight|hotel|trip|vacation|airbnb|makemytrip|goibibo|resort|ticket|indigo|vistara)\b/i],
  ['Subscriptions', /\b(netflix|spotify|prime|hotstar|subscription|icloud|chatgpt|claude|adobe|disney|zee5|sonyliv|youtube)\b/i]
];

const INCOME_RULES = [
  ['Salary', /\b(salary|stipend|payroll|paycheck|wages?)\b/i],
  ['Freelance', /\b(freelance|client|gig|project)\b/i],
  ['Business', /\b(business|sales|settlement|payout)\b/i],
  ['Investment', /\b(interest|dividend|dividends|stocks?|mutual fund|sip|returns|investment)\b/i],
  ['Gift', /\b(gift|cashback|reward|bonus)\b/i]
];

const IGNORE_RX = /\b(otp|one[\s-]?time[\s-]?password|verification\s+code|cvv|pin\s+is|do\s+not\s+share|failed|declined|insufficient|unsuccessful|requested\s+money|collect\s+request|reminder|due\s+on)\b/i;
const DEBIT_RX = /\b(debited|spent|paid|withdrawn|sent|deducted|purchase|charged|txn\s+of|dr\b)\b/i;
const CREDIT_OWN_RX = /\b(credited\s+(?:to|in)\s+(?:your\s+)?(?:a\/c|acct|account|card)|has\s+been\s+credited|received|deposited|refund(?:ed)?|cashback)\b/i;
const CREDIT_GENERIC_RX = /\b(credited|cr\b)\b/i;

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const escapeRx = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function utcToday() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function parseSmsDate(text) {
  let y; let m; let d;
  let hit = text.match(/\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (hit) {
    [, y, m, d] = hit.map(Number);
  } else if ((hit = text.match(/\b(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})\b/))) {
    [, d, m, y] = hit.map(Number);
    if (y < 100) y += 2000;
  } else if ((hit = text.match(/\b(\d{1,2})[\s-]([A-Za-z]{3})[a-z]*[\s,-]*(\d{2,4})\b/))) {
    d = Number(hit[1]);
    m = MONTHS[hit[2].toLowerCase()];
    y = Number(hit[3]);
    if (y < 100) y += 2000;
  }

  if (y >= 2000 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) return dt;
  }
  return utcToday();
}

function parseAmount(text) {
  const prefixHit = text.match(/(?:rs\.?|inr|₹|\$|usd|eur|€|gbp|£)\s*([\d,]+(?:\.\d{1,2})?)/i);
  const suffixHit = !prefixHit && text.match(/\b([\d,]+(?:\.\d{1,2})?)\s*(?:rs\.?|inr)\b/i);
  const raw = (prefixHit?.[1] || suffixHit?.[1] || '').replace(/,/g, '');
  const n = Math.round(Number(raw) * 100) / 100;
  return Number.isFinite(n) && n > 0 && n <= 1e12 ? n : null;
}

function cleanMerchant(raw, type) {
  if (!raw) return type === 'income' ? 'Bank income' : 'Bank payment';
  let name = raw
    .split(/\b(?:on|via|ref|upi|avl|bal|available|a\/c|acct|account|not you|call|sms|info)\b/i)[0]
    .replace(/@[a-z0-9._-]+/gi, '') // strip UPI handle suffix like @okaxis
    .replace(/[()[\]*#]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[-:.,/\s]+|[-:.,/\s]+$/g, '');

  if (!name || /^\d+$/.test(name)) return type === 'income' ? 'Bank income' : 'Bank payment';
  name = name.slice(0, 100);
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function parseMerchant(text, type) {
  const patterns = type === 'income'
    ? [
      /(?:from|by)\s+([A-Za-z0-9@._&' -]{2,60})/i,
      /(?:info|vpa)[:\s-]+([A-Za-z0-9@._&' -]{2,60})/i
    ]
    : [
      /(?:credited\s+to|transferred\s+to|paid\s+to|sent\s+to|to|at|towards|merchant)\s+([A-Za-z0-9@._&' -]{2,60})/i,
      /(?:info|vpa)[:\s-]+([A-Za-z0-9@._&' -]{2,60})/i
    ];

  for (const rx of patterns) {
    const hit = text.match(rx);
    if (hit?.[1]) {
      const cleaned = cleanMerchant(hit[1], type);
      if (cleaned !== 'Bank payment' && cleaned !== 'Bank income') return cleaned;
    }
  }
  return type === 'income' ? 'Bank income' : 'Bank payment';
}

function guessCategory(text, type, custom = []) {
  const own = custom.find(
    c => c.type === type && new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRx(c.name)}($|[^\\p{L}\\p{N}])`, 'iu').test(text)
  );
  if (own) return own.name;
  const rules = type === 'income' ? INCOME_RULES : EXPENSE_RULES;
  const hit = rules.find(([, rx]) => rx.test(text));
  if (hit) return hit[0];
  return type === 'income' ? 'Other income' : 'Other';
}

/**
 * Parses a bank/UPI SMS alert into transaction fields.
 * Returns `{ ignored: true, reason }` for OTPs, promos, or non-transaction SMS.
 */
function parseBankSms(rawText, customCategories = []) {
  const text = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!text || IGNORE_RX.test(text)) {
    return { ignored: true, reason: 'Ignored non-transaction or OTP message.' };
  }

  let type = null;
  if (CREDIT_OWN_RX.test(text) && !DEBIT_RX.test(text)) type = 'income';
  else if (DEBIT_RX.test(text)) type = 'expense';
  else if (CREDIT_GENERIC_RX.test(text)) type = 'income';

  if (!type) {
    return { ignored: true, reason: 'Could not determine whether the SMS is a debit or credit.' };
  }

  const amount = parseAmount(text);
  if (!amount) {
    return { ignored: true, reason: 'Could not find a valid transaction amount in the SMS.' };
  }

  const title = parseMerchant(text, type);
  const date = parseSmsDate(text);
  const category = guessCategory(`${title} ${text}`, type, customCategories);

  return { ignored: false, type, title, amount, category, date };
}

module.exports = { parseBankSms };
