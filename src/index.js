import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { env } from './config/env.js';
import { apiLimiter } from './middleware/rateLimit.js';
import { startEmailQueueWorker } from './lib/emailService.js';
import authRoutes from './routes/auth.routes.js';
import publicRoutes from './routes/public.routes.js';
import certificateRoutes from './routes/certificates.routes.js';
import adminRoutes from './routes/admin.routes.js';

const app = express();

// Trust reverse proxy (Render, Railway, Nginx, Cloudflare) for accurate rate-limit IPs
app.set('trust proxy', 1);

// Security headers
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' }
  })
);

// Strict CORS: allow only configured frontend origin
app.use(
  cors({
    origin: env.FRONTEND_ORIGIN,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'x-csrf-token', 'x-turnstile-token']
  })
);

app.use(cookieParser());
app.use(express.json({ limit: '2mb' }));
app.use('/api', apiLimiter);

// Static assets (uploaded logos/signatures)
app.use('/uploads', express.static(path.resolve(process.cwd(), 'uploads')));

// Health check
app.get('/api/health', (_req, res) => res.json({ ok: true, env: env.NODE_ENV }));

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/public', publicRoutes);
app.use('/api/certificates', certificateRoutes);
app.use('/api/admin', adminRoutes);

// Global error handler
app.use((err, _req, res, _next) => {
  console.error('[Server Error]', err);
  res.status(err.status || 500).json({
    error: err.message || 'Internal server error'
  });
});

app.listen(env.PORT, () => {
  console.log(`Certificate Server listening on http://localhost:${env.PORT}`);
  startEmailQueueWorker();
});
