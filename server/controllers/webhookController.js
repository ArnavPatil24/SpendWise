const crypto = require('crypto');
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const Category = require('../models/Category');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { DAY_MS } = require('../utils/dates');
const { parseBankSms } = require('../utils/smsParser');

const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function readHeaderToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const header = req.headers['x-webhook-token'];
  return typeof header === 'string' ? header.trim() : '';
}

async function recordParsedSms(user, text) {
  const custom = await Category.find({ userId: user._id }).select('name type').lean();
  const parsed = parseBankSms(text, custom);
  if (parsed.ignored) return { logged: false, reason: parsed.reason };

  const center = parsed.date.getTime();
  const existing = await Transaction.findOne({
    userId: user._id,
    type: parsed.type,
    amount: parsed.amount,
    title: new RegExp(`^${escapeRegex(parsed.title)}$`, 'i'),
    date: { $gte: new Date(center - DAY_MS), $lte: new Date(center + DAY_MS) }
  }).lean();

  if (existing) {
    return { logged: false, duplicate: true, reason: 'Duplicate transaction skipped.' };
  }

  const transaction = await Transaction.create({
    userId: user._id,
    type: parsed.type,
    title: parsed.title,
    category: parsed.category,
    amount: parsed.amount,
    currency: user.baseCurrency || 'INR',
    exchangeRate: 1,
    convertedAmount: parsed.amount,
    date: parsed.date,
    note: 'Auto-logged via SMS webhook'
  });

  await User.updateOne({ _id: user._id }, { webhookLastUsedAt: new Date() });

  return {
    logged: true,
    transaction: {
      id: transaction._id,
      type: transaction.type,
      title: transaction.title,
      category: transaction.category,
      amount: transaction.amount,
      currency: transaction.currency,
      date: transaction.date
    }
  };
}

exports.getStatus = asyncHandler(async (req, res) => {
  const user = await User.findById(req.userId).select('webhookTokenHash webhookEnabled webhookLastUsedAt').lean();
  if (!user) throw new AppError('Account not found.', 404);
  res.json({
    configured: Boolean(user.webhookTokenHash),
    enabled: Boolean(user.webhookEnabled),
    lastUsedAt: user.webhookLastUsedAt || null
  });
});

exports.generateToken = asyncHandler(async (req, res) => {
  const token = crypto.randomBytes(32).toString('hex');
  const user = await User.findByIdAndUpdate(
    req.userId,
    { webhookTokenHash: sha256(token), webhookEnabled: true },
    { new: true }
  );
  if (!user) throw new AppError('Account not found.', 404);

  // Returned once on creation; only the SHA-256 hash is persisted.
  res.status(201).json({
    token,
    configured: true,
    enabled: true
  });
});

exports.toggle = asyncHandler(async (req, res) => {
  const user = await User.findById(req.userId);
  if (!user) throw new AppError('Account not found.', 404);
  if (!user.webhookTokenHash) throw new AppError('Generate a webhook token first.', 400);

  user.webhookEnabled = req.body.enabled;
  await user.save();
  res.json({ configured: true, enabled: user.webhookEnabled });
});

exports.revokeToken = asyncHandler(async (req, res) => {
  await User.updateOne(
    { _id: req.userId },
    { webhookTokenHash: null, webhookEnabled: false, webhookLastUsedAt: null }
  );
  res.json({ configured: false, enabled: false });
});

// Authenticated live test from Settings (uses the exact same SMS parser & dedupe flow).
exports.testSms = asyncHandler(async (req, res) => {
  const user = await User.findById(req.userId).select('baseCurrency').lean();
  if (!user) throw new AppError('Account not found.', 404);

  const result = await recordParsedSms(user, req.body.text);
  res.status(result.logged ? 201 : 200).json(result);
});

// Public endpoint called by iOS Shortcuts / Android MacroDroid / SMS forwarders.
exports.ingestSms = asyncHandler(async (req, res) => {
  const token = readHeaderToken(req);
  if (!/^[0-9a-f]{64}$/i.test(token)) {
    throw new AppError('Missing or invalid webhook token.', 401);
  }

  const user = await User.findOne({ webhookTokenHash: sha256(token) })
    .select('baseCurrency webhookEnabled')
    .lean();
  if (!user) throw new AppError('Invalid webhook token.', 401);
  if (!user.webhookEnabled) throw new AppError('SMS webhook is paused in Settings.', 403);

  const result = await recordParsedSms(user, req.body.text);
  res.status(result.logged ? 201 : 200).json(result);
});
