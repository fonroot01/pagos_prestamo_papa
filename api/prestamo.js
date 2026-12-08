import { createHash, createHmac, scryptSync, timingSafeEqual } from 'node:crypto';

const URL_DB = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || process.env.UPSTASH_REDIS_REST_KV_REST_API_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || process.env.UPSTASH_REDIS_REST_KV_REST_API_TOKEN;
const SESSION_SECRET = process.env.SESSION_SECRET;
const SESSION_COOKIE = 'prestamo_session';
const SESSION_SECONDS = 60 * 60 * 8;
const BASE = { monto: 14000000, cuota: 450000, inicio: '2027-01-14', pagos: {} };

async function redis(cmd) {
  if (!URL_DB || !TOKEN) throw new Error('Falta configurar la base de datos en Vercel');
  const r = await fetch(URL_DB, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(cmd)
  });
  const j = await r.json();
  if (!r.ok || j.error) throw new Error('No se pudo acceder a la base de datos');
  return j.result;
}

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

function cookieValue(req) {
  const cookies = (req.headers.cookie || '').split(';');
  const entry = cookies.map(value => value.trim()).find(value => value.startsWith(`${SESSION_COOKIE}=`));
  return entry ? entry.slice(SESSION_COOKIE.length + 1) : '';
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

function leerSesion(req) {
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

function setSessionCookie(req, res, value, maxAge) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${value}; HttpOnly${secure}; SameSite=Strict; Path=/; Max-Age=${maxAge}`);
}

function fechaOk(f) {
  if (typeof f !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(f)) return false;
  const [year, month, day] = f.split('-').map(Number);
  return year >= 1000 && new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10) === f;
}

function hoyBogota() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
}

function pagosAnteriores(atrasos) {
  if (!atrasos || typeof atrasos !== 'object' || Array.isArray(atrasos)) return {};
  return Object.fromEntries(
    Object.entries(atrasos).filter(([fecha, pago]) => fechaOk(fecha) && fechaOk(pago))
  );
}

function normalizarPrestamo(guardado) {
  const datos = guardado && typeof guardado === 'object' ? guardado : {};
  const pagos = Object.prototype.hasOwnProperty.call(datos, 'pagos')
    ? datos.pagos
    : pagosAnteriores(datos.atrasos);
  const { atrasos, ...resto } = datos;
  const sinPagos = pagos && typeof pagos === 'object' && !Array.isArray(pagos) && Object.keys(pagos).length === 0;
  const inicio = resto.inicio === '2026-12-14' && sinPagos ? BASE.inicio : resto.inicio;
  return { ...BASE, ...resto, inicio, pagos };
}

function fechasDeCuota(monto, cuota, inicio) {
  const fechas = new Set();
  const [year, month, day] = inicio.split('-').map(Number);
  let restante = monto;
  for (let i = 0; restante > 0 && i < 600; i++) {
    const mes = month - 1 + i;
    const ultimoDia = new Date(Date.UTC(year, mes + 1, 0)).getUTCDate();
    fechas.add(new Date(Date.UTC(year, mes, Math.min(day, ultimoDia))).toISOString().slice(0, 10));
    restante -= Math.min(cuota, restante);
  }
  return fechas;
}

function pagosValidos(pagos, monto, cuota, inicio) {
  if (!pagos || typeof pagos !== 'object' || Array.isArray(pagos)) return false;
  const fechas = fechasDeCuota(monto, cuota, inicio);
  const hoy = hoyBogota();
  return Object.entries(pagos).every(([fechaCuota, fechaPago]) =>
    fechas.has(fechaCuota) && fechaOk(fechaPago) && fechaPago <= hoy
  );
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

    const datos = normalizarPrestamo(JSON.parse((await redis(['GET', 'prestamo'])) || '{}'));
    if (req.method === 'GET') return res.status(200).json({ prestamo: datos, user });
    if (req.method !== 'POST') return res.status(405).end();
    if (user.role !== 'admin') return res.status(403).json({ error: 'Solo el administrador puede modificar los datos' });

    const { monto, cuota, inicio, pagos } = body;
    if (!(Number.isSafeInteger(monto) && monto > 0 &&
          Number.isSafeInteger(cuota) && cuota > 0 &&
          monto / cuota <= 600 && fechaOk(inicio)) ||
        !pagosValidos(pagos, monto, cuota, inicio)) {
      return res.status(400).json({ error: 'Datos no válidos' });
    }
    const nuevo = { monto, cuota, inicio, pagos };
    await redis(['SET', 'prestamo', JSON.stringify(nuevo)]);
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
