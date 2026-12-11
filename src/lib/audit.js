import { prisma } from './prisma.js';

/**
 * Extracts the client IP address safely behind proxies.
 */
export function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

/**
 * Records an immutable audit trail entry.
 */
export async function recordAudit({ userId = null, action, certId = null, details = null, req = null }) {
  try {
    await prisma.auditLog.create({
      data: {
        userId,
        action,
        certId,
        details: details || undefined,
        ip: req ? getClientIp(req) : null
      }
    });
  } catch (err) {
    console.error('[AuditLog] Failed to write audit entry:', err.message);
  }
}
