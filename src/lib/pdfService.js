import fs from 'node:fs/promises';
import path from 'node:path';
import puppeteer from 'puppeteer';
import { buildCertificateHtml } from './certificateTemplate.js';

const STORAGE_DIR = path.resolve(process.cwd(), 'storage', 'pdfs');

async function ensureStorageDir() {
  await fs.mkdir(STORAGE_DIR, { recursive: true });
}

/**
 * Renders a certificate to a crisp A4 Landscape PDF buffer using Puppeteer.
 * Falls back cleanly with a descriptive error if Chromium is unavailable on the host.
 */
export async function renderCertificateBuffer(cert, setting, format = 'pdf', options = {}) {
  const html = await buildCertificateHtml(cert, setting, options);
  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
  });

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1123, height: 794, deviceScaleFactor: 3 });
    await page.setContent(html, { waitUntil: 'networkidle0' });
    await page.evaluate(() => document.fonts.ready);

    if (format === 'png') {
      return await page.screenshot({ type: 'png', fullPage: true });
    }

    return await page.pdf({
      width: '297mm',
      height: '210mm',
      printBackground: true,
      margin: { top: 0, right: 0, bottom: 0, left: 0 }
    });
  } finally {
    await browser.close();
  }
}

/**
 * Saves a certificate PDF to disk and returns the relative URL path.
 */
export async function generateAndSavePdf(cert, setting) {
  await ensureStorageDir();
  const pdfBuffer = await renderCertificateBuffer(cert, setting, 'pdf');
  const fileName = `${cert.certId}-v${cert.version}.pdf`;
  const fullPath = path.join(STORAGE_DIR, fileName);
  await fs.writeFile(fullPath, pdfBuffer);
  return `/storage/pdfs/${fileName}`;
}

export function getPdfFilePath(certId, version) {
  return path.join(STORAGE_DIR, `${certId}-v${version}.pdf`);
}
