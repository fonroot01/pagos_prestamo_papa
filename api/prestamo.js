import { createHash, createHmac, scryptSync, timingSafeEqual } from 'node:crypto';
import {
  comprobantesValidos,
  fechaOk,
  guardarPrestamo,
  obtenerPrestamo,
  pagosValidos
} from '../lib/prestamo.js';
import { leerSesion } from '../lib/sesion.js';

const SESSION_SECRET = process.env.SESSION_SECRET;
const SESSION_COOKIE = 'prestamo_session';
const SESSION_SECONDS = 60 * 60 * 8;

function secureEquals(left, right) {
  const a = createHash('sha256').update(left).digest();
  const b = createHash('sha256').update(right).digest();
  return timingSafeEqual(a, b);
}

function parsePasswordHash(encodedHash) {
  if (typeof encodedHash !== 'string') return null;
  const [algorithm, saltValue, hashValue, extra] = encodedHash.split('$');
  if (algorithm !== 'scrypt' || !saltValue || !hashValue || extra !== undefined) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(saltValue) || !/^[A-Za-z0-9_-]+$/.test(hashValue)) return null;
  const salt = Buffer.from(saltValue, 'base64url');
  const hash = Buffer.from(hashValue, 'base64url');
  if (salt.length !== 16 || hash.length !== 64 ||
      salt.toString('base64url') !== saltValue || hash.toString('base64url') !== hashValue) return null;
  return { salt, hash };
}

function verifyPassword(password, encodedHash) {
  if (typeof password !== 'string' || password.length > 1024) return false;
  const parsed = parsePasswordHash(encodedHash);
  if (!parsed) return false;
  const candidate = scryptSync(password, parsed.salt, parsed.hash.length, { N: 16384, r: 8, p: 1 });
  return timingSafeEqual(candidate, parsed.hash);
}

function credentials() {
  const configured = [
    process.env.ADMIN_USER,
    process.env.ADMIN_PASSWORD_HASH,
    process.env.SUPERVISOR_USER,
    process.env.SUPERVISOR_PASSWORD_HASH,
    SESSION_SECRET
  ];
  if (configured.some(value => !value)) {
    throw new Error('Configura ADMIN_USER, ADMIN_PASSWORD_HASH, SUPERVISOR_USER, SUPERVISOR_PASSWORD_HASH y SESSION_SECRET en Vercel');
  }
  if (!parsePasswordHash(process.env.ADMIN_PASSWORD_HASH) ||
      !parsePasswordHash(process.env.SUPERVISOR_PASSWORD_HASH)) {
    throw new Error('Las contraseñas deben configurarse como hashes scrypt válidos en Vercel');
  }
  if (process.env.ADMIN_USER === process.env.SUPERVISOR_USER) {
    throw new Error('Los nombres de usuario del administrador y del supervisor deben ser distintos');
  }
}

function firmar(valor) {
  return createHmac('sha256', SESSION_SECRET).update(valor).digest('base64url');
}

function crearSesion(username, role) {
  const payload = Buffer.from(JSON.stringify({
    username,
    role,
    exp: Date.now() + SESSION_SECONDS * 1000
  })).toString('base64url');
  return `${payload}.${firmar(payload)}`;
}

function setSessionCookie(req, res, value, maxAge) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${value}; HttpOnly${secure}; SameSite=Strict; Path=/; Max-Age=${maxAge}`);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Vary', 'Cookie');
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    if (req.method === 'POST' && body.accion === 'logout') {
      setSessionCookie(req, res, '', 0);
      return res.status(200).json({ ok: true });
    }

    if (req.method === 'POST' && body.accion === 'login') {
      credentials();
      const username = String(body.usuario || '').trim();
      const password = String(body.clave || '');
      const isAdmin = secureEquals(username, process.env.ADMIN_USER) && verifyPassword(password, process.env.ADMIN_PASSWORD_HASH);
      const isSupervisor = secureEquals(username, process.env.SUPERVISOR_USER) && verifyPassword(password, process.env.SUPERVISOR_PASSWORD_HASH);
      if (!isAdmin && !isSupervisor) return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });
      const user = { username, role: isAdmin ? 'admin' : 'supervisor' };
      setSessionCookie(req, res, crearSesion(username, user.role), SESSION_SECONDS);
      return res.status(200).json({ user });
    }

    const user = leerSesion(req);
    if (!user) return res.status(401).json({ error: 'Inicia sesión' });

    const datos = await obtenerPrestamo();
    if (req.method === 'GET') return res.status(200).json({ prestamo: datos, user });
    if (req.method !== 'POST') return res.status(405).end();
    if (user.role !== 'admin') return res.status(403).json({ error: 'Solo el administrador puede modificar los datos' });

    const { monto, cuota, inicio, pagos } = body;
    const cargosBancarios = body.cargosBancarios === undefined
      ? datos.cargosBancarios
      : body.cargosBancarios;
    const comprobantes = body.comprobantes === undefined ? datos.comprobantes : body.comprobantes;
    if (!(Number.isSafeInteger(monto) && monto > 0 &&
          Number.isSafeInteger(cuota) && cuota > 0 &&
          Number.isSafeInteger(cargosBancarios) && cargosBancarios >= 0 &&
          Number.isSafeInteger(monto + cargosBancarios) &&
          (monto + cargosBancarios) / cuota <= 600 && fechaOk(inicio)) ||
        !pagosValidos(pagos, monto, cuota, inicio, cargosBancarios) ||
        !comprobantesValidos(comprobantes, monto, cuota, inicio, cargosBancarios)) {
      return res.status(400).json({ error: 'Datos no válidos' });
    }
    const nuevo = { monto, cuota, cargosBancarios, inicio, pagos, comprobantes };
    await guardarPrestamo(nuevo);
    return res.status(200).json(nuevo);
  } catch (error) {
    console.error(error);
    const configurationError = error.message && (error.message.startsWith('Configura ') || error.message.startsWith('Las contraseñas deben configurarse'));
    const distinctUsersError = error.message && error.message.startsWith('Los nombres de usuario');
    const databaseError = error.message && error.message.startsWith('Falta configurar la base de datos');
    if (configurationError || distinctUsersError || databaseError) {
      return res.status(500).json({ error: error.message });
    }
    if (req.method === 'POST' && error instanceof SyntaxError) {
      return res.status(400).json({ error: 'Solicitud no válida' });
    }
    return res.status(500).json({ error: 'No se pudo completar la solicitud. Revisa la configuración del proyecto.' });
  }
}
