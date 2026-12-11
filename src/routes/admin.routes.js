import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import bcrypt from 'bcrypt';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { env } from '../config/env.js';
import { generateRandomToken } from '../lib/crypto.js';
import { recordAudit } from '../lib/audit.js';
import { sendStaffInviteEmail } from '../lib/emailService.js';
import { csrfProtection, requireAuth, requireRole } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';

const router = express.Router();
router.use(requireAuth);

const UPLOADS_DIR = path.resolve(process.cwd(), 'uploads');
const ALLOWED_MIME = new Set(['image/png', 'image/jpeg', 'image/webp']);

const upload = multer({
  storage: multer.diskStorage({
    destination: async (_req, _file, cb) => {
      await fs.mkdir(UPLOADS_DIR, { recursive: true });
      cb(null, UPLOADS_DIR);
    },
    filename: (_req, file, cb) => {
      const ext = file.mimetype === 'image/png' ? '.png' : file.mimetype === 'image/webp' ? '.webp' : '.jpg';
      cb(null, `${Date.now()}-${generateRandomToken(6)}${ext}`);
    }
  }),
  limits: { fileSize: 2 * 1024 * 1024 }, // 2MB limit
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_MIME.has(file.mimetype)) {
      return cb(new Error('Only PNG, JPEG, and WebP images are allowed'));
    }
    cb(null, true);
  }
});

// POST /api/admin/upload (Logo / Signature image upload - ADMIN & ISSUER)
router.post('/upload', csrfProtection, upload.single('image'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Image file is required' });
  return res.json({ url: `/uploads/${req.file.filename}` });
});

// GET /api/admin/settings (Readable by both ADMIN and ISSUER for certificate generation)
router.get('/settings', async (_req, res) => {
  const setting = await prisma.setting.findUnique({ where: { id: 1 } });
  return res.json({ setting });
});

// PUT /api/admin/settings (ADMIN ONLY)
const settingsSchema = z.object({
  instituteName: z.string().min(2).max(120),
  tagline: z.string().max(160).optional().default(''),
  logoUrl: z.string().max(300).optional().nullable(),
  idPrefix: z.string().min(2).max(6).regex(/^[A-Za-z0-9]+$/),
  verifyBaseUrl: z.string().url(),
  signatory1Name: z.string().min(2).max(100),
  signatory1Role: z.string().min(2).max(100),
  signatory1SigUrl: z.string().max(300).optional().nullable(),
  signatory2Name: z.string().max(100).optional().nullable(),
  signatory2Role: z.string().max(100).optional().nullable(),
  signatory2SigUrl: z.string().max(300).optional().nullable(),
  contactEmail: z.string().email(),
  contactPhone: z.string().min(5).max(30)
});

router.put('/settings', requireRole('ADMIN'), csrfProtection, validate(settingsSchema), async (req, res) => {
  const data = req.body;
  const setting = await prisma.setting.upsert({
    where: { id: 1 },
    update: { ...data, idPrefix: data.idPrefix.toUpperCase() },
    create: { id: 1, ...data, idPrefix: data.idPrefix.toUpperCase() }
  });
  await recordAudit({ userId: req.user.id, action: 'SETTINGS_UPDATED', req });
  return res.json({ setting });
});

// GET /api/admin/staff (ADMIN ONLY)
router.get('/staff', requireRole('ADMIN'), async (_req, res) => {
  const staff = await prisma.user.findMany({
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      active: true,
      twoFactorEnabled: true,
      inviteToken: true,
      createdAt: true
    }
  });
  return res.json({
    staff: staff.map((u) => ({
      ...u,
      pendingInvite: Boolean(u.inviteToken),
      inviteToken: undefined
    }))
  });
});

// POST /api/admin/staff/invite (ADMIN ONLY)
const inviteSchema = z.object({
  name: z.string().min(2).max(100),
  email: z.string().email(),
  role: z.enum(['ADMIN', 'ISSUER']).default('ISSUER')
});

router.post('/staff/invite', requireRole('ADMIN'), csrfProtection, validate(inviteSchema), async (req, res) => {
  const email = req.body.email.trim().toLowerCase();
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) return res.status(409).json({ error: 'A staff account with this email already exists' });

  const inviteToken = generateRandomToken(24);
  const placeholderHash = await bcrypt.hash(generateRandomToken(16), 10);

  const user = await prisma.user.create({
    data: {
      name: req.body.name.trim(),
      email,
      passwordHash: placeholderHash,
      role: req.body.role,
      active: false,
      inviteToken,
      inviteExpiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000)
    }
  });

  const inviteUrl = `${env.FRONTEND_ORIGIN.replace(/\/$/, '')}/admin/accept-invite?token=${inviteToken}`;
  const mailResult = await sendStaffInviteEmail(email, inviteUrl, req.user.name);

  await recordAudit({
    userId: req.user.id,
    action: 'STAFF_INVITED',
    details: { email, role: req.body.role },
    req
  });

  return res.status(201).json({
    user: { id: user.id, name: user.name, email: user.email, role: user.role, active: user.active },
    inviteUrl: mailResult.sent ? undefined : inviteUrl
  });
});

// PATCH /api/admin/staff/:id (ADMIN ONLY)
const updateStaffSchema = z.object({
  role: z.enum(['ADMIN', 'ISSUER']).optional(),
  active: z.boolean().optional()
});

router.patch('/staff/:id', requireRole('ADMIN'), csrfProtection, validate(updateStaffSchema), async (req, res) => {
  if (req.params.id === req.user.id && req.body.active === false) {
    return res.status(400).json({ error: 'You cannot deactivate your own account' });
  }
  const updated = await prisma.user.update({
    where: { id: req.params.id },
    data: req.body,
    select: { id: true, name: true, email: true, role: true, active: true }
  });
  await recordAudit({
    userId: req.user.id,
    action: 'STAFF_UPDATED',
    details: { targetUserId: updated.id, ...req.body },
    req
  });
  return res.json({ user: updated });
});

// GET /api/admin/audit-logs (ADMIN ONLY)
router.get('/audit-logs', requireRole('ADMIN'), async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 25));

  const [items, total] = await Promise.all([
    prisma.auditLog.findMany({
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
      include: { user: { select: { name: true, email: true, role: true } } }
    }),
    prisma.auditLog.count()
  ]);

  return res.json({ items, total, page, totalPages: Math.max(1, Math.ceil(total / limit)) });
});

export default router;
