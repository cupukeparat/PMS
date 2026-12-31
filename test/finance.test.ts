import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { addStaff, booking, createHotel, createWorld, type Hotel, type World } from './helpers.ts';

let w: World, h: Hotel, other: Hotel;
before(async () => { w = await createWorld('finance'); h = await createHotel(w, 'hotel-f'); other = await createHotel(w, 'hotel-g'); });
after(() => w?.close());

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)]).toString('base64');
const cost = (extra: object = {}) => ({ kind: 'expense', category: 'electricity', description: 'Listrik Februari', party: 'PLN', date: '2027-03-01', amount: 300_000, paidOn: '2027-03-01', method: 'cash', ...extra });
const add = (body: object, headers?: Record<string, string>) => w.ok(h.token, 'POST', `${h.base}/finance/entries`, body, headers);
const month = (from = '2027-03-01', to = '2027-04-01') => w.ok(h.token, 'GET', `${h.base}/finance/summary?from=${from}&to=${to}`);
const list = (q = 'from=2027-03-01&to=2027-04-01') => w.ok(h.token, 'GET', `${h.base}/finance/entries?kind=expense&${q}`);

test('laba: tagihan tamu sebelum pajak ditambah pendapatan lain, dikurangi biaya', async () => {
  const r = await w.ok(h.token, 'POST', `${h.base}/reservations`, booking(h, '2027-03-01', '2027-03-02'));
  await w.ok(h.token, 'POST', `${h.base}/reservations/${r.id}/charges`, { category: 'fnb', description: 'Makan', unitPrice: 100_000 });
  // Pembayaran tamu bukan pendapatan baru.
  await w.ok(h.token, 'POST', `${h.base}/reservations/${r.id}/payments`, { amount: 121_000, method: 'cash' });
  await add(cost());
  await add(cost({ category: 'salary', description: 'Gaji', amount: 50_000, paidOn: null, method: null }));
  await add({ ...cost({ kind: 'income', category: 'parking', description: 'Parkir', party: null, amount: 80_000 }) });
  await add(cost({ date: '2027-02-28', amount: 999 })); // bulan lain
  assert.deepEqual(await month(), {
    guest: [{ category: 'fnb', amount: 100_000 }], other: [{ category: 'parking', amount: 80_000 }],
    expense: [{ category: 'electricity', amount: 300_000 }, { category: 'salary', amount: 50_000 }],
    totalIncome: 180_000, totalExpense: 350_000, profit: -170_000, taxes: 21_000, unpaid: { expense: 50_000, income: 0 },
  });
});

test('ubah, lunasi, dan batalkan; riwayat menyimpan isi lama', async () => {
  const open = (await list('unpaid=true'))[0];
  await w.ok(h.token, 'PUT', `${h.base}/finance/entries/${open.id}`, cost({ category: 'salary', description: 'Gaji', amount: 60_000, method: 'bank_transfer' }));
  assert.equal((await month()).unpaid.expense, 0);
  assert.equal((await month()).totalExpense, 360_000);
  const log = (await w.ok(h.token, 'GET', `${h.base}/audit-log`)).find((x: any) => x.action === 'finance.update');
  assert.equal(log.details.before.amount, 50_000);
  assert.equal((await w.call(h.token, 'PUT', `${h.base}/finance/entries/${open.id}`, cost({ kind: 'income', category: 'other' }))).status, 400);
  await w.ok(h.token, 'POST', `${h.base}/finance/entries/${open.id}/void`, { reason: 'salah' });
  assert.equal((await month()).totalExpense, 300_000);
  assert.equal((await list()).find((e: any) => e.id === open.id).voidReason, 'salah');
  assert.equal((await w.call(h.token, 'PUT', `${h.base}/finance/entries/${open.id}`, cost())).status, 409);
  assert.equal((await w.call(h.token, 'POST', `${h.base}/finance/entries/${open.id}/void`, { reason: 'lagi' })).status, 409);
});

test('isian yang salah ditolak dan kiriman ulang tidak menggandakan', async () => {
  for (const bad of [{ amount: 0 }, { category: 'parking' }, { category: 'toString' }, { date: '2027-03-02' }, { paidOn: '2027-03-02' }, { paidOn: null }, { method: null }, { receipt: Buffer.from('bukan foto').toString('base64') }])
    assert.equal((await w.call(h.token, 'POST', `${h.base}/finance/entries`, cost(bad))).status, 400, JSON.stringify(bad));
  assert.equal((await w.call(h.token, 'GET', `${h.base}/finance/entries?kind=expense`)).status, 400);
  const key = { 'idempotency-key': 'biaya-yang-sama' };
  assert.deepEqual(await add(cost({ description: 'Sekali' }), key), await add(cost({ description: 'Sekali' }), key));
  assert.equal((await list()).filter((e: any) => e.description === 'Sekali').length, 1);
});

test('foto bukti tersimpan; hanya Owner, Admin, dan Keuangan hotel itu yang bisa membuka', async () => {
  const { id } = await add(cost({ description: 'Bernota', receipt: png }));
  await w.ok(h.token, 'PUT', `${h.base}/finance/entries/${id}`, cost({ description: 'Bernota' })); // foto tidak hilang
  assert.equal((await list()).find((e: any) => e.id === id).hasReceipt, true);
  const fin = await addStaff(w, h, 'finance', 'fin-f@contoh.test');
  assert.deepEqual(await w.ok(fin, 'GET', `${h.base}/finance/entries/${id}/receipt`), { contentType: 'image/png', data: png });
  await w.ok(fin, 'POST', `${h.base}/finance/entries`, cost());
  for (const role of ['receptionist', 'housekeeping', 'security']) {
    const t = await addStaff(w, h, role, `${role}-f@contoh.test`);
    assert.equal((await w.call(t, 'GET', `${h.base}/finance/summary?from=2027-03-01&to=2027-04-01`)).status, 403, role);
    assert.equal((await w.call(t, 'POST', `${h.base}/finance/entries`, cost())).status, 403, role);
  }
  assert.equal((await w.call(other.token, 'GET', `${h.base}/finance/entries/${id}/receipt`)).status, 404);
  for (const [method, path, body] of [['GET', '/receipt'], ['PUT', '', cost()], ['POST', '/void', { reason: 'x' }]] as const)
    assert.equal((await w.call(other.token, method, `${other.base}/finance/entries/${id}${path}`, body)).status, 404, path);
});
