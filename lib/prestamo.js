import { comprobanteValido } from './comprobantes.js';
import { desgloseCuotas } from './cuotas.js';

const URL_DB = process.env.KV_REST_API_URL ||
  process.env.UPSTASH_REDIS_REST_URL ||
  process.env.UPSTASH_REDIS_REST_KV_REST_API_URL;
const TOKEN = process.env.KV_REST_API_TOKEN ||
  process.env.UPSTASH_REDIS_REST_TOKEN ||
  process.env.UPSTASH_REDIS_REST_KV_REST_API_TOKEN;
const BASE = {
  monto: 13800000,
  cuota: 450000,
  cargosBancarios: 150000,
  inicio: '2027-01-14',
  pagos: {},
  comprobantes: {}
};

async function redis(cmd) {
  if (!URL_DB || !TOKEN) throw new Error('Falta configurar la base de datos en Vercel');
  const response = await fetch(URL_DB, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(cmd)
  });
  const result = await response.json();
  if (!response.ok || result.error) throw new Error('No se pudo acceder a la base de datos');
  return result.result;
}

export function fechaOk(fecha) {
  if (typeof fecha !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return false;
  const [year, month, day] = fecha.split('-').map(Number);
  return year >= 1000 &&
    new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10) === fecha;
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
  const sinPagos = pagos && typeof pagos === 'object' &&
    !Array.isArray(pagos) && Object.keys(pagos).length === 0;
  const inicio = resto.inicio === '2026-12-14' && sinPagos ? BASE.inicio : resto.inicio;
  const monto = resto.monto === 14000000 ? BASE.monto : resto.monto;
  return { ...BASE, ...resto, monto, inicio, pagos, comprobantes: datos.comprobantes || {} };
}

function fechasDeCuota(monto, cuota, inicio, cargosBancarios = 0) {
  const fechas = new Set();
  const [year, month, day] = inicio.split('-').map(Number);
  const cuotas = desgloseCuotas(monto, cuota, cargosBancarios);
  for (let i = 0; i < cuotas.length && i < 600; i++) {
    const mes = month - 1 + i;
    const ultimoDia = new Date(Date.UTC(year, mes + 1, 0)).getUTCDate();
    fechas.add(new Date(Date.UTC(year, mes, Math.min(day, ultimoDia))).toISOString().slice(0, 10));
  }
  return fechas;
}

export function pagosValidos(pagos, monto, cuota, inicio, cargosBancarios = 0) {
  if (!pagos || typeof pagos !== 'object' || Array.isArray(pagos)) return false;
  const fechas = fechasDeCuota(monto, cuota, inicio, cargosBancarios);
  const hoy = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
  return Object.entries(pagos).every(([fechaCuota, fechaPago]) =>
    fechas.has(fechaCuota) && fechaOk(fechaPago) && fechaPago <= hoy
  );
}

export function comprobantesValidos(comprobantes, monto, cuota, inicio, cargosBancarios = 0) {
  if (!comprobantes || typeof comprobantes !== 'object' || Array.isArray(comprobantes)) return false;
  const fechas = fechasDeCuota(monto, cuota, inicio, cargosBancarios);
  return Object.entries(comprobantes).every(([fecha, comprobante]) =>
    fechas.has(fecha) && comprobanteValido(fecha, comprobante)
  );
}

export async function obtenerPrestamo() {
  return normalizarPrestamo(JSON.parse((await redis(['GET', 'prestamo'])) || '{}'));
}

export async function guardarPrestamo(datos) {
  await redis(['SET', 'prestamo', JSON.stringify(datos)]);
}
