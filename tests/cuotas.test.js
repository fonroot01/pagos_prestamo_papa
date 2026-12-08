import { test } from 'node:test';
import assert from 'node:assert/strict';
import { desgloseCuotas } from '../lib/cuotas.js';

test('distributes the estimated bank charges across 31 equal debits', () => {
  const cuotas = desgloseCuotas(13800000, 450000, 150000);

  assert.equal(cuotas.length, 31);
  assert.deepEqual(cuotas[0], {
    abonoPrestamo: 445161,
    cargoBancario: 4839,
    total: 450000
  });
  assert.deepEqual(cuotas[30], {
    abonoPrestamo: 445170,
    cargoBancario: 4830,
    total: 450000
  });
  assert.equal(cuotas.reduce((suma, cuota) => suma + cuota.abonoPrestamo, 0), 13800000);
  assert.equal(cuotas.reduce((suma, cuota) => suma + cuota.cargoBancario, 0), 150000);
  assert.equal(cuotas.reduce((suma, cuota) => suma + cuota.total, 0), 13950000);
});

test('allocates charges proportionally when the final debit is smaller', () => {
  const cuotas = desgloseCuotas(900000, 450000, 150000);

  assert.equal(cuotas.length, 3);
  assert.deepEqual(cuotas.map(cuota => cuota.total), [450000, 450000, 150000]);
  assert.equal(cuotas.reduce((suma, cuota) => suma + cuota.abonoPrestamo, 0), 900000);
  assert.equal(cuotas.reduce((suma, cuota) => suma + cuota.cargoBancario, 0), 150000);
});
