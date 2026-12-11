import rateLimit from 'express-rate-limit';

export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many login attempts. Please try again in 15 minutes.' }
});

export const verifyLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 20, // Strictly 20 requests/min per IP as required
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Verification rate limit exceeded (20 requests/min). Please wait a moment.' }
});

export const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please slow down.' }
});
