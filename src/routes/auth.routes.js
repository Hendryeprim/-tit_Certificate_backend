import express from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { authenticator } from 'otplib';
import QRCode from 'qrcode';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { env } from '../config/env.js';
import { generateRandomToken } from '../lib/crypto.js';
import { recordAudit } from '../lib/audit.js';
import {
  AUTH_COOKIE_NAME,
  CSRF_COOKIE_NAME,
  csrfProtection,
  getCookieOptions,
  requireAuth
} from '../middleware/auth.js';
import { loginLimiter } from '../middleware/rateLimit.js';
import { validate } from '../middleware/validate.js';

const router = express.Router();

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  totpCode: z.string().optional()
});

const acceptInviteSchema = z.object({
  token: z.string().min(10),
  name: z.string().min(2).max(100),
  password: z.string().min(8).max(128)
});

const totpCodeSchema = z.object({
  code: z.string().length(6)
});

function issueSessionCookies(res, user) {
  const token = jwt.sign({ sub: user.id, role: user.role }, env.JWT_SECRET, {
    expiresIn: env.JWT_EXPIRES_IN
  });
  const csrfToken = generateRandomToken(24);
  res.cookie(AUTH_COOKIE_NAME, token, getCookieOptions(true));
  res.cookie(CSRF_COOKIE_NAME, csrfToken, getCookieOptions(false));
  return csrfToken;
}

// POST /api/auth/login
router.post('/login', loginLimiter, validate(loginSchema), async (req, res) => {
  const { email, password, totpCode } = req.body;
  const normalizedEmail = email.trim().toLowerCase();

  const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  if (!user || !user.active) {
    await recordAudit({ action: 'LOGIN_FAILED', details: { email: normalizedEmail, reason: 'not_found_or_inactive' }, req });
    return res.status(401).json({ error: 'Invalid email or password' });
  }

  // Account lockout check
  if (user.lockedUntil && user.lockedUntil > new Date()) {
    const minsLeft = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60000);
    return res.status(423).json({ error: `Account temporarily locked. Try again in ${minsLeft} minute(s).` });
  }

  const validPass = await bcrypt.compare(password, user.passwordHash);
  if (!validPass) {
    const nextFails = user.failedLogins + 1;
    const lockedUntil = nextFails >= 5 ? new Date(Date.now() + 15 * 60 * 1000) : null;
    await prisma.user.update({
      where: { id: user.id },
      data: { failedLogins: nextFails, lockedUntil }
    });
    await recordAudit({ userId: user.id, action: 'LOGIN_FAILED', details: { attempt: nextFails }, req });
    return res.status(401).json({ error: 'Invalid email or password' });
  }

  // Optional TOTP 2FA verification
  if (user.twoFactorEnabled && user.twoFactorSecret) {
    if (!totpCode) {
      return res.status(200).json({ requires2FA: true });
    }
    const ok = authenticator.verify({ token: totpCode.trim(), secret: user.twoFactorSecret });
    if (!ok) {
      await recordAudit({ userId: user.id, action: 'LOGIN_2FA_FAILED', req });
      return res.status(401).json({ error: 'Invalid 2FA verification code', requires2FA: true });
    }
  }

  // Reset failed attempts & issue session
  await prisma.user.update({
    where: { id: user.id },
    data: { failedLogins: 0, lockedUntil: null }
  });

  const csrfToken = issueSessionCookies(res, user);
  await recordAudit({ userId: user.id, action: 'LOGIN_SUCCESS', req });

  return res.json({
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      twoFactorEnabled: user.twoFactorEnabled
    },
    csrfToken
  });
});

// POST /api/auth/logout
router.post('/logout', requireAuth, csrfProtection, async (req, res) => {
  await recordAudit({ userId: req.user.id, action: 'LOGOUT', req });
  res.clearCookie(AUTH_COOKIE_NAME, { path: '/' });
  res.clearCookie(CSRF_COOKIE_NAME, { path: '/' });
  return res.json({ ok: true });
});

// GET /api/auth/me
router.get('/me', requireAuth, async (req, res) => {
  // Refresh CSRF cookie if missing
  let csrfToken = req.cookies?.[CSRF_COOKIE_NAME];
  if (!csrfToken) {
    csrfToken = generateRandomToken(24);
    res.cookie(CSRF_COOKIE_NAME, csrfToken, getCookieOptions(false));
  }
  return res.json({ user: req.user, csrfToken });
});

// POST /api/auth/accept-invite (Public endpoint for invited staff with valid token)
router.post('/accept-invite', loginLimiter, validate(acceptInviteSchema), async (req, res) => {
  const { token, name, password } = req.body;
  const user = await prisma.user.findUnique({ where: { inviteToken: token } });

  if (!user || !user.inviteExpiresAt || user.inviteExpiresAt < new Date()) {
    return res.status(400).json({ error: 'Invalid or expired invitation token' });
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const updated = await prisma.user.update({
    where: { id: user.id },
    data: {
      name: name.trim(),
      passwordHash,
      active: true,
      inviteToken: null,
      inviteExpiresAt: null
    }
  });

  const csrfToken = issueSessionCookies(res, updated);
  await recordAudit({ userId: updated.id, action: 'INVITE_ACCEPTED', req });

  return res.json({
    user: { id: updated.id, name: updated.name, email: updated.email, role: updated.role, twoFactorEnabled: false },
    csrfToken
  });
});

// POST /api/auth/2fa/setup
router.post('/2fa/setup', requireAuth, csrfProtection, async (req, res) => {
  const secret = authenticator.generateSecret();
  await prisma.user.update({
    where: { id: req.user.id },
    data: { twoFactorSecret: secret }
  });
  const otpauth = authenticator.keyuri(req.user.email, 'Tamil Info Tech Certs', secret);
  const qrDataUrl = await QRCode.toDataURL(otpauth);
  return res.json({ secret, qrDataUrl });
});

// POST /api/auth/2fa/verify
router.post('/2fa/verify', requireAuth, csrfProtection, validate(totpCodeSchema), async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.user.id } });
  if (!user?.twoFactorSecret) {
    return res.status(400).json({ error: '2FA setup not initiated' });
  }
  const valid = authenticator.verify({ token: req.body.code, secret: user.twoFactorSecret });
  if (!valid) {
    return res.status(400).json({ error: 'Invalid authenticator code' });
  }
  await prisma.user.update({
    where: { id: req.user.id },
    data: { twoFactorEnabled: true }
  });
  await recordAudit({ userId: req.user.id, action: '2FA_ENABLED', req });
  return res.json({ twoFactorEnabled: true });
});

// POST /api/auth/2fa/disable
router.post('/2fa/disable', requireAuth, csrfProtection, validate(totpCodeSchema), async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.user.id } });
  if (!user?.twoFactorEnabled || !user.twoFactorSecret) {
    return res.status(400).json({ error: '2FA is not enabled' });
  }
  const valid = authenticator.verify({ token: req.body.code, secret: user.twoFactorSecret });
  if (!valid) {
    return res.status(400).json({ error: 'Invalid authenticator code' });
  }
  await prisma.user.update({
    where: { id: req.user.id },
    data: { twoFactorEnabled: false, twoFactorSecret: null }
  });
  await recordAudit({ userId: req.user.id, action: '2FA_DISABLED', req });
  return res.json({ twoFactorEnabled: false });
});

export default router;
