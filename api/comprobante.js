import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { del, get, put } from '@vercel/blob';
import {
  MAX_COMPROBANTE_BYTES,
  TIPOS_COMPROBANTE,
  comprobanteValido,
  identificarTipoComprobante
} from '../lib/comprobantes.js';
import { fechaOk, guardarPrestamo, obtenerPrestamo } from '../lib/prestamo.js';
import { leerSesion } from '../lib/sesion.js';

function nombreSeguro(nombre) {
  return typeof nombre === 'string'
    ? nombre.replace(/[\/\\\u0000-\u001f\u007f]/g, '_').trim().slice(0, 120)
    : '';
}

function errorRespuesta(res, status, message) {
  return res.status(status).json({ error: message });
}

export async function eliminarComprobante(prestamo, fecha, eliminarArchivo = del) {
  const comprobante = prestamo.comprobantes[fecha];
  if (!comprobante || !comprobanteValido(fecha, comprobante)) return null;

  const comprobantes = { ...prestamo.comprobantes };
  delete comprobantes[fecha];
  await guardarPrestamo({ ...prestamo, comprobantes });

  let advertencia;
  try {
    await eliminarArchivo(comprobante.pathname);
  } catch (error) {
    console.error('No se pudo borrar el comprobante eliminado', error);
    advertencia = 'Se quitó el comprobante de la cuota, pero no se pudo borrar el archivo privado.';
  }

  return { advertencia };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Vary', 'Cookie');

  const usuario = leerSesion(req);
  if (!usuario) return errorRespuesta(res, 401, 'Inicia sesión');

  const url = new URL(req.url, 'https://localhost');
  const fecha = url.searchParams.get('fecha');
  if (!fechaOk(fecha)) return errorRespuesta(res, 400, 'Fecha de cuota no válida');
  if (!['GET', 'POST', 'DELETE'].includes(req.method)) return res.status(405).end();

  if (req.method !== 'GET' && usuario.role !== 'admin') {
    return errorRespuesta(res, 403, 'Solo el administrador puede modificar comprobantes');
  }

  try {
    const prestamo = await obtenerPrestamo();
    const comprobante = prestamo.comprobantes[fecha];

    if (req.method === 'GET') {
      if (!comprobante || !comprobanteValido(fecha, comprobante)) {
        return errorRespuesta(res, 404, 'No hay comprobante para esta cuota');
      }
      const blob = await get(comprobante.pathname, { access: 'private' });
      if (!blob || blob.statusCode !== 200) return errorRespuesta(res, 404, 'No se encontró el comprobante');
      res.status(200);
      res.setHeader('Content-Type', comprobante.contentType);
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return Readable.fromWeb(blob.stream).pipe(res);
    }

    if (req.method === 'DELETE') {
      const resultado = await eliminarComprobante(prestamo, fecha);
      if (!resultado) {
        return errorRespuesta(res, 404, 'No hay comprobante para esta cuota');
      }
      return res.status(200).json({ ok: true, ...resultado });
    }

    if (!prestamo.pagos[fecha]) {
      return errorRespuesta(res, 409, 'Marca la cuota como pagada antes de adjuntar el comprobante');
    }

    let body;
    try {
      body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    } catch (error) {
      if (error instanceof SyntaxError) return errorRespuesta(res, 400, 'Solicitud no válida');
      throw error;
    }

    const nombre = nombreSeguro(body.nombre);
    const tipo = TIPOS_COMPROBANTE[body.contentType];
    if (!nombre || !tipo || typeof body.base64 !== 'string' ||
        body.base64.length > Math.ceil(MAX_COMPROBANTE_BYTES / 3) * 4) {
      return errorRespuesta(res, 400, 'Archivo no válido o demasiado grande');
    }

    const bytes = Buffer.from(body.base64, 'base64');
    if (!bytes.length || bytes.length > MAX_COMPROBANTE_BYTES ||
        bytes.toString('base64') !== body.base64 ||
        identificarTipoComprobante(bytes) !== body.contentType) {
      return errorRespuesta(res, 400, 'El formato o tamaño del comprobante no es válido');
    }

    const pathname = `comprobantes/${fecha}/${randomUUID()}.${tipo}`;
    const nuevoBlob = await put(pathname, bytes, {
      access: 'private',
      addRandomSuffix: false,
      contentType: body.contentType
    });
    const nuevo = {
      pathname: nuevoBlob.pathname,
      filename: nombre,
      contentType: body.contentType,
      size: bytes.length
    };
    const comprobantes = { ...prestamo.comprobantes, [fecha]: nuevo };

    try {
      await guardarPrestamo({ ...prestamo, comprobantes });
    } catch (error) {
      try {
        await del(nuevoBlob.pathname);
      } catch (cleanupError) {
        console.error('No se pudo limpiar el comprobante tras un error al guardar los datos', cleanupError);
      }
      throw error;
    }

    let advertencia;
    if (comprobante && comprobante.pathname) {
      try {
        await del(comprobante.pathname);
      } catch (error) {
        console.error('No se pudo borrar el comprobante reemplazado', error);
        advertencia = 'Se guardó el nuevo comprobante, pero no se pudo borrar el anterior.';
      }
    }

    return res.status(200).json({ comprobante: nuevo, advertencia });
  } catch (error) {
    console.error(error);
    return errorRespuesta(res, 500, 'No se pudo procesar el comprobante. Revisa la conexión del almacenamiento privado.');
  }
}
