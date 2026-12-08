export const MAX_COMPROBANTE_BYTES = 3 * 1024 * 1024;

export const TIPOS_COMPROBANTE = Object.freeze({
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp'
});

export function identificarTipoComprobante(bytes) {
  if (bytes.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes.length >= 12 &&
      bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
      bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}

export function nombreComprobanteValido(nombre) {
  return typeof nombre === 'string' &&
    nombre.length > 0 &&
    nombre.length <= 120 &&
    !/[\u0000-\u001f\u007f/\\]/.test(nombre);
}

export function comprobanteValido(fecha, comprobante) {
  if (!comprobante || typeof comprobante !== 'object' || Array.isArray(comprobante)) return false;
  const extension = TIPOS_COMPROBANTE[comprobante.contentType];
  return Boolean(
    extension &&
    nombreComprobanteValido(comprobante.filename) &&
    Number.isSafeInteger(comprobante.size) &&
    comprobante.size > 0 &&
    comprobante.size <= MAX_COMPROBANTE_BYTES &&
    typeof comprobante.pathname === 'string' &&
    new RegExp(`^comprobantes/${fecha}/[a-f0-9-]{36}\\.${extension}$`, 'i').test(comprobante.pathname)
  );
}
