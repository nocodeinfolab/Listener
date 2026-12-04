import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { pool, query } from './db.js';
import { registerConversationRoutes } from './routes/conversations.js';
import { registerMonitorRoutes } from './routes/monitors.js';
import { registerOpportunityRoutes } from './routes/opportunities.js';

const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '127.0.0.1';
const IS_PROD = process.env.NODE_ENV === 'production';
const SESSION_SECRET = process.env.SESSION_SECRET;

if (!SESSION_SECRET || SESSION_SECRET.length < 32) {
  console.error('SESSION_SECRET is missing or too short (need 32+ characters) in .env');
  process.exit(1);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const app = express();
app.disable('x-powered-by');
if (IS_PROD) app.set('trust proxy', 1);
app.use(express.json({ limit: '100kb' }));

const PgStore = connectPgSimple(session);
app.use(
  session({
    store: new PgStore({ pool, createTableIfMissing: true }),
    name: 'sid',
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: IS_PROD,
      maxAge: 7 * 24 * 60 * 60 * 1000,
    },
  })
);

async function requireAuth(req, res, next) {
  const id = req.session?.userId;
  if (!id) return res.status(401).json({ error: 'Not signed in' });
  const { rows } = await query(
    `SELECT id, account_id, email, name, role FROM users WHERE id = $1 AND active`,
    [id]
  );
  if (!rows[0]) {
    return req.session.destroy(() => res.status(401).json({ error: 'Not signed in' }));
  }
  req.user = {
    id: rows[0].id,
    accountId: rows[0].account_id,
    email: rows[0].email,
    name: rows[0].name,
    role: rows[0].role,
  };
  next();
}

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts. Try again in 15 minutes.' },
});

const signupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many signups from this address. Try again later.' },
});

app.get('/api/health', (req, res) => res.json({ ok: true }));

app.post('/api/login', loginLimiter, async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!email || !password || password.length > 200) {
    return res.status(400).json({ error: 'Email and password are required' });
  }
  const { rows } = await query(
    `SELECT id, account_id, role, password_hash
     FROM users WHERE lower(email) = $1 AND active`,
    [email]
  );
  const user = rows[0];
  const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !ok) return res.status(401).json({ error: 'Wrong email or password' });

  req.session.regenerate((err) => {
    if (err) return res.status(500).json({ error: 'Could not start session' });
    req.session.userId = user.id;
    res.json({ ok: true });
  });
});

app.post('/api/signup', signupLimiter, async (req, res) => {
  const business = String(req.body?.business || '').trim();
  const name = String(req.body?.name || '').trim();
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const password2 = String(req.body?.password2 || '');

  if (business.length < 1 || business.length > 80) {
    return res.status(400).json({ error: 'Business name must be 1–80 characters' });
  }
  if (name.length < 1 || name.length > 100) {
    return res.status(400).json({ error: 'Your name must be 1–100 characters' });
  }
  if (!EMAIL_RE.test(email) || email.length > 200) {
    return res.status(400).json({ error: 'That does not look like an email' });
  }
  if (password.length < 10 || password.length > 200) {
    return res.status(400).json({ error: 'Password must be 10–200 characters' });
  }
  if (password !== password2) {
    return res.status(400).json({ error: 'Passwords do not match' });
  }

  const hash = await bcrypt.hash(password, 12);

  const client = await pool.connect();
  let userId;
  try {
    await client.query('BEGIN');

    const { rows: existing } = await client.query(
      `SELECT 1 FROM users WHERE lower(email) = $1`,
      [email]
    );
    if (existing[0]) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'That email already has an account' });
    }

    const { rows: accRows } = await client.query(
      `INSERT INTO accounts (name) VALUES ($1) RETURNING id`,
      [business]
    );
    const accountId = accRows[0].id;

    const { rows: userRows } = await client.query(
      `INSERT INTO users (account_id, email, name, password_hash, role)
       VALUES ($1, $2, $3, $4, 'admin')
       RETURNING id`,
      [accountId, email, name, hash]
    );
    userId = userRows[0].id;

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') {
      return res.status(409).json({ error: 'That email already has an account' });
    }
    throw err;
  } finally {
    client.release();
  }

  req.session.regenerate((err) => {
    if (err) return res.status(500).json({ error: 'Could not start session' });
    req.session.userId = userId;
    res.status(201).json({ ok: true });
  });
});

app.post('/api/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('sid');
    res.json({ ok: true });
  });
});

app.get('/api/me', requireAuth, async (req, res) => {
  const { rows } = await query(`SELECT id, name, plan FROM accounts WHERE id = $1`, [
    req.user.accountId,
  ]);
  res.json({ user: req.user, account: rows[0] });
});

app.get('/js/validation/terms.js', (req, res) => {
  res.type('application/javascript');
  res.sendFile(path.join(__dirname, 'validation', 'terms.js'));
});

app.get('/js/pipeline/modes.js', (req, res) => {
  res.type('application/javascript');
  res.sendFile(path.join(__dirname, 'pipeline', 'modes.js'));
});

registerConversationRoutes(app, requireAuth);
registerMonitorRoutes(app, requireAuth);
registerOpportunityRoutes(app, requireAuth);

app.use(express.static(path.join(__dirname, '..', 'public')));

app.use((err, req, res, next) => {
  console.error(new Date().toISOString(), 'server error:', err);
  res.status(500).json({ error: 'Something went wrong' });
});

app.listen(PORT, HOST, () => {
  console.log(`API and dashboard on http://${HOST}:${PORT}`);
});
