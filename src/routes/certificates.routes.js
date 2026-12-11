import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import archiver from 'archiver';
import { parse } from 'csv-parse/sync';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { computeCertificateHash, generateCertificateId } from '../lib/crypto.js';
import { recordAudit } from '../lib/audit.js';
import { generateAndSavePdf, getPdfFilePath, renderCertificateBuffer } from '../lib/pdfService.js';
import { enqueueCertificateEmail, isSmtpConfigured } from '../lib/emailService.js';
import { csrfProtection, requireAuth, requireRole } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';

const router = express.Router();
router.use(requireAuth);

const csvUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 } // 2MB CSV max
});

const pdfUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }
});

const createCertSchema = z.object({
  studentName: z.string().min(2).max(120),
  email: z.string().email().optional().or(z.literal('')),
  gender: z.enum(['he', 'she', 'they']).default('she'),
  course: z.string().min(2).max(160),
  startDate: z.string().min(4).max(20),
  endDate: z.string().min(4).max(20),
  issueDate: z.string().min(4).max(20),
  duration: z.string().min(1).max(60),
  hours: z.string().max(40).optional().default(''),
  grade: z.string().max(40).optional().default(''),
  mode: z.string().max(30).optional().default(''),
  batch: z.string().max(60).optional().default(''),
  skills: z.string().max(500).optional().default(''),
  paragraph: z.string().min(10).max(1200),
  template: z.string().default('green-gold'),
  designJson: z.record(z.any()).default({}),
  sendEmail: z.boolean().optional().default(false)
});

const updateCertSchema = createCertSchema.extend({
  reason: z.string().min(3, 'A reason is required when editing an issued certificate').max(300)
});

const reasonSchema = z.object({
  reason: z.string().min(3, 'Mandatory reason required (min 3 characters)').max(300)
});

// GET /api/certificates/stats
router.get('/stats', async (_req, res) => {
  const now = new Date();
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

  const [totalIssued, thisMonth, revoked, recentActivity] = await Promise.all([
    prisma.certificate.count(),
    prisma.certificate.count({ where: { createdAt: { gte: startOfMonth } } }),
    prisma.certificate.count({ where: { status: 'REVOKED' } }),
    prisma.auditLog.findMany({
      take: 8,
      orderBy: { createdAt: 'desc' },
      include: { user: { select: { name: true, email: true, role: true } } }
    })
  ]);

  return res.json({ totalIssued, thisMonth, revoked, recentActivity });
});

// GET /api/certificates/export/csv
router.get('/export/csv', async (req, res) => {
  const where = buildFilterWhere(req.query);
  const rows = await prisma.certificate.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: 5000
  });

  const header = ['CertID', 'StudentName', 'Email', 'Course', 'StartDate', 'EndDate', 'Duration', 'Hours', 'Grade', 'Mode', 'Batch', 'IssueDate', 'Status', 'Version'];
  const csvLines = [
    header.join(','),
    ...rows.map((r) =>
      [
        r.certId,
        r.studentName,
        r.email || '',
        r.course,
        r.startDate,
        r.endDate,
        r.duration,
        r.hours || '',
        r.grade || '',
        r.mode || '',
        r.batch || '',
        r.issueDate,
        r.status,
        r.version
      ]
        .map((v) => `"${String(v).replace(/"/g, '""')}"`)
        .join(',')
    )
  ];

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="certificates-export.csv"');
  return res.send(csvLines.join('\n'));
});

function buildFilterWhere(query) {
  const { search, course, batch, status, dateFrom, dateTo } = query;
  const where = {};

  if (search) {
    where.OR = [
      { certId: { contains: search, mode: 'insensitive' } },
      { studentName: { contains: search, mode: 'insensitive' } },
      { course: { contains: search, mode: 'insensitive' } },
      { batch: { contains: search, mode: 'insensitive' } }
    ];
  }
  if (course) where.course = { contains: course, mode: 'insensitive' };
  if (batch) where.batch = { contains: batch, mode: 'insensitive' };
  if (status === 'VALID' || status === 'REVOKED') where.status = status;
  if (dateFrom || dateTo) {
    where.issueDate = {};
    if (dateFrom) where.issueDate.gte = dateFrom;
    if (dateTo) where.issueDate.lte = dateTo;
  }
  return where;
}

// GET /api/certificates
router.get('/', async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 15));
  const where = buildFilterWhere(req.query);

  const [items, total] = await Promise.all([
    prisma.certificate.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
      include: { issuedBy: { select: { name: true, email: true } } }
    }),
    prisma.certificate.count({ where })
  ]);

  return res.json({
    items,
    total,
    page,
    totalPages: Math.max(1, Math.ceil(total / limit))
  });
});

// GET /api/certificates/:certId
router.get('/:certId', async (req, res) => {
  const cert = await prisma.certificate.findUnique({
    where: { certId: req.params.certId.trim().toUpperCase() },
    include: {
      issuedBy: { select: { name: true, email: true } },
      versions: {
        orderBy: { version: 'desc' },
        include: { editedBy: { select: { name: true, email: true } } }
      },
      emailJobs: { orderBy: { createdAt: 'desc' }, take: 5 }
    }
  });
  if (!cert) return res.status(404).json({ error: 'Certificate not found' });
  return res.json({ certificate: cert });
});

// POST /api/certificates (Issue single certificate)
router.post('/', csrfProtection, validate(createCertSchema), async (req, res) => {
  const data = req.body;
  const setting = await prisma.setting.findUnique({ where: { id: 1 } });
  const issueYear = parseInt(data.issueDate.slice(0, 4), 10) || new Date().getFullYear();

  // Generate unique server-side ID with retry
  let certId = '';
  for (let i = 0; i < 5; i++) {
    const candidate = generateCertificateId(setting?.idPrefix || 'TIT', issueYear);
    const exists = await prisma.certificate.findUnique({ where: { certId: candidate } });
    if (!exists) {
      certId = candidate;
      break;
    }
  }
  if (!certId) return res.status(500).json({ error: 'Failed to allocate unique Certificate ID' });

  const hash = computeCertificateHash({ certId, ...data });

  const created = await prisma.certificate.create({
    data: {
      certId,
      studentName: data.studentName.trim(),
      email: data.email || null,
      gender: data.gender,
      course: data.course.trim(),
      startDate: data.startDate,
      endDate: data.endDate,
      issueDate: data.issueDate,
      duration: data.duration,
      hours: data.hours || null,
      grade: data.grade || null,
      mode: data.mode || null,
      batch: data.batch || null,
      skills: data.skills || null,
      paragraph: data.paragraph,
      template: data.template,
      designJson: data.designJson,
      hash,
      issuedById: req.user.id
    }
  });

  await prisma.certificateVersion.create({
    data: {
      certificateId: created.id,
      version: 1,
      snapshotJson: created,
      hash,
      reason: 'Initial issuance',
      editedById: req.user.id
    }
  });

  // Best-effort Puppeteer PDF generation (non-blocking fallback if Chromium is unavailable)
  let pdfUrl = null;
  try {
    pdfUrl = await generateAndSavePdf(created, setting);
    await prisma.certificate.update({ where: { id: created.id }, data: { pdfUrl } });
  } catch (err) {
    console.warn('[PDF] Puppeteer skipped/unavailable:', err.message);
  }

  if (data.sendEmail && data.email) {
    await enqueueCertificateEmail(created.id, data.email);
  }

  await recordAudit({
    userId: req.user.id,
    action: 'CERTIFICATE_ISSUED',
    certId: created.certId,
    details: { studentName: created.studentName, course: created.course },
    req
  });

  return res.status(201).json({ certificate: { ...created, pdfUrl } });
});

// PUT /api/certificates/:certId (Edit after issue -> creates new version, preserves old versions)
router.put('/:certId', csrfProtection, validate(updateCertSchema), async (req, res) => {
  const certId = req.params.certId.trim().toUpperCase();
  const existing = await prisma.certificate.findUnique({ where: { certId } });
  if (!existing) return res.status(404).json({ error: 'Certificate not found' });

  const data = req.body;
  const nextVersion = existing.version + 1;
  const hash = computeCertificateHash({ certId, ...data });
  const setting = await prisma.setting.findUnique({ where: { id: 1 } });

  const updated = await prisma.certificate.update({
    where: { id: existing.id },
    data: {
      studentName: data.studentName.trim(),
      email: data.email || null,
      gender: data.gender,
      course: data.course.trim(),
      startDate: data.startDate,
      endDate: data.endDate,
      issueDate: data.issueDate,
      duration: data.duration,
      hours: data.hours || null,
      grade: data.grade || null,
      mode: data.mode || null,
      batch: data.batch || null,
      skills: data.skills || null,
      paragraph: data.paragraph,
      template: data.template,
      designJson: data.designJson,
      hash,
      version: nextVersion
    }
  });

  await prisma.certificateVersion.create({
    data: {
      certificateId: updated.id,
      version: nextVersion,
      snapshotJson: updated,
      hash,
      reason: data.reason,
      editedById: req.user.id
    }
  });

  try {
    const pdfUrl = await generateAndSavePdf(updated, setting);
    await prisma.certificate.update({ where: { id: updated.id }, data: { pdfUrl } });
    updated.pdfUrl = pdfUrl;
  } catch {
    // Client-side PDF fallback remains available
  }

  await recordAudit({
    userId: req.user.id,
    action: 'CERTIFICATE_EDITED',
    certId,
    details: { version: nextVersion, reason: data.reason },
    req
  });

  return res.json({ certificate: updated });
});

// POST /api/certificates/:certId/revoke (ADMIN ONLY)
router.post('/:certId/revoke', requireRole('ADMIN'), csrfProtection, validate(reasonSchema), async (req, res) => {
  const certId = req.params.certId.trim().toUpperCase();
  const existing = await prisma.certificate.findUnique({ where: { certId } });
  if (!existing) return res.status(404).json({ error: 'Certificate not found' });

  const updated = await prisma.certificate.update({
    where: { id: existing.id },
    data: {
      status: 'REVOKED',
      revokeReason: req.body.reason,
      revokedAt: new Date()
    }
  });

  await recordAudit({
    userId: req.user.id,
    action: 'CERTIFICATE_REVOKED',
    certId,
    details: { reason: req.body.reason },
    req
  });

  return res.json({ certificate: updated });
});

// POST /api/certificates/:certId/reissue (ADMIN ONLY)
router.post('/:certId/reissue', requireRole('ADMIN'), csrfProtection, validate(reasonSchema), async (req, res) => {
  const certId = req.params.certId.trim().toUpperCase();
  const existing = await prisma.certificate.findUnique({ where: { certId } });
  if (!existing) return res.status(404).json({ error: 'Certificate not found' });

  const nextVersion = existing.version + 1;
  const updated = await prisma.certificate.update({
    where: { id: existing.id },
    data: {
      status: 'VALID',
      revokeReason: null,
      revokedAt: null,
      version: nextVersion
    }
  });

  await prisma.certificateVersion.create({
    data: {
      certificateId: updated.id,
      version: nextVersion,
      snapshotJson: updated,
      hash: updated.hash,
      reason: `Reissued: ${req.body.reason}`,
      editedById: req.user.id
    }
  });

  await recordAudit({
    userId: req.user.id,
    action: 'CERTIFICATE_REISSUED',
    certId,
    details: { version: nextVersion, reason: req.body.reason },
    req
  });

  return res.json({ certificate: updated });
});

// DELETE /api/certificates/:certId (ADMIN ONLY)
router.delete('/:certId', requireRole('ADMIN'), csrfProtection, async (req, res) => {
  const certId = req.params.certId.trim().toUpperCase();
  const existing = await prisma.certificate.findUnique({ where: { certId } });
  if (!existing) return res.status(404).json({ error: 'Certificate not found' });

  await prisma.certificate.delete({ where: { id: existing.id } });

  await recordAudit({
    userId: req.user.id,
    action: 'CERTIFICATE_DELETED',
    certId,
    details: { studentName: existing.studentName, course: existing.course },
    req
  });

  return res.json({ deleted: true, certId });
});

// POST /api/certificates/:certId/email
router.post('/:certId/email', csrfProtection, async (req, res) => {
  if (!isSmtpConfigured()) {
    return res.status(400).json({
      error: 'Email (SMTP) is not configured on the server. Set SMTP_HOST, SMTP_USER, and SMTP_PASS in backend/.env.'
    });
  }
  const certId = req.params.certId.trim().toUpperCase();
  const cert = await prisma.certificate.findUnique({ where: { certId } });
  if (!cert) return res.status(404).json({ error: 'Certificate not found' });

  const toEmail = req.body.email || cert.email;
  if (!toEmail) return res.status(400).json({ error: 'Recipient email is required' });

  const job = await enqueueCertificateEmail(cert.id, toEmail);
  await recordAudit({ userId: req.user.id, action: 'CERTIFICATE_EMAIL_QUEUED', certId, details: { toEmail }, req });
  return res.json({ job });
});

// GET /api/certificates/:certId/pdf & /png
router.get('/:certId/:format(pdf|png)', async (req, res) => {
  const certId = req.params.certId.trim().toUpperCase();
  const format = req.params.format;
  const cert = await prisma.certificate.findUnique({ where: { certId } });
  if (!cert) return res.status(404).json({ error: 'Certificate not found' });

  const setting = await prisma.setting.findUnique({ where: { id: 1 } });
  try {
    const buffer = await renderCertificateBuffer(cert, setting, format, {
      printSafe: req.query.printSafe === 'true',
      sample: req.query.sample === 'true'
    });
    res.setHeader('Content-Type', format === 'pdf' ? 'application/pdf' : 'image/png');
    res.setHeader('Content-Disposition', `attachment; filename="${cert.certId}.${format}"`);
    return res.send(buffer);
  } catch (err) {
    return res.status(503).json({
      error: 'Server PDF engine (Puppeteer) unavailable on this host. Use client-side PDF export.',
      details: err.message
    });
  }
});

// POST /api/certificates/:certId/upload-pdf (Fallback if Puppeteer is unavailable on host)
router.post('/:certId/upload-pdf', csrfProtection, pdfUpload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'PDF file required' });
  const certId = req.params.certId.trim().toUpperCase();
  const cert = await prisma.certificate.findUnique({ where: { certId } });
  if (!cert) return res.status(404).json({ error: 'Certificate not found' });

  const dir = path.resolve(process.cwd(), 'storage', 'pdfs');
  await fs.mkdir(dir, { recursive: true });
  const filePath = getPdfFilePath(cert.certId, cert.version);
  await fs.writeFile(filePath, req.file.buffer);
  const pdfUrl = `/storage/pdfs/${cert.certId}-v${cert.version}.pdf`;
  await prisma.certificate.update({ where: { id: cert.id }, data: { pdfUrl } });
  return res.json({ pdfUrl });
});

// POST /api/certificates/bulk (CSV validate preview or issue + ZIP)
router.post('/bulk', csrfProtection, csvUpload.single('csv'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'CSV file is required' });

  let records;
  try {
    records = parse(req.file.buffer.toString('utf8'), {
      columns: true,
      skip_empty_lines: true,
      trim: true
    });
  } catch (err) {
    return res.status(400).json({ error: `Invalid CSV format: ${err.message}` });
  }

  const rowSchema = z.object({
    name: z.string().min(2),
    email: z.string().email().optional().or(z.literal('')),
    course: z.string().min(2),
    start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'),
    end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'),
    hours: z.string().optional().default(''),
    grade: z.string().optional().default(''),
    batch: z.string().optional().default('')
  });

  const validatedRows = records.map((raw, idx) => {
    const parsed = rowSchema.safeParse({
      name: raw.name || raw.studentName || '',
      email: raw.email || '',
      course: raw.course || '',
      start: raw.start || raw.startDate || '',
      end: raw.end || raw.endDate || '',
      hours: raw.hours || '',
      grade: raw.grade || '',
      batch: raw.batch || ''
    });
    return {
      rowNumber: idx + 2,
      raw,
      valid: parsed.success,
      data: parsed.success ? parsed.data : null,
      errors: parsed.success ? null : parsed.error.flatten().fieldErrors
    };
  });

  if (req.query.preview === 'true') {
    return res.json({
      total: validatedRows.length,
      validCount: validatedRows.filter((r) => r.valid).length,
      errorCount: validatedRows.filter((r) => !r.valid).length,
      rows: validatedRows
    });
  }

  const validOnly = validatedRows.filter((r) => r.valid);
  if (!validOnly.length) {
    return res.status(400).json({ error: 'No valid rows found in CSV' });
  }

  const setting = await prisma.setting.findUnique({ where: { id: 1 } });
  const template = req.body.template || 'green-gold';
  const issued = [];

  for (const row of validOnly) {
    const d = row.data;
    const issueDate = d.end;
    const year = parseInt(issueDate.slice(0, 4), 10) || new Date().getFullYear();
    const certId = generateCertificateId(setting?.idPrefix || 'TIT', year);
    const startMs = new Date(d.start + 'T00:00:00').getTime();
    const endMs = new Date(d.end + 'T00:00:00').getTime();
    const days = Math.max(1, Math.round((endMs - startMs) / 86400000) + 1);
    const duration = days >= 28 ? `${Math.round(days / 30) || 1} Month(s)` : `${days} Days`;
    const hoursText = d.hours ? ` (${d.hours})` : '';
    const paragraph = `has successfully completed the ${d.course} at ${setting?.instituteName || 'Tamil Info Technology'}, conducted from ${d.start} to ${d.end}${hoursText}, demonstrating strong technical proficiency and dedication.`;

    const hash = computeCertificateHash({
      certId,
      studentName: d.name,
      course: d.course,
      startDate: d.start,
      endDate: d.end,
      hours: d.hours,
      grade: d.grade,
      issueDate
    });

    const cert = await prisma.certificate.create({
      data: {
        certId,
        studentName: d.name,
        email: d.email || null,
        course: d.course,
        startDate: d.start,
        endDate: d.end,
        issueDate,
        duration,
        hours: d.hours || null,
        grade: d.grade || null,
        batch: d.batch || null,
        paragraph,
        template,
        designJson: { template, stylePreset: 'formal', primaryColor: '#0b7a3b', accentColor: '#c8a23c' },
        hash,
        issuedById: req.user.id
      }
    });

    await prisma.certificateVersion.create({
      data: {
        certificateId: cert.id,
        version: 1,
        snapshotJson: cert,
        hash,
        reason: 'Bulk CSV issuance',
        editedById: req.user.id
      }
    });

    if (d.email && req.body.sendEmail === 'true') {
      await enqueueCertificateEmail(cert.id, d.email);
    }

    issued.push(cert);
  }

  await recordAudit({
    userId: req.user.id,
    action: 'BULK_ISSUED',
    details: { count: issued.length },
    req
  });

  // Stream ZIP archive with rendered PDFs (or fallback JSON manifest if Puppeteer unavailable)
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="certificates-bulk.zip"');

  const archive = archiver('zip', { zlib: { level: 9 } });
  archive.pipe(res);

  const manifestLines = ['certId,studentName,course,issueDate,hash'];
  for (const cert of issued) {
    manifestLines.push(`"${cert.certId}","${cert.studentName}","${cert.course}","${cert.issueDate}","${cert.hash}"`);
    try {
      const pdfBuf = await renderCertificateBuffer(cert, setting, 'pdf');
      archive.append(pdfBuf, { name: `${cert.certId}_${cert.studentName.replace(/[^a-z0-9_-]+/gi, '_')}.pdf` });
    } catch {
      // Skip PDF if Chromium unavailable on host; manifest.csv still included
    }
  }
  archive.append(manifestLines.join('\n'), { name: 'issued-manifest.csv' });
  await archive.finalize();
});

export default router;
