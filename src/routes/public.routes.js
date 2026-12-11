import express from 'express';
import { prisma } from '../lib/prisma.js';
import { computeCertificateHash, verifyTurnstileToken } from '../lib/crypto.js';
import { getClientIp } from '../lib/audit.js';
import { verifyLimiter } from '../middleware/rateLimit.js';
import { env } from '../config/env.js';

const router = express.Router();

// Track repeated verify attempts per IP in memory to trigger Turnstile CAPTCHA
const ipAttempts = new Map();

function trackAttempt(ip) {
  const now = Date.now();
  const entry = ipAttempts.get(ip) || { count: 0, resetAt: now + 5 * 60 * 1000 };
  if (now > entry.resetAt) {
    entry.count = 0;
    entry.resetAt = now + 5 * 60 * 1000;
  }
  entry.count += 1;
  ipAttempts.set(ip, entry);
  return entry.count;
}

// GET /api/public/settings (Public branding for verify portal header & footer)
router.get('/settings', async (_req, res) => {
  const setting = await prisma.setting.findUnique({ where: { id: 1 } });
  return res.json({
    instituteName: setting?.instituteName || 'TAMIL INFO TECHNOLOGY',
    tagline: setting?.tagline || 'Software Development, Training & Placements',
    logoUrl: setting?.logoUrl || '/logo.png',
    contactEmail: setting?.contactEmail || 'hr@tamilinfotechnology.com',
    contactPhone: setting?.contactPhone || '+91 80567 80587',
    turnstileEnabled: Boolean(env.TURNSTILE_SECRET_KEY)
  });
});

// GET /api/public/verify/:id (Rate-limited 20 req/min, strict non-PII projection)
router.get('/verify/:id', verifyLimiter, async (req, res) => {
  const ip = getClientIp(req);
  const attempts = trackAttempt(ip);

  // Require Cloudflare Turnstile after 5 repeated attempts if configured
  if (env.TURNSTILE_SECRET_KEY && attempts > 5) {
    const token = req.headers['x-turnstile-token'] || req.query.turnstileToken;
    const captcha = await verifyTurnstileToken(token, ip);
    if (!captcha.success) {
      return res.status(403).json({
        error: 'CAPTCHA verification required after repeated lookups',
        requireCaptcha: true
      });
    }
  }

  const certId = (req.params.id || '').trim().toUpperCase();
  if (!certId || certId.length > 40) {
    return res.status(404).json({ status: 'NOT_FOUND' });
  }

  // Strictly select ONLY non-PII public fields (NEVER email, phone, or internal IDs)
  const cert = await prisma.certificate.findUnique({
    where: { certId },
    select: {
      certId: true,
      studentName: true,
      gender: true,
      course: true,
      startDate: true,
      endDate: true,
      duration: true,
      hours: true,
      grade: true,
      mode: true,
      batch: true,
      skills: true,
      paragraph: true,
      issueDate: true,
      template: true,
      designJson: true,
      status: true,
      revokeReason: true,
      revokedAt: true,
      hash: true
    }
  });

  if (!cert) {
    return res.status(404).json({ status: 'NOT_FOUND' });
  }

  const recomputedHash = computeCertificateHash(cert);
  const hashValid = recomputedHash === cert.hash;
  const setting = await prisma.setting.findUnique({ where: { id: 1 } });

  return res.json({
    status: !hashValid ? 'ALTERED' : cert.status, // VALID | REVOKED | ALTERED
    hashValid,
    certificate: {
      certId: cert.certId,
      studentName: cert.studentName,
      gender: cert.gender,
      course: cert.course,
      startDate: cert.startDate,
      endDate: cert.endDate,
      duration: cert.duration,
      hours: cert.hours,
      grade: cert.grade,
      mode: cert.mode,
      batch: cert.batch,
      skills: cert.skills,
      paragraph: cert.paragraph,
      issueDate: cert.issueDate,
      template: cert.template,
      designJson: cert.designJson,
      status: cert.status,
      revokeReason: cert.status === 'REVOKED' ? cert.revokeReason : null,
      revokedAt: cert.status === 'REVOKED' ? cert.revokedAt : null
    },
    institute: {
      instituteName: setting?.instituteName || 'TAMIL INFO TECHNOLOGY',
      tagline: setting?.tagline || 'Software Development, Training & Placements',
      logoUrl: setting?.logoUrl || '/logo.png',
      verifyBaseUrl: setting?.verifyBaseUrl || 'http://localhost:5173/verify',
      signatory1Name: setting?.signatory1Name || 'P. Kumar',
      signatory1Role: setting?.signatory1Role || 'Managing Director',
      signatory1SigUrl: setting?.signatory1SigUrl || null,
      signatory2Name: setting?.signatory2Name || null,
      signatory2Role: setting?.signatory2Role || null,
      signatory2SigUrl: setting?.signatory2SigUrl || null
    }
  });
});

export default router;
