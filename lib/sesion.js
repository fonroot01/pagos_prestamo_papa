import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const SESSION_SECRET = process.env.SESSION_SECRET;
const SESSION_COOKIE = 'prestamo_session';

function secureEquals(left, right) {
  const a = createHash('sha256').update(left).digest();
  const b = createHash('sha256').update(right).digest();
  return timingSafeEqual(a, b);
}

function cookieValue(req) {
  const cookies = (req.headers.cookie || '').split(';');
  const entry = cookies.map(value => value.trim()).find(value => value.startsWith(`${SESSION_COOKIE}=`));
  return entry ? entry.slice(SESSION_COOKIE.length + 1) : '';
}

function firmar(valor) {
  return createHmac('sha256', SESSION_SECRET).update(valor).digest('base64url');
}

export function leerSesion(req) {
  if (!SESSION_SECRET) return null;
  const [payload, signature, extra] = cookieValue(req).split('.');
  if (!payload || !signature || extra) return null;
  const expected = firmar(payload);
  if (!secureEquals(signature, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (!data.username || !['admin', 'supervisor'].includes(data.role) || data.exp <= Date.now()) return null;
    return { username: data.username, role: data.role };
  } catch {
    return null;
  }
}
