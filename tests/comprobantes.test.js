import { randomBytes, scryptSync } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_COMPROBANTE_BYTES,
  comprobanteValido,
  identificarTipoComprobante,
  nombreComprobanteValido
} from '../lib/comprobantes.js';

const salt = randomBytes(16);
const hash = scryptSync('test-password', salt, 64).toString('base64url');
process.env.KV_REST_API_URL = 'https://redis.example.test';
process.env.KV_REST_API_TOKEN = 'test-token';
process.env.SESSION_SECRET = 'test-session-secret';
process.env.ADMIN_USER = 'admin-test';
process.env.ADMIN_PASSWORD_HASH = `scrypt$${salt.toString('base64url')}$${hash}`;
process.env.SUPERVISOR_USER = 'supervisor-test';
process.env.SUPERVISOR_PASSWORD_HASH = `scrypt$${salt.toString('base64url')}$${hash}`;

const { default: prestamoHandler } = await import('../api/prestamo.js');
const { default: comprobanteHandler, eliminarComprobante } = await import('../api/comprobante.js');
const almacen = new Map();
globalThis.fetch = async (_url, options) => {
  const [accion, clave, valor] = JSON.parse(options.body);
  if (accion === 'GET') return Response.json({ result: almacen.get(clave) || null });
  almacen.set(clave, valor);
  return Response.json({ result: 'OK' });
};

function request(handler, method, url, body = {}, cookie = '') {
  const response = {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
    end() { return this; }
  };
  return handler({ method, url, headers: { cookie }, body }, response).then(() => response);
}

test('receipt files must match an allowed format signature and bounded metadata', () => {
  const pdf = Buffer.from('%PDF-1.7 test');
  assert.equal(identificarTipoComprobante(pdf), 'application/pdf');
  assert.equal(identificarTipoComprobante(Buffer.from('<html>')), null);

  const receipt = {
    pathname: 'comprobantes/2027-01-14/123e4567-e89b-42d3-a456-426614174000.pdf',
    filename: 'transferencia.pdf',
    contentType: 'application/pdf',
    size: pdf.length
  };
  assert.equal(comprobanteValido('2027-01-14', receipt), true);
  assert.equal(comprobanteValido('2027-01-14', { ...receipt, size: MAX_COMPROBANTE_BYTES + 1 }), false);
  assert.equal(comprobanteValido('2027-01-14', { ...receipt, pathname: '../transferencia.pdf' }), false);
  assert.equal(nombreComprobanteValido('..\\transferencia.pdf'), false);
});

test('receipt routes enforce login and admin-only modifications', async () => {
  almacen.clear();
  const adminLogin = await request(prestamoHandler, 'POST', '/api/prestamo', {
    accion: 'login',
    usuario: 'admin-test',
    clave: 'test-password'
  });
  const supervisorLogin = await request(prestamoHandler, 'POST', '/api/prestamo', {
    accion: 'login',
    usuario: 'supervisor-test',
    clave: 'test-password'
  });
  const adminCookie = adminLogin.headers['Set-Cookie'].split(';')[0];
  const supervisorCookie = supervisorLogin.headers['Set-Cookie'].split(';')[0];

  const unauthenticated = await request(comprobanteHandler, 'GET', '/api/comprobante?fecha=2027-01-14');
  assert.equal(unauthenticated.statusCode, 401);

  const supervisorUpload = await request(
    comprobanteHandler,
    'POST',
    '/api/comprobante?fecha=2027-01-14',
    {},
    supervisorCookie
  );
  assert.equal(supervisorUpload.statusCode, 403);

  const supervisorDelete = await request(
    comprobanteHandler,
    'DELETE',
    '/api/comprobante?fecha=2027-01-14',
    {},
    supervisorCookie
  );
  assert.equal(supervisorDelete.statusCode, 403);

  const missingReceipt = await request(
    comprobanteHandler,
    'GET',
    '/api/comprobante?fecha=2027-01-14',
    {},
    adminCookie
  );
  assert.equal(missingReceipt.statusCode, 404);

  const receipt = {
    pathname: 'comprobantes/2027-01-14/123e4567-e89b-42d3-a456-426614174000.pdf',
    filename: 'transferencia.pdf',
    contentType: 'application/pdf',
    size: 12
  };
  almacen.set('prestamo', JSON.stringify({
    monto: 14000000,
    cuota: 450000,
    inicio: '2027-01-14',
    pagos: { '2027-01-14': '2027-01-14' },
    comprobantes: { '2027-01-14': receipt }
  }));
  const prestamo = JSON.parse(almacen.get('prestamo'));
  const archivosEliminados = [];
  const deletedReceipt = await eliminarComprobante(prestamo, '2027-01-14', async pathname => {
    archivosEliminados.push(pathname);
  });
  assert.deepEqual(deletedReceipt, { advertencia: undefined });
  assert.deepEqual(archivosEliminados, [receipt.pathname]);
  const prestamoActualizado = JSON.parse(almacen.get('prestamo'));
  assert.deepEqual(prestamoActualizado.comprobantes, {});
  assert.deepEqual(prestamoActualizado.pagos, { '2027-01-14': '2027-01-14' });
});
