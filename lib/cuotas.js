export function desgloseCuotas(monto, cuota, cargosBancarios = 0) {
  if (!Number.isSafeInteger(monto) || monto <= 0 ||
      !Number.isSafeInteger(cuota) || cuota <= 0 ||
      !Number.isSafeInteger(cargosBancarios) || cargosBancarios < 0 ||
      !Number.isSafeInteger(monto + cargosBancarios)) {
    throw new RangeError('Los valores del préstamo deben ser enteros positivos válidos');
  }

  const total = monto + cargosBancarios;
  const cantidad = Math.ceil(total / cuota);
  const desglose = [];
  let restante = total;
  const cuotaCompletaEnCadaMes = total / cantidad === cuota;
  const abonoBase = Math.floor(monto / cantidad);
  const residuoAbono = monto % cantidad;
  const residuoAlFinal = abonoBase + residuoAbono <= cuota;

  for (let indice = 0; indice < cantidad; indice++) {
    const totalCuota = Math.min(cuota, restante);
    const acumuladoAntes = total - restante;
    restante -= totalCuota;
    const acumuladoDespues = acumuladoAntes + totalCuota;
    const abonoPrestamo = cuotaCompletaEnCadaMes
      ? residuoAlFinal
        ? indice === cantidad - 1
          ? monto - abonoBase * (cantidad - 1)
          : abonoBase
        : abonoBase + (indice < residuoAbono ? 1 : 0)
      : null;
    const cargosAntes = BigInt(cargosBancarios) * BigInt(acumuladoAntes) / BigInt(total);
    const cargosDespues = BigInt(cargosBancarios) * BigInt(acumuladoDespues) / BigInt(total);
    const cargoBancario = cuotaCompletaEnCadaMes
      ? totalCuota - abonoPrestamo
      : Number(cargosDespues - cargosAntes);

    desglose.push({
      abonoPrestamo: abonoPrestamo === null ? totalCuota - cargoBancario : abonoPrestamo,
      cargoBancario,
      total: totalCuota
    });
  }

  return desglose;
}
