import express from 'express';
import { requireAuth } from '../middlewares/authMiddleware.js';
import { getMyrRate } from '../services/exchangeRateService.js';

const router = express.Router();
router.use(requireAuth);

// GET /api/exchange-rates/USD → { currency, rate, unit, date, source }
router.get('/:currency', async (req, res) => {
  try {
    const data = await getMyrRate(req.params.currency);
    res.json({ statusCode: 200, message: 'Exchange rate', data });
  } catch (e) {
    const code = e.statusCode || 500;
    res.status(code).json({ statusCode: code, message: e.message, data: null });
  }
});

export default router;
