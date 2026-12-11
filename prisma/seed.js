import dotenv from 'dotenv';
import bcrypt from 'bcrypt';
import { PrismaClient } from '@prisma/client';
import { computeCertificateHash, generateCertificateId } from '../src/lib/crypto.js';

dotenv.config();
const prisma = new PrismaClient();

async function main() {
  console.log('Seeding database...');

  // 1. Default Institute Settings
  await prisma.setting.upsert({
    where: { id: 1 },
    update: {},
    create: {
      id: 1,
      instituteName: 'TAMIL INFO TECHNOLOGY',
      tagline: 'Software Development, Training & Placements',
      logoUrl: '/logo.png',
      idPrefix: 'TIT',
      verifyBaseUrl: process.env.FRONTEND_ORIGIN
        ? `${process.env.FRONTEND_ORIGIN}/verify`
        : 'http://localhost:5173/verify',
      signatory1Name: 'D. Tamilvanan',
      signatory1Role: 'Authorised Signatory',
      signatory1SigUrl: '/signature.png',
      signatory2Name: null,
      signatory2Role: null,
      contactEmail: 'hr@tamilinfotechnology.com',
      contactPhone: '+91 80567 80587'
    }
  });

  // 2. Seed First ADMIN & Sample ISSUER
  const adminEmail = (process.env.SEED_ADMIN_EMAIL || 'admin@dgltamilinfotech.com').toLowerCase();
  const adminPassword = process.env.SEED_ADMIN_PASSWORD || 'Admin@16042009';
  const adminHash = await bcrypt.hash(adminPassword, 12);

  const admin = await prisma.user.upsert({
    where: { email: adminEmail },
    update: {},
    create: {
      name: process.env.SEED_ADMIN_NAME || 'Admin Director',
      email: adminEmail,
      passwordHash: adminHash,
      role: 'ADMIN',
      active: true
    }
  });

  const issuerHash = await bcrypt.hash('Issuer@123456', 12);
  await prisma.user.upsert({
    where: { email: 'issuer@tamilinfotech.com' },
    update: {},
    create: {
      name: 'Training Coordinator',
      email: 'issuer@tamilinfotech.com',
      passwordHash: issuerHash,
      role: 'ISSUER',
      active: true
    }
  });

  // 3. Seed Sample Certificates (only if registry is empty)
  const existingCount = await prisma.certificate.count();
  if (existingCount === 0) {
    const samples = [
      {
        studentName: 'Subasri R',
        email: 'subasri@example.com',
        gender: 'she',
        course: 'Java Full Stack Developer Program',
        startDate: '2026-10-01',
        endDate: '2026-10-31',
        issueDate: '2026-10-31',
        duration: '1 Month (31 Days)',
        hours: '120 Hours',
        grade: 'A+ (Distinction)',
        mode: 'Offline',
        batch: 'TIT-JFS-26B',
        skills: 'Java, OOP, HTML5 & CSS3, JavaScript, SQL, Spring Boot, REST APIs, Full Stack Integration',
        paragraph:
          'has successfully completed the Java Full Stack Developer Program at TAMIL INFO TECHNOLOGY, conducted from 1 October 2026 to 31 October 2026 (120 Hours), demonstrating strong technical proficiency, discipline, and dedication throughout her training.',
        template: 'green-gold'
      },
      {
        studentName: 'Arjun K',
        email: 'arjun@example.com',
        gender: 'he',
        course: 'MERN Stack Web Development Program',
        startDate: '2026-09-01',
        endDate: '2026-10-15',
        issueDate: '2026-10-15',
        duration: '1 Mo 15 Days',
        hours: '150 Hours',
        grade: 'A+',
        mode: 'Hybrid',
        batch: 'TIT-MERN-26A',
        skills: 'MongoDB, Express.js, React.js, Node.js, ES6+ JavaScript, REST APIs, JWT Auth',
        paragraph:
          'has successfully completed the MERN Stack Web Development Program at TAMIL INFO TECHNOLOGY, conducted from 1 September 2026 to 15 October 2026 (150 Hours), demonstrating strong technical proficiency, discipline, and dedication throughout his training.',
        template: 'corporate-navy'
      },
      {
        studentName: 'Priya Darshini M',
        email: 'priya@example.com',
        gender: 'she',
        course: 'Data Science & Machine Learning Program',
        startDate: '2026-08-01',
        endDate: '2026-09-30',
        issueDate: '2026-09-30',
        duration: '2 Months',
        hours: '160 Hours',
        grade: 'Distinction',
        mode: 'Online',
        batch: 'TIT-DS-26C',
        skills: 'Python, NumPy, Pandas, Data Visualization, Statistics, Scikit-Learn, Machine Learning',
        paragraph:
          'has successfully completed the Data Science & Machine Learning Program at TAMIL INFO TECHNOLOGY, conducted from 1 August 2026 to 30 September 2026 (160 Hours), demonstrating strong technical proficiency, discipline, and dedication throughout her training.',
        template: 'dark-elegant'
      }
    ];

    for (const s of samples) {
      const certId = generateCertificateId('TIT', 2026);
      const hash = computeCertificateHash({ certId, ...s });
      const created = await prisma.certificate.create({
        data: {
          certId,
          ...s,
          designJson: {
            template: s.template,
            stylePreset: 'formal',
            primaryColor: s.template === 'corporate-navy' ? '#0f2942' : s.template === 'dark-elegant' ? '#f5d77a' : '#0b7a3b',
            accentColor: s.template === 'corporate-navy' ? '#94a3b8' : '#c8a23c',
            badgeStyle: 'ribbon',
            badgeText: 'EXCELLENCE AWARD'
          },
          hash,
          issuedById: admin.id
        }
      });

      await prisma.certificateVersion.create({
        data: {
          certificateId: created.id,
          version: 1,
          snapshotJson: created,
          hash,
          reason: 'Initial seed issuance',
          editedById: admin.id
        }
      });
    }
  }

  console.log(`Seed complete. Admin login: ${adminEmail} / ${adminPassword}`);
}

main()
  .catch((e) => {
    console.error('Seed error:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
