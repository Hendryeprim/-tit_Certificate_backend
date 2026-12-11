import crypto from 'node:crypto';
import { env } from '../config/env.js';

const ALPHABET = '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // Excludes confusing I, O

/**
 * Computes a deterministic mod-34 check digit for non-guessable certificate IDs.
 */
function computeCheckChar(str) {
  let sum = 0;
  for (let i = 0; i < str.length; i++) {
    sum = (sum * 31 + str.charCodeAt(i)) % ALPHABET.length;
  }
  return ALPHABET[sum];
}

/**
 * Generates a non-guessable server-only Certificate ID:
 * Format: <PREFIX>-<YEAR>-<5 RANDOM ALPHANUMERIC><1 CHECK DIGIT> (e.g. TIT-2026-K9M4P7)
 *
 * @param {string} prefix
 * @param {number} year
 * @returns {string}
 */
export function generateCertificateId(prefix = 'TIT', year = new Date().getFullYear()) {
  const cleanPrefix = (prefix || 'TIT').replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 6) || 'TIT';
  const bytes = crypto.randomBytes(5);
  let body = '';
  for (let i = 0; i < 5; i++) {
    body += ALPHABET[bytes[i] % ALPHABET.length];
  }
  const base = `${cleanPrefix}-${year}-${body}`;
  return `${base}${computeCheckChar(base)}`;
}

/**
 * Computes the canonical SHA-256 hash of a certificate's immutable core fields.
 * Re-checked on every public verification request to detect tampering.
 *
 * @param {Object} data
 * @returns {string} 64-char hex digest
 */
export function computeCertificateHash(data) {
  const canonical = [
    (data.certId || '').trim().toUpperCase(),
    (data.studentName || '').trim(),
    (data.course || '').trim(),
    (data.startDate || '').trim(),
    (data.endDate || '').trim(),
    (data.hours || '').trim(),
    (data.grade || '').trim(),
    (data.issueDate || '').trim()
  ].join('|');

  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Generates a cryptographically secure random token (for CSRF or staff invites).
 */
export function generateRandomToken(byteLength = 32) {
  return crypto.randomBytes(byteLength).toString('hex');
}

/**
 * Verifies a Cloudflare Turnstile token if TURNSTILE_SECRET_KEY is configured.
 */
export async function verifyTurnstileToken(token, remoteIp) {
  if (!env.TURNSTILE_SECRET_KEY) {
    return { success: true, skipped: true };
  }
  if (!token) {
    return { success: false, error: 'CAPTCHA verification required' };
  }

  const form = new URLSearchParams();
  form.append('secret', env.TURNSTILE_SECRET_KEY);
  form.append('response', token);
  if (remoteIp) form.append('remoteip', remoteIp);

  const resp = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: form
  });
  return resp.json();
}
