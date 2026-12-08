import { randomBytes, scryptSync } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const salt = randomBytes(16);
const hash = scryptSync('test-password', salt, 64).toString('base64url');
process.env.KV_REST_API_URL = 'https://redis.example.test';
process.env.KV_REST_API_TOKEN = 'test-token';
process.env.SESSION_SECRET = 'test-session-secret';
process.env.ADMIN_USER = 'admin-test';
process.env.ADMIN_PASSWORD_HASH = `scrypt$${salt.toString('base64url')}$${hash}`;
process.env.SUPERVISOR_USER = 'supervisor-test';
process.env.SUPERVISOR_PASSWORD_HASH = `scrypt$${salt.toString('base64url')}$${hash}`;

const { default: handler } = await import('../api/prestamo.js');
const almacen = new Map();
globalThis.fetch = async (_url, options) => {
  const [accion, clave, valor] = JSON.parse(options.body);
  if (accion === 'GET') {
    return Response.json({ result: almacen.get(clave) || null });
  }
  almacen.set(clave, valor);
  return Response.json({ result: 'OK' });
};

function request(method, body = {}, cookie = '') {
  const response = {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
    end() { return this; }
  };
  return handler({ method, headers: { cookie }, body }, response).then(() => response);
}

const today = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Bogota',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
}).format(new Date());

test('admin can record a payment and the API returns the persisted payment', async () => {
  almacen.clear();
  const login = await request('POST', { accion: 'login', usuario: 'admin-test', clave: 'test-password' });
  assert.equal(login.statusCode, 200);
  const cookie = login.headers['Set-Cookie'].split(';')[0];

  const before = await request('GET', {}, cookie);
  assert.deepEqual(before.body.prestamo.pagos, {});

  const payment = {
    monto: 900000,
    cuota: 450000,
    inicio: today,
    pagos: { [today]: today }
  };
  const saved = await request('POST', payment, cookie);
  assert.equal(saved.statusCode, 200);
  const after = await request('GET', {}, cookie);
  assert.deepEqual(after.body.prestamo.pagos, payment.pagos);
});

test('API accepts a payment scheduled after the principal is covered when fees remain', async () => {
  almacen.clear();
  const login = await request('POST', { accion: 'login', usuario: 'admin-test', clave: 'test-password' });
  const cookie = login.headers['Set-Cookie'].split(';')[0];
  const [year, month, day] = today.split('-').map(Number);
  const thirdInstallment = new Date(Date.UTC(year, month - 1 + 2, day)).toISOString().slice(0, 10);

  const response = await request('POST', {
    monto: 900000,
    cuota: 450000,
    cargosBancarios: 150000,
    inicio: today,
    pagos: { [thirdInstallment]: today }
  }, cookie);

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.cargosBancarios, 150000);
});

test('API rejects payment dates that are future or not scheduled installments', async () => {
  almacen.clear();
  const login = await request('POST', { accion: 'login', usuario: 'admin-test', clave: 'test-password' });
  const cookie = login.headers['Set-Cookie'].split(';')[0];
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

  const futurePayment = await request('POST', {
    monto: 900000,
    cuota: 450000,
    inicio: today,
    pagos: { [today]: tomorrow }
  }, cookie);
  assert.equal(futurePayment.statusCode, 400);

  const unknownInstallment = await request('POST', {
    monto: 900000,
    cuota: 450000,
    inicio: today,
    pagos: { '2099-01-01': today }
  }, cookie);
  assert.equal(unknownInstallment.statusCode, 400);
});

test('GET migrates previously recorded late payments', async () => {
  almacen.clear();
  almacen.set('prestamo', JSON.stringify({
    monto: 900000,
    cuota: 450000,
    inicio: today,
    atrasos: { [today]: today }
  }));
  const login = await request('POST', { accion: 'login', usuario: 'admin-test', clave: 'test-password' });
  const cookie = login.headers['Set-Cookie'].split(';')[0];

  const response = await request('GET', {}, cookie);
  assert.deepEqual(response.body.prestamo.pagos, { [today]: today });
  assert.equal('atrasos' in response.body.prestamo, false);
});

test('GET moves the first due date to January 2027 if no payments exist', async () => {
  almacen.clear();
  almacen.set('prestamo', JSON.stringify({
    monto: 13800000,
    cuota: 450000,
    inicio: '2026-12-14',
    pagos: {}
  }));
  const login = await request('POST', { accion: 'login', usuario: 'admin-test', clave: 'test-password' });
  const cookie = login.headers['Set-Cookie'].split(';')[0];

  const response = await request('GET', {}, cookie);
  assert.equal(response.body.prestamo.inicio, '2027-01-14');
});

test('GET keeps the old due date when a payment is already recorded', async () => {
  almacen.clear();
  almacen.set('prestamo', JSON.stringify({
    monto: 13800000,
    cuota: 450000,
    inicio: '2026-12-14',
    pagos: { '2026-12-14': today }
  }));
  const login = await request('POST', { accion: 'login', usuario: 'admin-test', clave: 'test-password' });
  const cookie = login.headers['Set-Cookie'].split(';')[0];

  const response = await request('GET', {}, cookie);
  assert.equal(response.body.prestamo.inicio, '2026-12-14');
});

test('GET migrates the previous loan amount and keeps the monthly installment', async () => {
  almacen.clear();
  almacen.set('prestamo', JSON.stringify({
    monto: 14000000,
    cuota: 450000,
    inicio: '2027-01-14',
    pagos: {}
  }));
  const login = await request('POST', { accion: 'login', usuario: 'admin-test', clave: 'test-password' });
  const cookie = login.headers['Set-Cookie'].split(';')[0];

  const response = await request('GET', {}, cookie);
  assert.equal(response.body.prestamo.monto, 13800000);
  assert.equal(response.body.prestamo.cuota, 450000);
  assert.equal(response.body.prestamo.cargosBancarios, 150000);
});

test('ordinary payment updates preserve attached receipt metadata', async () => {
  almacen.clear();
  const comprobante = {
    pathname: `comprobantes/${today}/123e4567-e89b-42d3-a456-426614174000.pdf`,
    filename: 'transferencia.pdf',
    contentType: 'application/pdf',
    size: 1024
  };
  almacen.set('prestamo', JSON.stringify({
    monto: 900000,
    cuota: 450000,
    inicio: today,
    pagos: { [today]: today },
    comprobantes: { [today]: comprobante }
  }));
  const login = await request('POST', { accion: 'login', usuario: 'admin-test', clave: 'test-password' });
  const cookie = login.headers['Set-Cookie'].split(';')[0];

  const updated = await request('POST', {
    monto: 900000,
    cuota: 450000,
    inicio: today,
    pagos: { [today]: today }
  }, cookie);
  assert.equal(updated.statusCode, 200);
  assert.deepEqual(updated.body.comprobantes, { [today]: comprobante });
  assert.equal(updated.body.cargosBancarios, 150000);
});
