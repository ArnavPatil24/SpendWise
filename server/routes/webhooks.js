const router = require('express').Router();
const auth = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { webhookLimiter } = require('../middleware/rateLimiter');
const schemas = require('../validators/schemas');
const ctrl = require('../controllers/webhookController');

// External phone automation endpoint (token checked inside controller via header).
router.post('/sms', webhookLimiter, validate(schemas.webhookSms), ctrl.ingestSms);

// Authenticated management endpoints for the user's Settings panel.
router.get('/status', auth, ctrl.getStatus);
router.post('/token', auth, ctrl.generateToken);
router.patch('/toggle', auth, validate(schemas.webhookToggle), ctrl.toggle);
router.delete('/token', auth, ctrl.revokeToken);
router.post('/test', auth, validate(schemas.webhookSms), ctrl.testSms);

module.exports = router;
