import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
import cookieParser from 'cookie-parser';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import nunjucks from 'nunjucks';
import multer from 'multer';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { getDb, hashPassword, verifyPassword } from './server/db.ts';

const app = express();
app.set('trust proxy', 1);

const PORT = 3000;
const BASE_DIR = process.cwd();
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const UPLOAD_DIR = path.resolve(BASE_DIR, 'static', 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// Nunjucks configured for Jinja2-compatible templates
const nunjucksEnv = nunjucks.configure(path.join(BASE_DIR, 'templates'), {
  autoescape: true,
  express: app,
  noCache: true,
});

nunjucksEnv.addGlobal('url_for', (endpoint: string, params?: Record<string, unknown>) => {
  if (endpoint === 'static' && params?.filename) {
    return `/static/${String(params.filename)}`;
  }
  return '/';
});

nunjucksEnv.addFilter('int', (val: unknown) => Math.round(Number(val) || 0));
nunjucksEnv.addFilter('lower', (val: unknown) => String(val ?? '').toLowerCase());

const SERVICE_CATEGORIES = [
  { name: 'Electrician', slug: 'Electrician', tagline: 'MCB, wiring, fans & inverter repairs', avg_rate: '₹300–₹850' },
  { name: 'Plumber', slug: 'Plumber', tagline: 'Leaks, CPVC piping, tanks & taps', avg_rate: '₹280–₹750' },
  { name: 'Carpenter', slug: 'Carpenter', tagline: 'Wardrobes, door locks & kitchen fittings', avg_rate: '₹350–₹900' },
  { name: 'Painter', slug: 'Painter', tagline: 'Interior emulsion, putty & waterproofing', avg_rate: '₹400–₹2,800' },
  { name: 'House Cleaning', slug: 'House Cleaning', tagline: 'Deep kitchen, bathroom & sofa care', avg_rate: '₹280–₹1,800' },
  { name: 'Appliance Repair', slug: 'Appliance Repair', tagline: 'AC, washing machine & fridge repair', avg_rate: '₹350–₹1,200' },
  { name: 'Gardening', slug: 'Gardening', tagline: 'Terrace gardens, drip & pruning', avg_rate: '₹300–₹950' },
  { name: 'Home Maintenance', slug: 'Home Maintenance', tagline: 'Monsoon sealing, drilling & upkeep', avg_rate: '₹300–₹800' },
  { name: 'Driver', slug: 'Driver', tagline: 'Verified city & outstation chauffeurs', avg_rate: '₹250–₹1,200' },
  { name: 'Other Household Services', slug: 'Other Household Services', tagline: 'Shifting help, pest care & custom errands', avg_rate: '₹250–₹1,000' },
];

interface SessionPayload {
  userId?: number;
  role?: string;
  csrfToken: string;
  flash?: Array<[string, string]>;
}

function signSession(payload: SessionPayload): string {
  const data = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifySessionToken(token: string | undefined): SessionPayload | null {
  if (!token || !token.includes('.')) return null;
  const [data, sig] = token.split('.', 2);
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  try {
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    return JSON.parse(Buffer.from(data, 'base64url').toString('utf-8')) as SessionPayload;
  } catch {
    return null;
  }
}

function writeSessionCookie(req: Request, res: Response, payload: SessionPayload): void {
  const signed = signSession(payload);
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  const origin = String(req.headers.origin || '');
  const referer = String(req.headers.referer || '');
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '');
  const isHttps =
    req.secure ||
    proto.includes('https') ||
    origin.startsWith('https://') ||
    referer.startsWith('https://') ||
    host.includes('.run.app');
  const parts = [`sewamitra_sess=${signed}`, 'Path=/', 'HttpOnly', 'Max-Age=604800'];
  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function pushFlash(req: Request, res: Response, category: string, message: string): void {
  const sess = req.sessionData!;
  sess.flash = [...(sess.flash || []), [category, message]];
  writeSessionCookie(req, res, sess);
}

interface CurrentUser {
  id: number;
  full_name: string;
  email: string;
  phone: string;
  role: string;
  city: string;
  area: string;
  avatar_url: string;
  is_active: number;
  created_at: string;
}

declare global {
  namespace Express {
    interface Request {
      sessionData?: SessionPayload;
      currentUser?: CurrentUser | null;
      unreadNotifications?: number;
      flashMessages?: Array<[string, string]>;
    }
  }
}

app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(cookieParser());

// Static files & generated image assets
app.use('/static', express.static(path.join(BASE_DIR, 'static')));
app.use('/src/assets', express.static(path.join(BASE_DIR, 'src', 'assets')));

// Session & template locals middleware
app.use((req: Request, res: Response, next: NextFunction) => {
  const db = getDb();
  let sess = verifySessionToken(req.cookies?.sewamitra_sess);
  if (!sess) {
    sess = { csrfToken: crypto.randomBytes(24).toString('hex'), flash: [] };
    writeSessionCookie(req, res, sess);
  }
  req.sessionData = sess;

  const poppedFlash = sess.flash || [];
  if (poppedFlash.length > 0 && req.method === 'GET') {
    sess.flash = [];
    writeSessionCookie(req, res, sess);
  }
  req.flashMessages = poppedFlash;

  req.currentUser = null;
  req.unreadNotifications = 0;

  if (sess.userId) {
    const user = db
      .prepare('SELECT id, full_name, email, phone, role, city, area, avatar_url, is_active, created_at FROM users WHERE id = ?')
      .get(sess.userId) as CurrentUser | undefined;
    if (user && user.is_active) {
      req.currentUser = user;
      const unread = db.prepare('SELECT COUNT(*) AS cnt FROM notifications WHERE user_id = ? AND is_read = 0').get(user.id) as { cnt: number };
      req.unreadNotifications = unread.cnt;
    } else {
      sess.userId = undefined;
      sess.role = undefined;
      writeSessionCookie(req, res, sess);
    }
  }

  res.locals.current_user = req.currentUser;
  res.locals.unread_notifications = req.unreadNotifications;
  res.locals.csrf_token = sess.csrfToken;
  res.locals.flash_messages = req.flashMessages;
  res.locals.current_path = req.path;
  next();
});

function verifyCsrf(req: Request): boolean {
  const expected = req.sessionData?.csrfToken;
  const supplied = req.body?.csrf_token || req.headers['x-csrf-token'];
  if (expected && supplied) {
    try {
      if (crypto.timingSafeEqual(Buffer.from(String(supplied)), Buffer.from(String(expected)))) {
        return true;
      }
    } catch {
      // fall through to Origin check
    }
  }
  const origin = req.headers.origin;
  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (origin && hostHeader) {
    try {
      return new URL(origin).host === hostHeader;
    } catch {
      return false;
    }
  }
  return false;
}

function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.currentUser) {
    if (req.path.startsWith('/api/')) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
    return;
  }
  next();
}

function requireRole(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.currentUser) {
      if (req.path.startsWith('/api/')) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
      return;
    }
    if (!roles.includes(req.currentUser.role)) {
      if (req.path.startsWith('/api/')) {
        res.status(403).json({ error: 'Access denied for your role.' });
        return;
      }
      res.redirect('/dashboard');
      return;
    }
    next();
  };
}

function redirectForRole(role: string): string {
  if (role === 'worker') return '/dashboard/worker';
  if (role === 'community') return '/community';
  if (role === 'business') return '/businesses';
  if (role === 'admin') return '/admin';
  return '/dashboard/customer';
}

function notifyUser(userId: number, title: string, message: string, category = 'System', linkUrl = '/notifications'): void {
  const db = getDb();
  db.prepare('INSERT INTO notifications (user_id, title, message, category, link_url) VALUES (?, ?, ?, ?, ?)').run(
    userId,
    title,
    message,
    category,
    linkUrl
  );
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      cb(null, `doc_${crypto.randomBytes(6).toString('hex')}${ext}`);
    },
  }),
  limits: { fileSize: 4 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = new Set(['.png', '.jpg', '.jpeg', '.webp', '.pdf']);
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, allowed.has(ext));
  },
});

// ========================
// PAGE ROUTES (20 PAGES)
// ========================

app.get('/', (req, res) => {
  const db = getDb();
  const featured_workers = db
    .prepare(
      `SELECT u.id, u.full_name, u.city, u.area, u.avatar_url,
              wp.primary_category, wp.skills, wp.experience_years, wp.hourly_rate,
              wp.availability_status, wp.verification_status, wp.avg_rating, wp.total_reviews, wp.completed_jobs
       FROM users u
       JOIN worker_profiles wp ON wp.user_id = u.id
       WHERE u.role = 'worker' AND u.is_active = 1
       ORDER BY (u.avatar_url != '') DESC, wp.verification_status = 'Verified' DESC, wp.avg_rating DESC
       LIMIT 4`
    )
    .all();

  const nearby_services = db
    .prepare(
      `SELECT s.*, u.full_name AS worker_name, u.area, u.city, wp.verification_status, wp.avg_rating
       FROM services s
       JOIN users u ON u.id = s.worker_id
       JOIN worker_profiles wp ON wp.user_id = u.id
       WHERE s.is_active = 1
         AND s.id IN (SELECT MIN(id) FROM services WHERE is_active = 1 GROUP BY category)
       ORDER BY s.id ASC
       LIMIT 6`
    )
    .all();

  const community_projects = db
    .prepare(
      `SELECT cj.*, cp.organization_name, cp.organization_type
       FROM community_jobs cj
       JOIN community_profiles cp ON cp.user_id = cj.community_id
       ORDER BY cj.id DESC
       LIMIT 2`
    )
    .all();

  const businesses = db.prepare('SELECT * FROM business_profiles WHERE verified = 1 ORDER BY id ASC LIMIT 4').all();

  const testimonials = db
    .prepare(
      `SELECT r.*, u1.full_name AS reviewer_name, u1.area AS reviewer_area,
              u2.full_name AS reviewee_name, b.category
       FROM reviews r
       JOIN users u1 ON u1.id = r.reviewer_id
       JOIN users u2 ON u2.id = r.reviewee_id
       JOIN bookings b ON b.id = r.booking_id
       WHERE r.reviewer_role = 'customer'
       ORDER BY r.id DESC
       LIMIT 3`
    )
    .all();

  res.render('home.html', {
    categories: SERVICE_CATEGORIES,
    featured_workers,
    nearby_services,
    community_projects,
    businesses,
    testimonials,
  });
});

app.get('/about', (_req, res) => {
  const db = getDb();
  const stats = {
    workers: (db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'worker'").get() as { c: number }).c,
    verified_workers: (db.prepare("SELECT COUNT(*) AS c FROM worker_profiles WHERE verification_status = 'Verified'").get() as { c: number }).c,
    communities: (db.prepare('SELECT COUNT(*) AS c FROM community_profiles').get() as { c: number }).c,
    businesses: (db.prepare('SELECT COUNT(*) AS c FROM business_profiles').get() as { c: number }).c,
  };
  res.render('about.html', { stats });
});

app.get('/login', (req, res) => {
  const db = getDb();
  const admin_exists = (db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'admin'").get() as { c: number }).c > 0;
  res.render('auth_customer.html', { active_tab: 'login', admin_exists });
});

app.post('/login', (req, res) => {
  if (!verifyCsrf(req)) {
    pushFlash(req, res, 'error', 'Invalid security token. Please try again.');
    res.redirect('/login');
    return;
  }
  const db = getDb();
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (!email || !password) {
    pushFlash(req, res, 'error', 'Email and password are required.');
    res.redirect('/login');
    return;
  }
  const user = db.prepare('SELECT * FROM users WHERE LOWER(email) = ?').get(email) as (CurrentUser & { password_hash: string }) | undefined;
  if (!user || !verifyPassword(password, user.password_hash)) {
    pushFlash(req, res, 'error', 'Invalid email or password.');
    res.redirect('/login');
    return;
  }
  if (!user.is_active) {
    pushFlash(req, res, 'error', 'Your account is suspended. Contact Safety & Support.');
    res.redirect('/login');
    return;
  }

  req.sessionData = {
    userId: user.id,
    role: user.role,
    csrfToken: crypto.randomBytes(24).toString('hex'),
    flash: [['success', `Welcome back, ${user.full_name}.`]],
  };
  writeSessionCookie(req, res, req.sessionData);

  const nextUrl = typeof req.query.next === 'string' && req.query.next.startsWith('/') ? req.query.next : '';
  res.redirect(nextUrl || redirectForRole(user.role));
});

app.get('/register/customer', (_req, res) => {
  const db = getDb();
  const admin_exists = (db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'admin'").get() as { c: number }).c > 0;
  res.render('auth_customer.html', { active_tab: 'register', admin_exists });
});

app.post('/register/customer', (req, res) => {
  if (!verifyCsrf(req)) {
    pushFlash(req, res, 'error', 'Security validation failed.');
    res.redirect('/register/customer');
    return;
  }
  const db = getDb();
  const full_name = String(req.body.full_name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const phone = String(req.body.phone || '').trim();
  const password = String(req.body.password || '');
  const city = String(req.body.city || 'Pune').trim();
  const area = String(req.body.area || '').trim();
  const address = String(req.body.address || '').trim();

  if (full_name.length < 2 || !email.includes('@') || phone.length < 8 || password.length < 6) {
    pushFlash(req, res, 'error', 'Please enter valid name, email, phone, and password (min 6 chars).');
    res.redirect('/register/customer');
    return;
  }
  if (db.prepare('SELECT id FROM users WHERE LOWER(email) = ?').get(email)) {
    pushFlash(req, res, 'error', 'An account with this email already exists.');
    res.redirect('/register/customer');
    return;
  }

  const uid = Number(
    db
      .prepare("INSERT INTO users (full_name, email, phone, password_hash, role, city, area) VALUES (?, ?, ?, ?, 'customer', ?, ?)")
      .run(full_name, email, phone, hashPassword(password), city, area).lastInsertRowid
  );
  db.prepare('INSERT INTO customer_profiles (user_id, address) VALUES (?, ?)').run(uid, address || `${area}, ${city}`);
  db.prepare('INSERT INTO wallet (user_id, balance, escrow_balance) VALUES (?, 500.0, 0.0)').run(uid);
  notifyUser(uid, 'Welcome to SEWAMITRA', 'Your customer account is ready with ₹500 welcome cooperative credit.', 'System', '/dashboard/customer');

  req.sessionData = {
    userId: uid,
    role: 'customer',
    csrfToken: crypto.randomBytes(24).toString('hex'),
    flash: [['success', 'Customer account created successfully.']],
  };
  writeSessionCookie(req, res, req.sessionData);
  res.redirect('/dashboard/customer');
});

app.get('/register/worker', (_req, res) => {
  res.render('auth_worker.html', { categories: SERVICE_CATEGORIES });
});

app.post('/register/worker', (req, res) => {
  if (!verifyCsrf(req)) {
    pushFlash(req, res, 'error', 'Security validation failed.');
    res.redirect('/register/worker');
    return;
  }
  const db = getDb();
  const full_name = String(req.body.full_name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const phone = String(req.body.phone || '').trim();
  const password = String(req.body.password || '');
  const city = String(req.body.city || 'Pune').trim();
  const area = String(req.body.area || '').trim();
  const primary_category = String(req.body.primary_category || 'Electrician').trim();
  const skills = String(req.body.skills || '').trim();
  const experience_years = Math.max(0, Number(req.body.experience_years) || 1);
  const hourly_rate = Math.max(100, Number(req.body.hourly_rate) || 300);
  const bio = String(req.body.bio || '').trim();

  if (full_name.length < 2 || !email.includes('@') || password.length < 6 || !skills) {
    pushFlash(req, res, 'error', 'Please complete all required worker profile fields.');
    res.redirect('/register/worker');
    return;
  }
  if (db.prepare('SELECT id FROM users WHERE LOWER(email) = ?').get(email)) {
    pushFlash(req, res, 'error', 'An account with this email already exists.');
    res.redirect('/register/worker');
    return;
  }

  const uid = Number(
    db
      .prepare("INSERT INTO users (full_name, email, phone, password_hash, role, city, area) VALUES (?, ?, ?, ?, 'worker', ?, ?)")
      .run(full_name, email, phone, hashPassword(password), city, area).lastInsertRowid
  );
  db.prepare(
    `INSERT INTO worker_profiles (user_id, primary_category, skills, experience_years, bio, hourly_rate, availability_status, verification_status)
     VALUES (?, ?, ?, ?, ?, ?, 'Available', 'Pending')`
  ).run(uid, primary_category, skills, experience_years, bio, hourly_rate);
  db.prepare(
    "INSERT INTO services (worker_id, category, title, description, base_price, price_unit, estimated_duration) VALUES (?, ?, ?, ?, ?, 'per visit', '1-2 hrs')"
  ).run(uid, primary_category, `${primary_category} Inspection & Service`, bio || `Independent ${primary_category} services`, hourly_rate);
  db.prepare('INSERT INTO wallet (user_id, balance, escrow_balance) VALUES (?, 0.0, 0.0)').run(uid);
  notifyUser(uid, 'Upload ID Verification', 'Upload your Aadhaar or trade license from your dashboard to earn the Verified badge.', 'Verification', '/dashboard/worker');

  req.sessionData = {
    userId: uid,
    role: 'worker',
    csrfToken: crypto.randomBytes(24).toString('hex'),
    flash: [['success', 'Independent Worker profile created! You manage your own rates and schedule.']],
  };
  writeSessionCookie(req, res, req.sessionData);
  res.redirect('/dashboard/worker');
});

app.get('/register/community', (_req, res) => {
  res.render('auth_community.html');
});

app.post('/register/community', (req, res) => {
  if (!verifyCsrf(req)) {
    pushFlash(req, res, 'error', 'Security validation failed.');
    res.redirect('/register/community');
    return;
  }
  const db = getDb();
  const organization_name = String(req.body.organization_name || '').trim();
  const organization_type = String(req.body.organization_type || 'Housing Society').trim();
  const full_name = String(req.body.full_name || organization_name).trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const phone = String(req.body.phone || '').trim();
  const password = String(req.body.password || '');
  const city = String(req.body.city || 'Pune').trim();
  const area = String(req.body.area || '').trim();
  const address = String(req.body.address || '').trim();
  const member_count = Math.max(1, Number(req.body.member_count) || 50);
  const registration_no = String(req.body.registration_no || '').trim();

  if (organization_name.length < 2 || !email.includes('@') || password.length < 6) {
    pushFlash(req, res, 'error', 'Please enter organization name, email, and password (min 6 chars).');
    res.redirect('/register/community');
    return;
  }
  if (db.prepare('SELECT id FROM users WHERE LOWER(email) = ?').get(email)) {
    pushFlash(req, res, 'error', 'An account with this email already exists.');
    res.redirect('/register/community');
    return;
  }

  const uid = Number(
    db
      .prepare("INSERT INTO users (full_name, email, phone, password_hash, role, city, area) VALUES (?, ?, ?, ?, 'community', ?, ?)")
      .run(full_name, email, phone, hashPassword(password), city, area).lastInsertRowid
  );
  db.prepare(
    'INSERT INTO community_profiles (user_id, organization_name, organization_type, registration_no, member_count, address, coordinator_phone) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(uid, organization_name, organization_type, registration_no, member_count, address || `${area}, ${city}`, phone);
  db.prepare('INSERT INTO wallet (user_id, balance, escrow_balance) VALUES (?, 5000.0, 0.0)').run(uid);

  req.sessionData = {
    userId: uid,
    role: 'community',
    csrfToken: crypto.randomBytes(24).toString('hex'),
    flash: [['success', 'Community account created! Post group jobs and assign multiple workers.']],
  };
  writeSessionCookie(req, res, req.sessionData);
  res.redirect('/community');
});

app.get('/register/business', (_req, res) => {
  res.render('auth_business.html');
});

app.post('/register/business', (req, res) => {
  if (!verifyCsrf(req)) {
    pushFlash(req, res, 'error', 'Security validation failed.');
    res.redirect('/register/business');
    return;
  }
  const db = getDb();
  const business_name = String(req.body.business_name || '').trim();
  const category = String(req.body.category || 'Electrical & Hardware').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const phone = String(req.body.phone || '').trim();
  const password = String(req.body.password || '');
  const city = String(req.body.city || 'Pune').trim();
  const area = String(req.body.area || '').trim();
  const address = String(req.body.address || '').trim();
  const products_services = String(req.body.products_services || '').trim();
  const description = String(req.body.description || '').trim();

  if (business_name.length < 2 || !email.includes('@') || password.length < 6) {
    pushFlash(req, res, 'error', 'Please enter business name, email, and password (min 6 chars).');
    res.redirect('/register/business');
    return;
  }
  if (db.prepare('SELECT id FROM users WHERE LOWER(email) = ?').get(email)) {
    pushFlash(req, res, 'error', 'An account with this email already exists.');
    res.redirect('/register/business');
    return;
  }

  const uid = Number(
    db
      .prepare("INSERT INTO users (full_name, email, phone, password_hash, role, city, area) VALUES (?, ?, ?, ?, 'business', ?, ?)")
      .run(business_name, email, phone, hashPassword(password), city, area).lastInsertRowid
  );
  db.prepare(
    'INSERT INTO business_profiles (user_id, business_name, category, description, address, city, phone, products_services) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(uid, business_name, category, description, address || `${area}, ${city}`, city, phone, products_services);
  db.prepare('INSERT INTO wallet (user_id, balance, escrow_balance) VALUES (?, 0.0, 0.0)').run(uid);

  req.sessionData = {
    userId: uid,
    role: 'business',
    csrfToken: crypto.randomBytes(24).toString('hex'),
    flash: [['success', 'Local Business profile published in the directory.']],
  };
  writeSessionCookie(req, res, req.sessionData);
  res.redirect('/businesses');
});

app.post('/admin/setup', (req, res) => {
  if (!verifyCsrf(req)) {
    pushFlash(req, res, 'error', 'Security validation failed.');
    res.redirect('/login');
    return;
  }
  const db = getDb();
  const existing = db.prepare("SELECT id FROM users WHERE role = 'admin'").get();
  if (existing) {
    pushFlash(req, res, 'error', 'An administrator account is already configured.');
    res.redirect('/login');
    return;
  }
  const envPasscode = process.env.ADMIN_PASSCODE || '';
  if (envPasscode) {
    const supplied = String(req.body.passcode || '');
    if (supplied !== envPasscode) {
      pushFlash(req, res, 'error', 'Invalid ADMIN_PASSCODE.');
      res.redirect('/login');
      return;
    }
  }
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const full_name = String(req.body.full_name || 'SEWAMITRA Cooperative Admin').trim();
  if (!email.includes('@') || password.length < 8) {
    pushFlash(req, res, 'error', 'Admin setup requires valid email and password (min 8 chars).');
    res.redirect('/login');
    return;
  }
  const uid = Number(
    db
      .prepare("INSERT INTO users (full_name, email, phone, password_hash, role, city, area) VALUES (?, ?, '+91 90000 00000', ?, 'admin', 'Pune', 'HQ')")
      .run(full_name, email, hashPassword(password)).lastInsertRowid
  );
  db.prepare('INSERT INTO wallet (user_id, balance, escrow_balance) VALUES (?, 0.0, 0.0)').run(uid);

  req.sessionData = {
    userId: uid,
    role: 'admin',
    csrfToken: crypto.randomBytes(24).toString('hex'),
    flash: [['success', 'Cooperative Administrator account activated.']],
  };
  writeSessionCookie(req, res, req.sessionData);
  res.redirect('/admin');
});

app.all('/logout', (req, res) => {
  req.sessionData = {
    csrfToken: crypto.randomBytes(24).toString('hex'),
    flash: [['info', 'You have been signed out.']],
  };
  writeSessionCookie(req, res, req.sessionData);
  res.redirect('/');
});

app.get('/dashboard', requireAuth, (req, res) => {
  res.redirect(redirectForRole(req.currentUser!.role));
});

app.get('/dashboard/customer', requireRole('customer', 'admin'), (req, res) => {
  const db = getDb();
  const uid = req.currentUser!.id;
  const profile = db.prepare('SELECT * FROM customer_profiles WHERE user_id = ?').get(uid);
  const wallet = db.prepare('SELECT * FROM wallet WHERE user_id = ?').get(uid);
  const bookings = db
    .prepare(
      `SELECT b.*, u.full_name AS worker_name, u.phone AS worker_phone, wp.primary_category
       FROM bookings b
       JOIN users u ON u.id = b.worker_id
       LEFT JOIN worker_profiles wp ON wp.user_id = u.id
       WHERE b.customer_id = ?
       ORDER BY b.id DESC`
    )
    .all(uid);
  const unread_messages = (db.prepare('SELECT COUNT(*) AS cnt FROM messages WHERE receiver_id = ? AND is_read = 0').get(uid) as { cnt: number }).cnt;
  res.render('dashboard_customer.html', { profile, wallet, bookings, unread_messages, categories: SERVICE_CATEGORIES });
});

app.get('/dashboard/worker', requireRole('worker', 'admin'), (req, res) => {
  const db = getDb();
  const uid = req.currentUser!.id;
  const worker_profile = db.prepare('SELECT * FROM worker_profiles WHERE user_id = ?').get(uid);
  const wallet = db.prepare('SELECT * FROM wallet WHERE user_id = ?').get(uid);
  const services = db.prepare('SELECT * FROM services WHERE worker_id = ? ORDER BY id DESC').all(uid);
  const bookings = db
    .prepare(
      `SELECT b.*, u.full_name AS customer_name, u.phone AS customer_phone, u.area AS customer_area
       FROM bookings b
       JOIN users u ON u.id = b.customer_id
       WHERE b.worker_id = ?
       ORDER BY b.id DESC`
    )
    .all(uid);
  const docs = db.prepare('SELECT * FROM verification_documents WHERE worker_id = ? ORDER BY id DESC').all(uid);
  const transactions = db.prepare('SELECT * FROM transactions WHERE user_id = ? ORDER BY id DESC LIMIT 6').all(uid);
  res.render('dashboard_worker.html', { worker_profile, wallet, services, bookings, docs, transactions, categories: SERVICE_CATEGORIES });
});

app.get('/services', (_req, res) => {
  const db = getDb();
  const counts: Record<string, number> = {};
  for (const row of db.prepare('SELECT category, COUNT(*) AS cnt FROM services WHERE is_active = 1 GROUP BY category').all() as Array<{ category: string; cnt: number }>) {
    counts[row.category] = row.cnt;
  }
  const services = db
    .prepare(
      `SELECT s.*, u.full_name AS worker_name, u.city, u.area, wp.avg_rating, wp.verification_status
       FROM services s
       JOIN users u ON u.id = s.worker_id
       JOIN worker_profiles wp ON wp.user_id = u.id
       WHERE s.is_active = 1
       ORDER BY wp.avg_rating DESC, s.base_price ASC`
    )
    .all();
  res.render('services.html', { categories: SERVICE_CATEGORIES, counts, services });
});

app.get('/workers', (req, res) => {
  const db = getDb();
  const q = String(req.query.q || '').trim();
  const category = String(req.query.category || '').trim();
  const location = String(req.query.location || '').trim();
  const availability = String(req.query.availability || '').trim();
  const max_rate = String(req.query.max_rate || '').trim();

  let sql = `
    SELECT u.id, u.full_name, u.city, u.area, u.avatar_url,
           wp.primary_category, wp.skills, wp.experience_years, wp.bio, wp.hourly_rate,
           wp.service_radius_km, wp.availability_status, wp.verification_status,
           wp.avg_rating, wp.total_reviews, wp.completed_jobs
    FROM users u
    JOIN worker_profiles wp ON wp.user_id = u.id
    WHERE u.role = 'worker' AND u.is_active = 1
  `;
  const params: Array<string | number> = [];
  if (category) {
    sql += ' AND wp.primary_category = ?';
    params.push(category);
  }
  if (location) {
    sql += ' AND (LOWER(u.area) LIKE ? OR LOWER(u.city) LIKE ?)';
    params.push(`%${location.toLowerCase()}%`, `%${location.toLowerCase()}%`);
  }
  if (availability) {
    sql += ' AND wp.availability_status = ?';
    params.push(availability);
  }
  if (max_rate && /^\d+$/.test(max_rate)) {
    sql += ' AND wp.hourly_rate <= ?';
    params.push(Number(max_rate));
  }
  if (q) {
    sql += ' AND (LOWER(u.full_name) LIKE ? OR LOWER(wp.skills) LIKE ? OR LOWER(wp.primary_category) LIKE ? OR LOWER(wp.bio) LIKE ?)';
    const lq = `%${q.toLowerCase()}%`;
    params.push(lq, lq, lq, lq);
  }
  sql += " ORDER BY wp.verification_status = 'Verified' DESC, wp.avg_rating DESC";
  const workers = db.prepare(sql).all(...params);
  res.render('workers.html', { workers, categories: SERVICE_CATEGORIES, filters: { q, category, location, availability, max_rate } });
});

app.get('/worker/:id', (req, res) => {
  const db = getDb();
  const workerId = Number(req.params.id);
  const worker = db
    .prepare(
      `SELECT u.id, u.full_name, u.phone, u.city, u.area, u.avatar_url, u.created_at, wp.*
       FROM users u
       JOIN worker_profiles wp ON wp.user_id = u.id
       WHERE u.id = ? AND u.role = 'worker'`
    )
    .get(workerId);

  if (!worker) {
    res.status(404).render('workers.html', { workers: [], categories: SERVICE_CATEGORIES, filters: {} });
    return;
  }
  const services = db.prepare('SELECT * FROM services WHERE worker_id = ? AND is_active = 1').all(workerId);
  const reviews = db
    .prepare(
      `SELECT r.*, u.full_name AS reviewer_name, u.area AS reviewer_area, b.service_title
       FROM reviews r
       JOIN users u ON u.id = r.reviewer_id
       JOIN bookings b ON b.id = r.booking_id
       WHERE r.reviewee_id = ?
       ORDER BY r.id DESC`
    )
    .all(workerId);

  res.render('worker_profile.html', { worker, services, reviews });
});

app.get('/bookings', requireAuth, (req, res) => {
  const db = getDb();
  const uid = req.currentUser!.id;
  const role = req.currentUser!.role;

  let bookings: Array<Record<string, unknown>> = [];
  if (role === 'worker') {
    bookings = db
      .prepare(
        `SELECT b.*, u.full_name AS counterparty_name, u.phone AS counterparty_phone, u.area AS counterparty_area
         FROM bookings b JOIN users u ON u.id = b.customer_id WHERE b.worker_id = ? ORDER BY b.id DESC`
      )
      .all(uid) as Array<Record<string, unknown>>;
  } else if (role === 'admin') {
    bookings = db
      .prepare(
        `SELECT b.*, uc.full_name AS counterparty_name, uw.full_name AS worker_name
         FROM bookings b JOIN users uc ON uc.id = b.customer_id JOIN users uw ON uw.id = b.worker_id ORDER BY b.id DESC`
      )
      .all() as Array<Record<string, unknown>>;
  } else {
    bookings = db
      .prepare(
        `SELECT b.*, u.full_name AS counterparty_name, u.phone AS counterparty_phone, u.area AS counterparty_area
         FROM bookings b JOIN users u ON u.id = b.worker_id WHERE b.customer_id = ? ORDER BY b.id DESC`
      )
      .all(uid) as Array<Record<string, unknown>>;
  }

  const selectedId = Number(req.query.id || 0);
  let selected_booking: Record<string, unknown> | null = null;
  let quotations: unknown[] = [];
  if (bookings.length > 0) {
    selected_booking = bookings.find((b) => Number(b.id) === selectedId) || bookings[0];
    quotations = db
      .prepare(
        `SELECT q.*, u.full_name AS sender_name FROM quotations q JOIN users u ON u.id = q.sender_id WHERE q.booking_id = ? ORDER BY q.id ASC`
      )
      .all(selected_booking.id);
  }
  const wallet = db.prepare('SELECT * FROM wallet WHERE user_id = ?').get(uid);
  res.render('bookings.html', {
    bookings,
    selected_booking,
    quotations,
    wallet,
    razorpay_key_id: process.env.RAZORPAY_TEST_KEY_ID || 'rzp_test_sewamitra_demo',
  });
});

app.get('/wallet', requireAuth, (req, res) => {
  const db = getDb();
  const uid = req.currentUser!.id;
  const wallet = db.prepare('SELECT * FROM wallet WHERE user_id = ?').get(uid);
  const transactions = db.prepare('SELECT * FROM transactions WHERE user_id = ? ORDER BY id DESC').all(uid);
  res.render('wallet.html', {
    wallet,
    transactions,
    razorpay_key_id: process.env.RAZORPAY_TEST_KEY_ID || 'rzp_test_sewamitra_demo',
  });
});

app.get('/community', (req, res) => {
  const db = getDb();
  const jobs = db
    .prepare(
      `SELECT cj.*, cp.organization_name, cp.organization_type, cp.member_count
       FROM community_jobs cj
       JOIN community_profiles cp ON cp.user_id = cj.community_id
       ORDER BY cj.id DESC`
    )
    .all();

  const assignments_by_job: Record<number, unknown[]> = {};
  const rows = db
    .prepare(
      `SELECT cja.*, u.full_name AS worker_name, wp.primary_category, wp.verification_status
       FROM community_job_assignments cja
       JOIN users u ON u.id = cja.worker_id
       LEFT JOIN worker_profiles wp ON wp.user_id = u.id
       ORDER BY cja.id DESC`
    )
    .all() as Array<{ community_job_id: number }>;

  for (const r of rows) {
    if (!assignments_by_job[r.community_job_id]) assignments_by_job[r.community_job_id] = [];
    assignments_by_job[r.community_job_id].push(r);
  }

  let my_community_profile = null;
  if (req.currentUser && req.currentUser.role === 'community') {
    my_community_profile = db.prepare('SELECT * FROM community_profiles WHERE user_id = ?').get(req.currentUser.id);
  }
  res.render('community.html', { jobs, assignments_by_job, categories: SERVICE_CATEGORIES, my_community_profile });
});

app.get('/businesses', (req, res) => {
  const db = getDb();
  const q = String(req.query.q || '').trim();
  const category = String(req.query.category || '').trim();
  let sql = 'SELECT * FROM business_profiles WHERE 1=1';
  const params: string[] = [];
  if (category) {
    sql += ' AND category = ?';
    params.push(category);
  }
  if (q) {
    sql += ' AND (LOWER(business_name) LIKE ? OR LOWER(products_services) LIKE ? OR LOWER(address) LIKE ?)';
    const lq = `%${q.toLowerCase()}%`;
    params.push(lq, lq, lq);
  }
  sql += ' ORDER BY id ASC';
  const businesses = db.prepare(sql).all(...params);

  let my_business: { id: number } | undefined;
  let inquiries: unknown[] = [];
  if (req.currentUser && req.currentUser.role === 'business') {
    my_business = db.prepare('SELECT * FROM business_profiles WHERE user_id = ?').get(req.currentUser.id) as { id: number } | undefined;
    if (my_business) {
      inquiries = db.prepare('SELECT * FROM business_inquiries WHERE business_id = ? ORDER BY id DESC').all(my_business.id);
    }
  }
  res.render('businesses.html', { businesses, my_business, inquiries, filters: { q, category } });
});

app.get('/notifications', requireAuth, (req, res) => {
  const db = getDb();
  const notifications = db.prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC').all(req.currentUser!.id);
  res.render('notifications.html', { notifications });
});

app.get('/messages', requireAuth, (req, res) => {
  const db = getDb();
  const uid = req.currentUser!.id;
  const partnerId = Number(req.query.with || 0);

  let partners = db
    .prepare(
      `SELECT DISTINCT u.id, u.full_name, u.role, u.area, u.avatar_url
       FROM users u
       WHERE u.id != ? AND u.id IN (
           SELECT receiver_id FROM messages WHERE sender_id = ?
           UNION SELECT sender_id FROM messages WHERE receiver_id = ?
           UNION SELECT worker_id FROM bookings WHERE customer_id = ?
           UNION SELECT customer_id FROM bookings WHERE worker_id = ?
       )
       ORDER BY u.full_name ASC`
    )
    .all(uid, uid, uid, uid, uid) as Array<{ id: number; full_name: string }>;

  if (partners.length === 0) {
    partners = db
      .prepare("SELECT id, full_name, role, area, avatar_url FROM users WHERE id != ? AND role IN ('worker', 'customer') LIMIT 5")
      .all(uid) as Array<{ id: number; full_name: string }>;
  }

  let selected_partner: { id: number; full_name: string } | undefined;
  let thread: unknown[] = [];
  if (partners.length > 0 || partnerId) {
    selected_partner = partners.find((p) => p.id === partnerId);
    if (!selected_partner && partnerId) {
      selected_partner = db.prepare('SELECT id, full_name, role, area, avatar_url FROM users WHERE id = ?').get(partnerId) as { id: number; full_name: string } | undefined;
    }
    if (!selected_partner) selected_partner = partners[0];
    if (selected_partner) {
      thread = db
        .prepare(
          `SELECT m.*, u.full_name AS sender_name FROM messages m JOIN users u ON u.id = m.sender_id
           WHERE (m.sender_id = ? AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = ?)
           ORDER BY m.id ASC`
        )
        .all(uid, selected_partner.id, selected_partner.id, uid);
      db.prepare('UPDATE messages SET is_read = 1 WHERE sender_id = ? AND receiver_id = ?').run(selected_partner.id, uid);
    }
  }
  res.render('messages.html', { partners, selected_partner, thread });
});

app.get('/reviews', (req, res) => {
  const db = getDb();
  const reviews = db
    .prepare(
      `SELECT r.*, u1.full_name AS reviewer_name, u2.full_name AS reviewee_name,
              b.booking_code, b.service_title, b.category
       FROM reviews r
       JOIN users u1 ON u1.id = r.reviewer_id
       JOIN users u2 ON u2.id = r.reviewee_id
       JOIN bookings b ON b.id = r.booking_id
       ORDER BY r.id DESC`
    )
    .all();

  let eligible_bookings: unknown[] = [];
  if (req.currentUser) {
    const uid = req.currentUser.id;
    eligible_bookings = db
      .prepare(
        `SELECT b.*, uc.full_name AS customer_name, uw.full_name AS worker_name
         FROM bookings b
         JOIN users uc ON uc.id = b.customer_id
         JOIN users uw ON uw.id = b.worker_id
         WHERE b.status IN ('Completed', 'Paid')
           AND (b.customer_id = ? OR b.worker_id = ?)
           AND b.id NOT IN (SELECT booking_id FROM reviews WHERE reviewer_id = ?)`
      )
      .all(uid, uid, uid);
  }
  res.render('reviews.html', { reviews, eligible_bookings });
});

app.get('/safety', (req, res) => {
  const db = getDb();
  let complaints: unknown[] = [];
  let bookings: unknown[] = [];
  if (req.currentUser) {
    const uid = req.currentUser.id;
    complaints = db.prepare('SELECT * FROM complaints WHERE reporter_id = ? ORDER BY id DESC').all(uid);
    bookings = db
      .prepare('SELECT id, booking_code, service_title FROM bookings WHERE customer_id = ? OR worker_id = ? ORDER BY id DESC')
      .all(uid, uid);
  }
  res.render('safety.html', { complaints, bookings });
});

app.get('/admin', requireRole('admin'), (_req, res) => {
  const db = getDb();
  const stats = {
    users: (db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c,
    workers: (db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'worker'").get() as { c: number }).c,
    bookings: (db.prepare('SELECT COUNT(*) AS c FROM bookings').get() as { c: number }).c,
    open_complaints: (db.prepare("SELECT COUNT(*) AS c FROM complaints WHERE status IN ('Open', 'Under Review')").get() as { c: number }).c,
    pending_docs: (db.prepare("SELECT COUNT(*) AS c FROM verification_documents WHERE status = 'Pending'").get() as { c: number }).c,
    community_jobs: (db.prepare('SELECT COUNT(*) AS c FROM community_jobs').get() as { c: number }).c,
  };
  const verification_queue = db
    .prepare(
      `SELECT vd.*, u.full_name, u.email, u.city, u.area, wp.primary_category, wp.verification_status
       FROM verification_documents vd
       JOIN users u ON u.id = vd.worker_id
       LEFT JOIN worker_profiles wp ON wp.user_id = u.id
       ORDER BY vd.status = 'Pending' DESC, vd.id DESC`
    )
    .all();
  const complaints = db
    .prepare(
      `SELECT c.*, u.full_name AS reporter_name, u.role AS reporter_role
       FROM complaints c JOIN users u ON u.id = c.reporter_id
       ORDER BY c.severity = 'SOS' DESC, c.status = 'Open' DESC, c.id DESC`
    )
    .all();
  const users_list = db.prepare('SELECT id, full_name, email, role, city, area, is_active, created_at FROM users ORDER BY id DESC LIMIT 25').all();
  res.render('admin.html', { stats, verification_queue, complaints, users_list });
});

// ========================
// REST API ENDPOINTS
// ========================

app.get('/api/workers', (req, res) => {
  const db = getDb();
  const q = String(req.query.q || '').trim().toLowerCase();
  const category = String(req.query.category || '').trim();
  const location = String(req.query.location || '').trim().toLowerCase();
  let sql = `
    SELECT u.id, u.full_name, u.city, u.area, u.avatar_url,
           wp.primary_category, wp.skills, wp.experience_years, wp.hourly_rate,
           wp.availability_status, wp.verification_status, wp.avg_rating, wp.total_reviews, wp.completed_jobs
    FROM users u JOIN worker_profiles wp ON wp.user_id = u.id
    WHERE u.role = 'worker' AND u.is_active = 1
  `;
  const params: string[] = [];
  if (category) {
    sql += ' AND wp.primary_category = ?';
    params.push(category);
  }
  if (location) {
    sql += ' AND (LOWER(u.area) LIKE ? OR LOWER(u.city) LIKE ?)';
    params.push(`%${location}%`, `%${location}%`);
  }
  if (q) {
    sql += ' AND (LOWER(u.full_name) LIKE ? OR LOWER(wp.skills) LIKE ? OR LOWER(wp.primary_category) LIKE ?)';
    params.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  sql += " ORDER BY wp.verification_status = 'Verified' DESC, wp.avg_rating DESC";
  res.json({ workers: db.prepare(sql).all(...params) });
});

app.post('/api/worker/availability', requireRole('worker'), (req, res) => {
  if (!verifyCsrf(req)) {
    res.status(403).json({ error: 'Invalid CSRF token' });
    return;
  }
  const status = String(req.body.availability_status || '');
  if (!['Available', 'Busy', 'Offline'].includes(status)) {
    res.status(400).json({ error: 'Invalid availability status' });
    return;
  }
  getDb().prepare('UPDATE worker_profiles SET availability_status = ? WHERE user_id = ?').run(status, req.currentUser!.id);
  res.json({ ok: true, availability_status: status });
});

app.post('/api/worker/services', requireRole('worker'), (req, res) => {
  if (!verifyCsrf(req)) {
    res.status(403).json({ error: 'Invalid CSRF token' });
    return;
  }
  const title = String(req.body.title || '').trim();
  const category = String(req.body.category || 'Electrician').trim();
  const description = String(req.body.description || '').trim();
  const price_unit = String(req.body.price_unit || 'per visit').trim();
  const estimated_duration = String(req.body.estimated_duration || '1-2 hrs').trim();
  const base_price = Number(req.body.base_price || 0);
  if (title.length < 3 || base_price <= 0) {
    res.status(400).json({ error: 'Service title and positive price are required' });
    return;
  }
  const info = getDb()
    .prepare('INSERT INTO services (worker_id, category, title, description, base_price, price_unit, estimated_duration) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(req.currentUser!.id, category, title, description, base_price, price_unit, estimated_duration);
  res.json({ ok: true, service_id: info.lastInsertRowid });
});

app.post('/api/worker/services/:id/delete', requireRole('worker'), (req, res) => {
  if (!verifyCsrf(req)) {
    res.status(403).json({ error: 'Invalid CSRF token' });
    return;
  }
  getDb().prepare('DELETE FROM services WHERE id = ? AND worker_id = ?').run(Number(req.params.id), req.currentUser!.id);
  res.json({ ok: true });
});

app.post('/api/worker/verification', requireRole('worker'), upload.single('document'), (req, res) => {
  if (!verifyCsrf(req)) {
    res.status(403).json({ error: 'Invalid CSRF token' });
    return;
  }
  const doc_type = String(req.body.doc_type || 'Aadhaar Card').trim();
  const doc_number = String(req.body.doc_number || '').trim();
  const masked = doc_number.length >= 4 ? `XXXX-XXXX-${doc_number.slice(-4)}` : 'XXXX-XXXX-0000';
  let savedPath = '/src/assets/images/worker_electrician_1796478970423.jpg';
  if (req.file) {
    const resolved = path.resolve(req.file.path);
    if (resolved.startsWith(UPLOAD_DIR + path.sep)) {
      savedPath = `/static/uploads/${req.file.filename}`;
    }
  }
  const db = getDb();
  db.prepare("INSERT INTO verification_documents (worker_id, doc_type, doc_number_masked, file_path, status) VALUES (?, ?, ?, ?, 'Pending')").run(
    req.currentUser!.id,
    doc_type,
    masked,
    savedPath
  );
  db.prepare("UPDATE worker_profiles SET verification_status = 'Under Review' WHERE user_id = ?").run(req.currentUser!.id);
  res.json({ ok: true, status: 'Under Review' });
});

app.post('/api/bookings', requireAuth, (req, res) => {
  if (!verifyCsrf(req)) {
    res.status(403).json({ error: 'Invalid CSRF token' });
    return;
  }
  const worker_id = Number(req.body.worker_id || 0);
  const service_id = req.body.service_id ? Number(req.body.service_id) : null;
  const service_title = String(req.body.service_title || '').trim();
  const description = String(req.body.description || '').trim();
  const scheduled_date = String(req.body.scheduled_date || '').trim();
  const scheduled_time = String(req.body.scheduled_time || '10:00 AM').trim();
  const address = String(req.body.address || '').trim();
  const proposed_budget = Number(req.body.proposed_budget || 0);
  const negotiation_note = String(req.body.negotiation_note || '').trim();

  if (!worker_id || !service_title || !description || !scheduled_date || !address || proposed_budget <= 0) {
    res.status(400).json({ error: 'Please fill all booking details and proposed budget.' });
    return;
  }

  const db = getDb();
  const worker = db
    .prepare('SELECT u.id, wp.primary_category FROM users u JOIN worker_profiles wp ON wp.user_id = u.id WHERE u.id = ?')
    .get(worker_id) as { id: number; primary_category: string } | undefined;
  if (!worker) {
    res.status(404).json({ error: 'Worker not found.' });
    return;
  }

  const code = `SM-2026-${crypto.randomInt(100, 999)}`;
  const bid = Number(
    db
      .prepare(
        `INSERT INTO bookings (booking_code, customer_id, worker_id, service_id, category, service_title, description, scheduled_date, scheduled_time, address, proposed_budget, agreed_price, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Requested')`
      )
      .run(code, req.currentUser!.id, worker_id, service_id, worker.primary_category, service_title, description, scheduled_date, scheduled_time, address, proposed_budget, proposed_budget)
      .lastInsertRowid
  );
  const openingQuoteMsg = negotiation_note
    ? `Initial offer of ₹${Math.round(proposed_budget)} for ${service_title}: ${negotiation_note}`
    : `Initial booking request for ${service_title}.`;
  db.prepare("INSERT INTO quotations (booking_id, sender_id, sender_role, amount, message, status) VALUES (?, ?, ?, ?, ?, 'Pending')").run(
    bid,
    req.currentUser!.id,
    req.currentUser!.role,
    proposed_budget,
    openingQuoteMsg
  );
  notifyUser(worker_id, `New Job Request ${code}`, `${req.currentUser!.full_name} proposed ₹${Math.round(proposed_budget)} for '${service_title}'.`, 'Booking', `/bookings?id=${bid}`);
  res.json({ ok: true, booking_id: bid, booking_code: code });
});

app.post('/api/bookings/:id/quote', requireAuth, (req, res) => {
  if (!verifyCsrf(req)) {
    res.status(403).json({ error: 'Invalid CSRF token' });
    return;
  }
  const bookingId = Number(req.params.id);
  const amount = Number(req.body.amount || 0);
  const message = String(req.body.message || '').trim();
  if (amount <= 0 || !message) {
    res.status(400).json({ error: 'Enter a valid quotation amount and note.' });
    return;
  }
  const db = getDb();
  const booking = db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId) as { id: number; booking_code: string; customer_id: number; worker_id: number } | undefined;
  if (!booking || ![booking.customer_id, booking.worker_id].includes(req.currentUser!.id)) {
    res.status(403).json({ error: 'Booking access denied.' });
    return;
  }
  const newStatus = req.currentUser!.id === booking.worker_id ? 'Quoted' : 'Negotiating';
  db.prepare("UPDATE quotations SET status = 'Countered' WHERE booking_id = ? AND status = 'Pending'").run(bookingId);
  db.prepare("INSERT INTO quotations (booking_id, sender_id, sender_role, amount, message, status) VALUES (?, ?, ?, ?, ?, 'Pending')").run(
    bookingId,
    req.currentUser!.id,
    req.currentUser!.role,
    amount,
    message
  );
  db.prepare("UPDATE bookings SET agreed_price = ?, status = ?, updated_at = datetime('now') WHERE id = ?").run(amount, newStatus, bookingId);
  const targetUid = req.currentUser!.id === booking.worker_id ? booking.customer_id : booking.worker_id;
  notifyUser(targetUid, `Quotation on ${booking.booking_code}`, `${req.currentUser!.full_name} offered ₹${Math.round(amount)}: ${message.slice(0, 80)}`, 'Quotation', `/bookings?id=${bookingId}`);
  res.json({ ok: true, status: newStatus, agreed_price: amount });
});

app.post('/api/bookings/:id/status', requireAuth, (req, res) => {
  if (!verifyCsrf(req)) {
    res.status(403).json({ error: 'Invalid CSRF token' });
    return;
  }
  const bookingId = Number(req.params.id);
  const action = String(req.body.action || '').trim();
  const db = getDb();
  const booking = db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId) as
    | { id: number; booking_code: string; customer_id: number; worker_id: number; agreed_price: number; proposed_budget: number }
    | undefined;
  if (!booking || ![booking.customer_id, booking.worker_id].includes(req.currentUser!.id)) {
    res.status(403).json({ error: 'Booking access denied.' });
    return;
  }
  const uid = req.currentUser!.id;
  if (action === 'accept_quote') {
    const latest = db.prepare('SELECT amount FROM quotations WHERE booking_id = ? ORDER BY id DESC LIMIT 1').get(bookingId) as { amount: number } | undefined;
    const agreed = latest?.amount ?? booking.agreed_price ?? booking.proposed_budget;
    db.prepare("UPDATE quotations SET status = 'Accepted' WHERE booking_id = ? AND status = 'Pending'").run(bookingId);
    db.prepare("UPDATE bookings SET status = 'Accepted', agreed_price = ?, updated_at = datetime('now') WHERE id = ?").run(agreed, bookingId);
    const other = uid === booking.worker_id ? booking.customer_id : booking.worker_id;
    notifyUser(other, `Quote Accepted (${booking.booking_code})`, `Final agreed price: ₹${Math.round(agreed)}.`, 'Booking', `/bookings?id=${bookingId}`);
  } else if (action === 'start_job' && uid === booking.worker_id) {
    db.prepare("UPDATE bookings SET status = 'In Progress', updated_at = datetime('now') WHERE id = ?").run(bookingId);
    notifyUser(booking.customer_id, `Work Started (${booking.booking_code})`, 'Your worker has begun the job.', 'Booking', `/bookings?id=${bookingId}`);
  } else if (action === 'complete_job' && uid === booking.worker_id) {
    db.prepare("UPDATE bookings SET status = 'Completed', updated_at = datetime('now') WHERE id = ?").run(bookingId);
    db.prepare('UPDATE worker_profiles SET completed_jobs = completed_jobs + 1 WHERE user_id = ?').run(uid);
    notifyUser(booking.customer_id, `Job Completed (${booking.booking_code})`, 'Please inspect the work and settle payment.', 'Booking', `/bookings?id=${bookingId}`);
  } else if (action === 'cancel') {
    db.prepare("UPDATE bookings SET status = 'Cancelled', updated_at = datetime('now') WHERE id = ?").run(bookingId);
    const other = uid === booking.worker_id ? booking.customer_id : booking.worker_id;
    notifyUser(other, `Booking Cancelled (${booking.booking_code})`, `Cancelled by ${req.currentUser!.full_name}.`, 'Booking', `/bookings?id=${bookingId}`);
  } else {
    res.status(400).json({ error: 'Invalid action for your role.' });
    return;
  }
  res.json({ ok: true });
});

app.post('/api/bookings/:id/pay', requireAuth, (req, res) => {
  if (!verifyCsrf(req)) {
    res.status(403).json({ error: 'Invalid CSRF token' });
    return;
  }
  const bookingId = Number(req.params.id);
  const method = String(req.body.method || 'wallet').trim();
  const db = getDb();
  const booking = db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId) as
    | { id: number; booking_code: string; customer_id: number; worker_id: number; agreed_price: number; proposed_budget: number; payment_status: string }
    | undefined;
  if (!booking || booking.customer_id !== req.currentUser!.id) {
    res.status(403).json({ error: 'Only the booking customer can make payment.' });
    return;
  }
  if (['Paid', 'Razorpay Test Paid'].includes(booking.payment_status)) {
    res.status(400).json({ error: 'Booking is already paid.' });
    return;
  }

  const amount = Number(booking.agreed_price || booking.proposed_budget);
  const custW = db.prepare('SELECT * FROM wallet WHERE user_id = ?').get(booking.customer_id) as { id: number; balance: number };
  const workW = db.prepare('SELECT * FROM wallet WHERE user_id = ?').get(booking.worker_id) as { id: number; balance: number };

  let payStatus = 'Paid';
  let payMethod = 'Wallet';
  let rzpOrder = '';
  let ref = `WAL-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

  if (method === 'wallet') {
    if (custW.balance < amount) {
      res.status(400).json({ error: 'Insufficient wallet balance. Top up test funds in Digital Wallet or choose Razorpay Test Mode.' });
      return;
    }
    db.prepare("UPDATE wallet SET balance = balance - ?, updated_at = datetime('now') WHERE id = ?").run(amount, custW.id);
    db.prepare("INSERT INTO transactions (wallet_id, user_id, booking_id, tx_type, amount, description, reference_id) VALUES (?, ?, ?, 'Debit', ?, ?, ?)").run(
      custW.id,
      booking.customer_id,
      bookingId,
      amount,
      `Paid Booking ${booking.booking_code}`,
      ref
    );
  } else if (method === 'razorpay_test') {
    rzpOrder = `order_test_${crypto.randomBytes(5).toString('hex')}`;
    ref = `RZP-TEST-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    payStatus = 'Razorpay Test Paid';
    payMethod = 'Razorpay (Test Mode)';
    db.prepare(
      "INSERT INTO transactions (wallet_id, user_id, booking_id, tx_type, amount, description, reference_id, status) VALUES (?, ?, ?, 'Razorpay Test', ?, ?, ?, 'Test Mode')"
    ).run(custW.id, booking.customer_id, bookingId, amount, `Razorpay Test Mode checkout for ${booking.booking_code}`, ref);
  } else {
    res.status(400).json({ error: 'Unsupported payment method' });
    return;
  }

  db.prepare("UPDATE wallet SET balance = balance + ?, updated_at = datetime('now') WHERE id = ?").run(amount, workW.id);
  db.prepare("INSERT INTO transactions (wallet_id, user_id, booking_id, tx_type, amount, description, reference_id) VALUES (?, ?, ?, 'Credit', ?, ?, ?)").run(
    workW.id,
    booking.worker_id,
    bookingId,
    amount,
    `100% Direct Payout for ${booking.booking_code}`,
    `PAY-${crypto.randomBytes(4).toString('hex').toUpperCase()}`
  );
  db.prepare("UPDATE bookings SET status = 'Paid', payment_status = ?, payment_method = ?, razorpay_order_id = ?, updated_at = datetime('now') WHERE id = ?").run(
    payStatus,
    payMethod,
    rzpOrder,
    bookingId
  );
  notifyUser(booking.worker_id, `Payment Received (${booking.booking_code})`, `₹${Math.round(amount)} credited via ${payMethod}.`, 'Payment', '/wallet');
  res.json({ ok: true, payment_status: payStatus, reference: ref });
});

app.post('/api/wallet/add-test-funds', requireAuth, (req, res) => {
  if (!verifyCsrf(req)) {
    res.status(403).json({ error: 'Invalid CSRF token' });
    return;
  }
  const amount = Number(req.body.amount || 0);
  if (amount < 50 || amount > 25000) {
    res.status(400).json({ error: 'Enter an amount between ₹50 and ₹25,000' });
    return;
  }
  const db = getDb();
  const w = db.prepare('SELECT * FROM wallet WHERE user_id = ?').get(req.currentUser!.id) as { id: number; balance: number };
  const ref = `RZP-TOPUP-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  db.prepare("UPDATE wallet SET balance = balance + ?, updated_at = datetime('now') WHERE id = ?").run(amount, w.id);
  db.prepare("INSERT INTO transactions (wallet_id, user_id, tx_type, amount, description, reference_id, status) VALUES (?, ?, 'Razorpay Test', ?, ?, ?, 'Test Mode')").run(
    w.id,
    req.currentUser!.id,
    amount,
    'Wallet Top-up via Razorpay Test Mode',
    ref
  );
  res.json({ ok: true, new_balance: w.balance + amount, reference: ref });
});

app.post('/api/wallet/withdraw', requireAuth, (req, res) => {
  if (!verifyCsrf(req)) {
    res.status(403).json({ error: 'Invalid CSRF token' });
    return;
  }
  const amount = Number(req.body.amount || 0);
  const db = getDb();
  const w = db.prepare('SELECT * FROM wallet WHERE user_id = ?').get(req.currentUser!.id) as { id: number; balance: number };
  if (amount <= 0 || amount > w.balance) {
    res.status(400).json({ error: 'Insufficient wallet balance for payout.' });
    return;
  }
  const ref = `PAYOUT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  db.prepare("UPDATE wallet SET balance = balance - ?, updated_at = datetime('now') WHERE id = ?").run(amount, w.id);
  db.prepare("INSERT INTO transactions (wallet_id, user_id, tx_type, amount, description, reference_id) VALUES (?, ?, 'Payout', ?, ?, ?)").run(
    w.id,
    req.currentUser!.id,
    amount,
    'Bank / UPI Payout Request (Demo)',
    ref
  );
  res.json({ ok: true, new_balance: w.balance - amount });
});

app.post('/api/messages', requireAuth, (req, res) => {
  if (!verifyCsrf(req)) {
    res.status(403).json({ error: 'Invalid CSRF token' });
    return;
  }
  const receiver_id = Number(req.body.receiver_id || 0);
  const content = String(req.body.content || '').trim();
  if (!receiver_id || !content) {
    res.status(400).json({ error: 'Message cannot be empty.' });
    return;
  }
  getDb().prepare('INSERT INTO messages (sender_id, receiver_id, content) VALUES (?, ?, ?)').run(req.currentUser!.id, receiver_id, content);
  notifyUser(receiver_id, `New Message from ${req.currentUser!.full_name}`, content.slice(0, 80), 'Message', `/messages?with=${req.currentUser!.id}`);
  res.json({ ok: true });
});

app.post('/api/reviews', requireAuth, (req, res) => {
  if (!verifyCsrf(req)) {
    res.status(403).json({ error: 'Invalid CSRF token' });
    return;
  }
  const booking_id = Number(req.body.booking_id || 0);
  const rating = Number(req.body.rating || 5);
  const comment = String(req.body.comment || '').trim();
  if (rating < 1 || rating > 5 || comment.length < 5) {
    res.status(400).json({ error: 'Provide a 1-5 rating and a brief review comment.' });
    return;
  }
  const db = getDb();
  const booking = db.prepare('SELECT * FROM bookings WHERE id = ?').get(booking_id) as { id: number; customer_id: number; worker_id: number } | undefined;
  const uid = req.currentUser!.id;
  if (!booking || ![booking.customer_id, booking.worker_id].includes(uid)) {
    res.status(403).json({ error: 'Booking access denied.' });
    return;
  }
  const reviewee_id = uid === booking.customer_id ? booking.worker_id : booking.customer_id;
  db.prepare('INSERT INTO reviews (booking_id, reviewer_id, reviewee_id, reviewer_role, rating, comment) VALUES (?, ?, ?, ?, ?, ?)').run(
    booking_id,
    uid,
    reviewee_id,
    req.currentUser!.role,
    rating,
    comment
  );
  if (reviewee_id === booking.worker_id) {
    const agg = db.prepare('SELECT AVG(rating) AS avg_r, COUNT(*) AS cnt FROM reviews WHERE reviewee_id = ?').get(reviewee_id) as { avg_r: number; cnt: number };
    db.prepare('UPDATE worker_profiles SET avg_rating = ?, total_reviews = ? WHERE user_id = ?').run(Math.round((agg.avg_r || 5) * 10) / 10, agg.cnt, reviewee_id);
  }
  res.json({ ok: true });
});

app.post('/api/community/jobs', requireRole('community', 'admin'), (req, res) => {
  if (!verifyCsrf(req)) {
    res.status(403).json({ error: 'Invalid CSRF token' });
    return;
  }
  const title = String(req.body.title || '').trim();
  const category = String(req.body.category || 'Electrician').trim();
  const description = String(req.body.description || '').trim();
  const location = String(req.body.location || '').trim();
  const deadline_date = String(req.body.deadline_date || '2026-12-30').trim();
  const workers_needed = Math.max(1, Number(req.body.workers_needed) || 2);
  const budget_total = Math.max(500, Number(req.body.budget_total) || 5000);
  if (title.length < 4 || !description || !location) {
    res.status(400).json({ error: 'Provide project title, description, and location.' });
    return;
  }
  const info = getDb()
    .prepare(
      "INSERT INTO community_jobs (community_id, title, category, description, location, workers_needed, budget_total, deadline_date, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Recruiting')"
    )
    .run(req.currentUser!.id, title, category, description, location, workers_needed, budget_total, deadline_date);
  res.json({ ok: true, job_id: info.lastInsertRowid });
});

app.post('/api/community/jobs/:id/apply', requireRole('worker'), (req, res) => {
  if (!verifyCsrf(req)) {
    res.status(403).json({ error: 'Invalid CSRF token' });
    return;
  }
  const jobId = Number(req.params.id);
  const proposed_rate = Number(req.body.proposed_rate) || 1500;
  const note = String(req.body.note || 'Interested in joining this community project.').trim();
  const db = getDb();
  const job = db.prepare('SELECT * FROM community_jobs WHERE id = ?').get(jobId) as { id: number; title: string; community_id: number } | undefined;
  if (!job) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  db.prepare(
    "INSERT OR REPLACE INTO community_job_assignments (community_job_id, worker_id, proposed_rate, note, status) VALUES (?, ?, ?, ?, 'Applied')"
  ).run(jobId, req.currentUser!.id, proposed_rate, note);
  notifyUser(job.community_id, 'New Worker Application', `${req.currentUser!.full_name} applied for '${job.title}'.`, 'Community', '/community');
  res.json({ ok: true });
});

app.post('/api/community/assignments/:id/assign', requireRole('community', 'admin'), (req, res) => {
  if (!verifyCsrf(req)) {
    res.status(403).json({ error: 'Invalid CSRF token' });
    return;
  }
  const assignId = Number(req.params.id);
  const db = getDb();
  const assign = db.prepare('SELECT * FROM community_job_assignments WHERE id = ?').get(assignId) as { id: number; community_job_id: number; worker_id: number } | undefined;
  if (!assign) {
    res.status(404).json({ error: 'Assignment not found' });
    return;
  }
  db.prepare("UPDATE community_job_assignments SET status = 'Assigned' WHERE id = ?").run(assignId);
  const cnt = (
    db
      .prepare("SELECT COUNT(*) AS cnt FROM community_job_assignments WHERE community_job_id = ? AND status IN ('Assigned', 'Completed')")
      .get(assign.community_job_id) as { cnt: number }
  ).cnt;
  db.prepare("UPDATE community_jobs SET workers_assigned = ?, status = 'In Progress' WHERE id = ?").run(cnt, assign.community_job_id);
  notifyUser(assign.worker_id, 'Assigned to Community Project', 'Your application for the community group project was accepted.', 'Community', '/community');
  res.json({ ok: true });
});

app.post('/api/community/jobs/:id/progress', requireRole('community', 'admin'), (req, res) => {
  if (!verifyCsrf(req)) {
    res.status(403).json({ error: 'Invalid CSRF token' });
    return;
  }
  const jobId = Number(req.params.id);
  const progress = Math.max(0, Math.min(100, Number(req.body.progress_percent) || 0));
  const status = progress === 100 ? 'Completed' : 'In Progress';
  getDb().prepare('UPDATE community_jobs SET progress_percent = ?, status = ? WHERE id = ?').run(progress, status, jobId);
  res.json({ ok: true, progress_percent: progress, status });
});

app.post('/api/businesses/inquire', (req, res) => {
  if (!verifyCsrf(req)) {
    res.status(403).json({ error: 'Invalid CSRF token' });
    return;
  }
  const business_id = Number(req.body.business_id || 0);
  const sender_name = String(req.body.sender_name || req.currentUser?.full_name || '').trim();
  const sender_contact = String(req.body.sender_contact || req.currentUser?.phone || '').trim();
  const message = String(req.body.message || '').trim();
  if (!business_id || !sender_name || !sender_contact || !message) {
    res.status(400).json({ error: 'Complete all inquiry fields.' });
    return;
  }
  const db = getDb();
  const biz = db.prepare('SELECT * FROM business_profiles WHERE id = ?').get(business_id) as { id: number; user_id: number } | undefined;
  if (!biz) {
    res.status(404).json({ error: 'Business not found' });
    return;
  }
  db.prepare('INSERT INTO business_inquiries (business_id, sender_id, sender_name, sender_contact, message) VALUES (?, ?, ?, ?, ?)').run(
    business_id,
    req.currentUser?.id || null,
    sender_name,
    sender_contact,
    message
  );
  notifyUser(biz.user_id, `New Shop Inquiry from ${sender_name}`, message.slice(0, 80), 'Business', '/businesses');
  res.json({ ok: true });
});

app.post('/api/businesses/profile', requireRole('business'), (req, res) => {
  if (!verifyCsrf(req)) {
    res.status(403).json({ error: 'Invalid CSRF token' });
    return;
  }
  const products = String(req.body.products_services || '').trim();
  const opening_hours = String(req.body.opening_hours || '9:00 AM - 8:30 PM').trim();
  const phone = String(req.body.phone || '').trim();
  getDb()
    .prepare('UPDATE business_profiles SET products_services = ?, opening_hours = ?, phone = ? WHERE user_id = ?')
    .run(products, opening_hours, phone, req.currentUser!.id);
  res.json({ ok: true });
});

app.post('/api/notifications/read-all', requireAuth, (req, res) => {
  if (!verifyCsrf(req)) {
    res.status(403).json({ error: 'Invalid CSRF token' });
    return;
  }
  getDb().prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(req.currentUser!.id);
  res.json({ ok: true });
});

app.post('/api/complaints', requireAuth, (req, res) => {
  if (!verifyCsrf(req)) {
    res.status(403).json({ error: 'Invalid CSRF token' });
    return;
  }
  const subject = String(req.body.subject || '').trim();
  let category = String(req.body.category || 'Other').trim();
  let severity = String(req.body.severity || 'Normal').trim();
  const description = String(req.body.description || '').trim();
  const booking_id = req.body.booking_id ? Number(req.body.booking_id) : null;

  if (subject.length < 4 || description.length < 8) {
    res.status(400).json({ error: 'Provide a clear subject and description.' });
    return;
  }
  if (!['Pricing Dispute', 'Service Quality', 'Safety SOS', 'Account/Verification', 'Other'].includes(category)) category = 'Other';
  if (!['Normal', 'Urgent', 'SOS'].includes(severity)) severity = 'Normal';

  const code = `${severity === 'SOS' ? 'SOS' : 'CMP'}-2026-${crypto.randomInt(100, 999)}`;
  getDb()
    .prepare('INSERT INTO complaints (ticket_code, reporter_id, booking_id, subject, category, description, severity) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(code, req.currentUser!.id, booking_id, subject, category, description, severity);
  res.json({ ok: true, ticket_code: code });
});

app.post('/api/admin/verify-worker', requireRole('admin'), (req, res) => {
  if (!verifyCsrf(req)) {
    res.status(403).json({ error: 'Invalid CSRF token' });
    return;
  }
  const doc_id = Number(req.body.doc_id || 0);
  const decision = String(req.body.decision || '');
  const note = String(req.body.note || '').trim();
  if (!['Verified', 'Rejected'].includes(decision)) {
    res.status(400).json({ error: 'Invalid decision' });
    return;
  }
  const db = getDb();
  const doc = db.prepare('SELECT * FROM verification_documents WHERE id = ?').get(doc_id) as { id: number; worker_id: number } | undefined;
  if (!doc) {
    res.status(404).json({ error: 'Document not found' });
    return;
  }
  db.prepare('UPDATE verification_documents SET status = ?, reviewer_note = ? WHERE id = ?').run(decision, note, doc_id);
  db.prepare('UPDATE worker_profiles SET verification_status = ? WHERE user_id = ?').run(decision, doc.worker_id);
  notifyUser(doc.worker_id, `Verification ${decision}`, note || `Your ID status is now ${decision}.`, 'Verification', '/dashboard/worker');
  res.json({ ok: true });
});

app.post('/api/admin/resolve-complaint', requireRole('admin'), (req, res) => {
  if (!verifyCsrf(req)) {
    res.status(403).json({ error: 'Invalid CSRF token' });
    return;
  }
  const complaint_id = Number(req.body.complaint_id || 0);
  const status = String(req.body.status || '');
  const note = String(req.body.resolution_note || '').trim();
  if (!['Under Review', 'Resolved', 'Closed'].includes(status)) {
    res.status(400).json({ error: 'Invalid status' });
    return;
  }
  const db = getDb();
  const comp = db.prepare('SELECT * FROM complaints WHERE id = ?').get(complaint_id) as { id: number; ticket_code: string; reporter_id: number } | undefined;
  if (!comp) {
    res.status(404).json({ error: 'Complaint not found' });
    return;
  }
  db.prepare('UPDATE complaints SET status = ?, resolution_note = ? WHERE id = ?').run(status, note, complaint_id);
  notifyUser(comp.reporter_id, `Ticket ${comp.ticket_code} Updated`, `Status: ${status}. ${note}`, 'Safety', '/safety');
  res.json({ ok: true });
});

app.post('/api/ai-assistant', async (req, res) => {
  if (!verifyCsrf(req)) {
    res.status(403).json({ error: 'Invalid CSRF token' });
    return;
  }

  const rawMessage = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  if (!rawMessage) {
    res.status(400).json({ error: 'Please enter a question or message for the assistant.' });
    return;
  }
  if (rawMessage.length > 1200) {
    res.status(400).json({ error: 'Message is too long (maximum 1,200 characters).' });
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    res.status(503).json({
      error: 'AI Assistant is not configured yet. Please set GEMINI_API_KEY in Settings > Secrets.',
    });
    return;
  }

  const rawHistory = Array.isArray(req.body?.history) ? req.body.history.slice(-8) : [];
  const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];
  for (const item of rawHistory) {
    if (!item || typeof item.text !== 'string') continue;
    const role = item.role === 'model' ? 'model' : 'user';
    const text = item.text.trim().slice(0, 1200);
    if (!text) continue;
    contents.push({ role, parts: [{ text }] });
  }
  contents.push({ role: 'user', parts: [{ text: rawMessage }] });

  const db = getDb();
  const workers = db
    .prepare(
      `SELECT u.id, u.full_name, u.area, u.city, wp.primary_category, wp.hourly_rate, wp.avg_rating, wp.availability_status, wp.verification_status
       FROM users u
       JOIN worker_profiles wp ON wp.user_id = u.id
       WHERE u.role = 'worker' AND u.is_active = 1
       ORDER BY wp.verification_status = 'Verified' DESC, wp.avg_rating DESC
       LIMIT 12`
    )
    .all() as Array<{
    id: number;
    full_name: string;
    area: string;
    city: string;
    primary_category: string;
    hourly_rate: number;
    avg_rating: number;
    availability_status: string;
    verification_status: string;
  }>;

  const services = db
    .prepare(
      `SELECT s.title, s.category, s.base_price, s.price_unit, s.estimated_duration, u.full_name AS worker_name, u.area
       FROM services s
       JOIN users u ON u.id = s.worker_id
       WHERE s.is_active = 1
       ORDER BY s.id ASC
       LIMIT 16`
    )
    .all() as Array<{
    title: string;
    category: string;
    base_price: number;
    price_unit: string;
    estimated_duration: string;
    worker_name: string;
    area: string;
  }>;

  const communityJobs = db
    .prepare(
      `SELECT cj.title, cj.category, cj.location, cj.workers_needed, cj.workers_assigned, cj.budget_total, cj.status
       FROM community_jobs cj
       ORDER BY cj.id DESC
       LIMIT 4`
    )
    .all() as Array<{
    title: string;
    category: string;
    location: string;
    workers_needed: number;
    workers_assigned: number;
    budget_total: number;
    status: string;
  }>;

  const businesses = db
    .prepare('SELECT business_name, category, address, opening_hours FROM business_profiles WHERE verified = 1 LIMIT 6')
    .all() as Array<{ business_name: string; category: string; address: string; opening_hours: string }>;

  const workerLines = workers
    .map(
      (w) =>
        `- ${w.full_name} (/worker/${w.id}): ${w.primary_category} in ${w.area}, ${w.city} | ₹${Math.round(w.hourly_rate)}/hr | ${w.avg_rating}★ | ${w.verification_status} | ${w.availability_status}`
    )
    .join('\n');

  const serviceLines = services
    .map(
      (s) =>
        `- ${s.title} (${s.category}): ₹${Math.round(s.base_price)} ${s.price_unit} (${s.estimated_duration}) by ${s.worker_name} in ${s.area}`
    )
    .join('\n');

  const communityLines = communityJobs
    .map(
      (cj) =>
        `- ${cj.title} (${cj.category}, ${cj.location}): ${cj.workers_assigned}/${cj.workers_needed} workers, Budget ₹${Math.round(cj.budget_total)}, Status: ${cj.status}`
    )
    .join('\n');

  const businessLines = businesses
    .map((b) => `- ${b.business_name} (${b.category}): ${b.address}, Hours: ${b.opening_hours}`)
    .join('\n');

  const userContext = req.currentUser
    ? `Signed-in user: ${req.currentUser.full_name} (role: ${req.currentUser.role}, location: ${req.currentUser.area}, ${req.currentUser.city}).`
    : 'User is currently browsing as a guest (not signed in).';

  const currentPage = typeof req.body?.page === 'string' ? req.body.page.slice(0, 100) : '/';

  const systemInstruction = `You are SEWAMITRA Sahayak, the helpful AI assistant for SEWAMITRA — a cooperative gig services platform in India connecting households, housing societies, local supply shops, and independent verified workers with 0% hidden platform commission and direct price negotiation.

${userContext}
Current page path: ${currentPage}

Platform catalog currently in SQLite:
Verified & Active Workers:
${workerLines || 'None listed'}

Published Service Packages:
${serviceLines || 'None listed'}

Community Projects:
${communityLines || 'None listed'}

Local Business Partners:
${businessLines || 'None listed'}

Key platform routes you can mention when helpful:
- Browse workers: /workers
- Service catalog: /services
- Community projects: /community
- Local business directory: /businesses
- Bookings & price negotiation: /bookings
- Digital wallet & Razorpay Test Mode: /wallet
- Safety, verification & SOS help: /safety

Guidelines:
- Keep answers concise (under 140 words unless drafting a quotation/message), clear, and practical.
- Use INR (₹) for pricing estimates. Only recommend worker names, services, or shops that actually appear in the catalog above—never invent fake people or phone numbers.
- If a user asks about safety emergencies (electrical sparks, gas leaks, structural hazards), advise immediate precaution first (turn off main MCB/valve) and point to /safety SOS support.
- Write clean plain text with short bullet lines ("- ") when listing options; do not wrap replies in heavy markdown tables.`;

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents,
        config: {
          systemInstruction,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      });
      const reply = (response.text || '').trim();
      if (!reply) {
        res.status(502).json({ error: 'Assistant returned an empty response. Please try again.' });
        return;
      }
      res.json({ ok: true, reply });
      return;
    } catch (err: unknown) {
      lastErr = err;
      const errObj = err as { status?: number; message?: string };
      const status = Number(errObj?.status || 0);
      if (status >= 500 || status === 429) {
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 450));
          continue;
        }
      }
      break;
    }
  }

  const errObj = lastErr as { status?: number; message?: string };
  const msg = String(errObj?.message || 'Unable to reach AI assistant.');
  const status = Number(errObj?.status || 500);
  if (status === 403 || msg.includes('PERMISSION_DENIED') || msg.includes('API_KEY_INVALID')) {
    res.status(403).json({ error: 'Gemini API key was rejected. Please verify GEMINI_API_KEY in Settings > Secrets.' });
    return;
  }
  if (status === 429 || msg.includes('RESOURCE_EXHAUSTED')) {
    res.status(429).json({ error: 'AI assistant quota reached temporarily. Please try again shortly.' });
    return;
  }
  res.status(500).json({ error: 'AI assistant request failed. Please try again.' });
});

// Initialize DB at startup
getDb();

app.listen(PORT, '0.0.0.0', () => {
  console.log(`SEWAMITRA server listening on http://0.0.0.0:${PORT}`);
});
