import QRCode from 'qrcode';

function esc(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatLongDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  const months = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];
  return `${d} ${months[m - 1]} ${y}`;
}

/**
 * Generates the exact 1123x794 A4-landscape HTML for Puppeteer PDF/PNG rendering.
 * Mirrors the shared React CertificateRenderer component 1:1.
 */
export async function buildCertificateHtml(cert, setting, options = {}) {
  const design = cert.designJson || {};
  const template = cert.template || design.template || 'green-gold';
  const primary = design.primaryColor || '#0b7a3b';
  const accent = design.accentColor || '#c8a23c';
  const stylePreset = design.stylePreset || 'formal';
  const isDark = template === 'dark-elegant' && !options.printSafe;
  const isParchment = template === 'classic-parchment' && !options.printSafe;
  const isWave = template === 'green-gold' || template === 'purple-modern';

  const nameFont =
    design.nameFont ||
    (stylePreset === 'modern'
      ? "'Montserrat', sans-serif"
      : stylePreset === 'elegant'
      ? "'Great Vibes', cursive"
      : "'Playfair Display', serif");
  const bodyFont =
    design.bodyFont ||
    (stylePreset === 'modern'
      ? "'Poppins', sans-serif"
      : stylePreset === 'elegant'
      ? "'Lora', serif"
      : "'Inter', sans-serif");

  const verifyUrl = `${(setting.verifyBaseUrl || 'http://localhost:5173/verify').replace(/\/$/, '')}/${encodeURIComponent(cert.certId)}`;
  const qrDataUrl = await QRCode.toDataURL(verifyUrl, {
    width: 180,
    margin: 1,
    color: { dark: '#0f172a', light: '#ffffff' }
  });

  const skillsList = (cert.skills || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 12);

  const detailItems = [
    { k: 'Duration', v: cert.duration },
    { k: 'Training Hours', v: cert.hours },
    { k: 'Grade', v: cert.grade },
    { k: 'Mode', v: cert.mode },
    { k: 'Batch Code', v: cert.batch }
  ].filter((d) => d.v && String(d.v).trim());

  const bgCss = options.printSafe
    ? '#ffffff'
    : isDark
    ? '#0b1120'
    : isParchment
    ? 'radial-gradient(circle at center, #fdfaf0 0%, #f5ebd4 100%)'
    : '#ffffff';

  const textMain = isDark ? '#f8fafc' : isParchment ? '#2c1e12' : '#0f172a';
  const textMuted = isDark ? '#cbd5e1' : '#64748b';
  const headingColor = isDark ? '#f5d77a' : primary;

  const waveSvg = isWave
    ? `<path d="M 1035 0 C 1085 160, 1105 420, 1020 794 L 1123 794 L 1123 0 Z" fill="${primary}" opacity="0.92"/>
       <path d="M 1024 0 C 1076 160, 1096 420, 1010 794 L 1022 794 C 1107 420, 1086 160, 1035 0 Z" fill="url(#goldGrad)"/>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=Dancing+Script:wght@700&family=Great+Vibes&family=Inter:wght@400;500;600;700&family=Lora:wght@400;600;700&family=Montserrat:wght@600;700;800&family=Playfair+Display:wght@600;700;800&family=Poppins:wght@400;600;700&display=swap" rel="stylesheet" />
<style>
  @page { size: 1123px 794px; margin: 0; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { width: 1123px; height: 794px; overflow: hidden; font-family: ${bodyFont}; background: ${bgCss}; color: ${textMain}; }
  .canvas { position: relative; width: 1123px; height: 794px; }
  .decor { position: absolute; inset: 0; z-index: 1; pointer-events: none; }
  .watermark-sample { position: absolute; inset: 0; z-index: 20; display: ${options.sample ? 'grid' : 'none'}; place-items: center; font-size: 150px; font-weight: 800; letter-spacing: 18px; color: rgba(220,38,38,0.14); transform: rotate(-28deg); }
  .inner { position: relative; z-index: 5; width: 100%; height: 100%; padding: ${options.printSafe ? '62px 92px' : '50px 88px'}; display: flex; flex-direction: column; align-items: center; justify-content: space-between; text-align: center; }
  .header { display: flex; align-items: center; justify-content: center; gap: 12px; padding-bottom: 8px; border-bottom: 1px solid rgba(15,23,42,0.12); }
  .inst-name { font-size: 18px; font-weight: 800; letter-spacing: 2.2px; color: ${headingColor}; text-transform: uppercase; }
  .inst-tag { font-size: 11px; font-weight: 600; letter-spacing: 1px; color: ${textMuted}; text-transform: uppercase; margin-top: 2px; }
  .heading { font-family: ${nameFont}; font-size: 28px; font-weight: 700; letter-spacing: 4px; color: ${headingColor}; text-transform: uppercase; }
  .intro { margin-top: 4px; font-size: 12px; font-weight: 600; letter-spacing: 1.8px; color: ${textMuted}; text-transform: uppercase; }
  .student-name { font-family: ${nameFont}; font-size: 42px; font-weight: 700; color: ${textMain}; padding: 0 20px 4px; line-height: 1.28; }
  .underline { width: 320px; height: 2px; margin: 6px auto 0; background: linear-gradient(135deg, #b8860b 0%, #f5d77a 50%, #b8860b 100%); }
  .body-p { max-width: 700px; font-size: 15.5px; line-height: 1.58; color: ${textMain}; }
  .skills-title { font-size: 9.5px; font-weight: 700; letter-spacing: 1.6px; color: ${textMuted}; margin-bottom: 5px; }
  .chips { display: flex; flex-wrap: wrap; justify-content: center; gap: 5px; max-width: 780px; }
  .chip { padding: 2.5px 9px; border-radius: 999px; font-size: 10.5px; font-weight: 600; color: ${headingColor}; border: 1px solid rgba(148,163,184,0.35); background: rgba(148,163,184,0.08); }
  .details { display: flex; align-items: center; justify-content: center; border-top: 1px solid rgba(148,163,184,0.28); border-bottom: 1px solid rgba(148,163,184,0.28); padding: 6px 12px; }
  .detail-cell { padding: 0 15px; border-right: 1px solid rgba(148,163,184,0.28); text-align: center; }
  .detail-cell:last-child { border-right: none; }
  .dk { font-size: 9px; font-weight: 700; letter-spacing: 1px; color: ${textMuted}; text-transform: uppercase; display: block; }
  .dv { font-size: 11.5px; font-weight: 700; color: ${textMain}; }
  .footer { width: 100%; display: grid; grid-template-columns: 1.15fr auto 1.25fr; align-items: end; gap: 16px; }
  .qr-card { display: inline-flex; align-items: center; gap: 9px; padding: 5px 10px 5px 5px; border-radius: 8px; background: #fff; border: 1px solid rgba(15,23,42,0.14); text-align: left; }
  .qr-card img { width: 90px; height: 90px; display: block; }
  .signatories { display: flex; justify-content: flex-end; gap: 18px; }
  .sig-box { min-width: 140px; text-align: center; }
  .sig-script { font-family: 'Dancing Script', cursive; font-size: 25px; font-weight: 700; color: ${isDark ? '#fde68a' : '#1e3a8a'}; line-height: 1.1; margin-bottom: 3px; }
  .sig-line { height: 1.5px; background: #64748b; margin-bottom: 4px; }
  .sig-name { font-size: 11.5px; font-weight: 700; color: ${textMain}; }
  .sig-role { font-size: 10px; font-weight: 600; color: ${headingColor}; }
  .sig-org { font-size: 9px; color: ${textMuted}; }
</style>
</head>
<body>
  <div class="canvas">
    <svg class="decor" viewBox="0 0 1123 794" width="1123" height="794" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <pattern id="gPat" width="64" height="64" patternUnits="userSpaceOnUse">
          <circle cx="32" cy="32" r="24" fill="none" stroke="${primary}" stroke-width="0.6" opacity="0.05"/>
        </pattern>
        <linearGradient id="goldGrad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#b8860b"/><stop offset="50%" stop-color="#f5d77a"/><stop offset="100%" stop-color="#b8860b"/>
        </linearGradient>
      </defs>
      <rect width="1123" height="794" fill="url(#gPat)"/>
      <rect x="24" y="24" width="1075" height="746" fill="none" stroke="${primary}" stroke-width="1.5" opacity="0.85"/>
      <rect x="32" y="32" width="1059" height="730" fill="none" stroke="${accent}" stroke-width="1" opacity="0.75"/>
      ${waveSvg}
    </svg>

    <div class="watermark-sample">SAMPLE</div>

    <div class="inner">
      <div class="header">
        <div>
          <div class="inst-name">${esc(setting.instituteName)}</div>
          <div class="inst-tag">${esc(setting.tagline)}</div>
        </div>
      </div>

      <div>
        <div class="heading">CERTIFICATE OF COMPLETION</div>
        <div class="intro">This is to certify that</div>
        <div class="student-name">${esc(cert.studentName)}</div>
        <div class="underline"></div>
      </div>

      <div class="body-p">${esc(cert.paragraph)}</div>

      ${
        skillsList.length
          ? `<div>
               <div class="skills-title">SKILLS COVERED</div>
               <div class="chips">${skillsList.map((s) => `<span class="chip">${esc(s)}</span>`).join('')}</div>
             </div>`
          : ''
      }

      ${
        detailItems.length
          ? `<div class="details">${detailItems
              .map((d) => `<div class="detail-cell"><span class="dk">${esc(d.k)}</span><span class="dv">${esc(d.v)}</span></div>`)
              .join('')}</div>`
          : ''
      }

      <div class="footer">
        <div style="text-align:left;">
          <div style="margin-bottom:6px;font-size:11px;">
            <span style="color:${textMuted};font-weight:700;letter-spacing:1px;">ISSUED ON </span>
            <strong>${esc(formatLongDate(cert.issueDate))}</strong>
          </div>
          <div class="qr-card">
            <img src="${qrDataUrl}" alt="QR" />
            <div>
              <div style="font-size:9.5px;font-weight:700;color:${primary};text-transform:uppercase;">Scan to verify</div>
              <div style="font-family:monospace;font-size:10.5px;font-weight:700;color:#0f172a;">${esc(cert.certId)}</div>
              <div style="font-size:8.5px;color:#475569;max-width:145px;word-break:break-all;">${esc(verifyUrl)}</div>
            </div>
          </div>
        </div>

        <div style="position:relative;width:96px;height:96px;display:flex;align-items:center;justify-content:center;">
          <svg width="96" height="96" viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg" style="position:absolute;inset:0;">
            <defs><path id="sPath" d="M 60, 101 a 41,41 0 1,1 0,-82 a 41,41 0 1,1 0,82"/></defs>
            <circle cx="60" cy="60" r="55" fill="none" stroke="${headingColor}" stroke-width="2" opacity="0.88"/>
            <circle cx="60" cy="60" r="50" fill="none" stroke="${accent}" stroke-width="1" stroke-dasharray="3 2"/>
            <circle cx="60" cy="60" r="30" fill="none" stroke="${headingColor}" stroke-width="1.2" opacity="0.65"/>
            <text fill="${headingColor}" font-size="7.2" font-weight="700" letter-spacing="1.3">
              <textPath href="#sPath" startOffset="50%" text-anchor="middle">${esc(setting.instituteName)}</textPath>
            </text>
          </svg>
        </div>

        <div class="signatories">
          <div class="sig-box">
            <div class="sig-script">${esc(setting.signatory1Name)}</div>
            <div class="sig-line"></div>
            <div class="sig-name">${esc(setting.signatory1Name)}</div>
            <div class="sig-role">${esc(setting.signatory1Role)}</div>
            <div class="sig-org">${esc(setting.instituteName)}</div>
          </div>
          ${
            setting.signatory2Name
              ? `<div class="sig-box">
                   <div class="sig-script">${esc(setting.signatory2Name)}</div>
                   <div class="sig-line"></div>
                   <div class="sig-name">${esc(setting.signatory2Name)}</div>
                   <div class="sig-role">${esc(setting.signatory2Role || 'Trainer')}</div>
                   <div class="sig-org">${esc(setting.instituteName)}</div>
                 </div>`
              : ''
          }
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;
}
