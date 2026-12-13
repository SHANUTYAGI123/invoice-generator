const crypto = require('crypto');
const { ObjectId } = require('mongodb');
const { col, safeId } = require('./db');

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (typeof password !== 'string' || !password) return false;
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const test = crypto.scryptSync(password, salt, 64);
  const real = Buffer.from(hash, 'hex');
  return test.length === real.length && crypto.timingSafeEqual(test, real);
}

const publicUser = (u) => u && { id: String(u._id), email: u.email, name: u.name };

async function createSession(userId, res) {
  const token = crypto.randomBytes(32).toString('hex');
  await col('sessions').insertOne({
    token, user_id: safeId(userId),
    expires_at: new Date(Date.now() + 7 * 864e5),
  });
  res.cookie('sid', token, { httpOnly: true, sameSite: 'lax', maxAge: 7 * 864e5, path: '/' });
  return token;
}

async function destroySession(req, res) {
  if (req.cookies?.sid) await col('sessions').deleteOne({ token: req.cookies.sid });
  res.clearCookie('sid', { path: '/' });
}

async function currentUser(req) {
  const token = req.cookies?.sid;
  if (!token) return null;
  const s = await col('sessions').findOne({ token });
  if (!s || s.expires_at < new Date()) return null;
  const u = await col('users').findOne({ _id: s.user_id });
  return publicUser(u);
}

async function requireAuth(req, res, next) {
  try {
    const user = await currentUser(req);
    if (!user) return res.status(401).json({ error: 'Not authenticated' });
    req.user = user;
    next();
  } catch (e) { next(e); }
}

async function requirePage(req, res, next) {
  try {
    const user = await currentUser(req);
    if (!user) return res.redirect('/login');
    req.user = user;
    next();
  } catch (e) { next(e); }
}

module.exports = { hashPassword, verifyPassword, createSession, destroySession, currentUser, requireAuth, requirePage, publicUser };
