import fs from 'node:fs';
import nodemailer from 'nodemailer';
import { env } from '../config/env.js';
import { prisma } from './prisma.js';
import { getPdfFilePath, generateAndSavePdf } from './pdfService.js';

let transporter = null;

export function isSmtpConfigured() {
  return Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS);
}

function getTransporter() {
  if (transporter) return transporter;
  if (!isSmtpConfigured()) {
    return null;
  }
  transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    auth: {
      user: env.SMTP_USER,
      pass: env.SMTP_PASS
    }
  });
  return transporter;
}

/**
 * Enqueues a certificate email job into the PostgreSQL retry queue.
 */
export async function enqueueCertificateEmail(certificateId, toEmail) {
  const job = await prisma.emailJob.create({
    data: {
      certificateId,
      toEmail: toEmail.trim().toLowerCase(),
      status: 'PENDING',
      nextRunAt: new Date()
    }
  });
  // Trigger immediate send attempt in background
  processEmailQueue().catch((err) => console.error('[EmailQueue] Immediate send error:', err.message));
  return job;
}

/**
 * Sends a staff invitation email (best-effort; returns invite link if SMTP is not configured).
 */
export async function sendStaffInviteEmail(toEmail, inviteUrl, inviterName) {
  const tx = getTransporter();
  if (!tx) {
    console.log(`[Email] SMTP not configured. Invite link for ${toEmail}: ${inviteUrl}`);
    return { sent: false, previewUrl: inviteUrl };
  }

  await tx.sendMail({
    from: env.EMAIL_FROM,
    to: toEmail,
    subject: 'Staff Invitation — Certificate Issuance Portal',
    html: `
      <p>Hello,</p>
      <p><strong>${inviterName}</strong> has invited you to join the Certificate Issuance Portal.</p>
      <p><a href="${inviteUrl}">Click here to accept your invitation and set your password</a></p>
      <p>This link expires in 48 hours.</p>
    `
  });
  return { sent: true };
}

/**
 * Processes pending email jobs with exponential backoff (up to 5 attempts).
 */
export async function processEmailQueue() {
  const tx = getTransporter();
  if (!tx) return;

  const jobs = await prisma.emailJob.findMany({
    where: {
      status: 'PENDING',
      attempts: { lt: 5 },
      nextRunAt: { lte: new Date() }
    },
    include: { certificate: true },
    take: 5
  });

  if (!jobs.length) return;
  const setting = await prisma.setting.findUnique({ where: { id: 1 } });

  for (const job of jobs) {
    try {
      const cert = job.certificate;
      if (!cert) continue;

      let pdfPath = getPdfFilePath(cert.certId, cert.version);
      if (!fs.existsSync(pdfPath)) {
        try {
          await generateAndSavePdf(cert, setting);
        } catch {
          pdfPath = null;
        }
      }

      const verifyUrl = `${(setting?.verifyBaseUrl || 'http://localhost:5173/verify').replace(/\/$/, '')}/${encodeURIComponent(cert.certId)}`;

      const attachments = pdfPath && fs.existsSync(pdfPath)
        ? [{ filename: `${cert.certId}.pdf`, path: pdfPath }]
        : [];

      await tx.sendMail({
        from: env.EMAIL_FROM,
        to: job.toEmail,
        subject: `Your Certificate of Completion — ${cert.course} (${cert.certId})`,
        html: `
          <div style="font-family:sans-serif;max-width:600px;margin:0 auto;">
            <h2>Congratulations, ${cert.studentName}!</h2>
            <p>Your certificate for <strong>${cert.course}</strong> has been issued by <strong>${setting?.instituteName || 'Tamil Info Technology'}</strong>.</p>
            <p><strong>Certificate ID:</strong> ${cert.certId}</p>
            <p>You can verify your certificate online anytime at:<br/>
            <a href="${verifyUrl}">${verifyUrl}</a></p>
          </div>
        `,
        attachments
      });

      await prisma.emailJob.update({
        where: { id: job.id },
        data: { status: 'SENT', attempts: job.attempts + 1, lastError: null }
      });
    } catch (err) {
      const nextAttempts = job.attempts + 1;
      const backoffMs = Math.pow(2, nextAttempts) * 60 * 1000;
      await prisma.emailJob.update({
        where: { id: job.id },
        data: {
          attempts: nextAttempts,
          status: nextAttempts >= 5 ? 'FAILED' : 'PENDING',
          lastError: err.message,
          nextRunAt: new Date(Date.now() + backoffMs)
        }
      });
    }
  }
}

export function startEmailQueueWorker() {
  setInterval(() => {
    processEmailQueue().catch((err) => console.error('[EmailQueue] Error:', err.message));
  }, 15000);
}
