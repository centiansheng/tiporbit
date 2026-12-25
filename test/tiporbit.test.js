'use strict';
const assert = require('assert');
const StellarSdk = require('@stellar/stellar-sdk');
const { splitAmount, checkPolicy, createSpendTracker, planTip, truncateMemo, verifyTx } = require('../src/tiporbit');

const a = StellarSdk.Keypair.random().publicKey();
const b = StellarSdk.Keypair.random().publicKey();
const c = StellarSdk.Keypair.random().publicKey();
let n = 0;
const ok = (name, fn) => { fn(); n += 1; console.log(`  ok ${n} - ${name}`); };

// --- split math ---
ok('70/30 split of 12 XLM is exact', () => {
  const parts = splitAmount('12', [{ address: a, percent: 70 }, { address: b, percent: 30 }]);
  assert.strictEqual(parts[0].amount, '8.4000000');
  assert.strictEqual(parts[1].amount, '3.6000000');
});
ok('stroop-level remainder keeps the sum exact', () => {
  const parts = splitAmount('0.0000010', [{ address: a, percent: 33 }, { address: b, percent: 67 }]);
  assert.strictEqual((Number(parts[0].amount) + Number(parts[1].amount)).toFixed(7), '0.0000010');
});
ok('three-way split sums exactly', () => {
  const parts = splitAmount('10', [
    { address: a, percent: 33.33 }, { address: b, percent: 33.33 }, { address: c, percent: 33.34 },
  ]);
  assert.strictEqual(parts.reduce((s, p) => s + Number(p.amount), 0).toFixed(7), '10.0000000');
});
ok('shares not summing to 100 are rejected', () =>
  assert.throws(() => splitAmount('10', [{ address: a, percent: 50 }]), /sum to 100/));
ok('negative / >100 percents are rejected (150/-50 sums to 100 but must fail)', () => {
  assert.throws(() => splitAmount('10', [{ address: a, percent: 150 }, { address: b, percent: -50 }]), /invalid percent/);
  assert.throws(() => splitAmount('10', [{ address: a, percent: 0 }, { address: b, percent: 100 }]), /invalid percent/);
});
ok('non-positive total is rejected', () =>
  assert.throws(() => splitAmount('0', [{ address: a, percent: 100 }]), /positive/));

// --- policy guardrails ---
ok('valid tip passes policy', () =>
  assert.strictEqual(checkPolicy([{ address: a, amount: '5' }]).total, '5.0000000'));
ok('per-recipient cap is enforced', () =>
  assert.throws(() => checkPolicy([{ address: a, amount: '100' }]), /cap/));
ok('total cap is enforced', () =>
  assert.throws(() => checkPolicy(
    [{ address: a, amount: '20' }, { address: b, amount: '20' }, { address: c, amount: '20' }],
  ), /policy cap/));
ok('splitting one address into many ops cannot bypass the per-recipient cap', () =>
  assert.throws(() => checkPolicy([
    { address: a, amount: '20' }, { address: a, amount: '20' },
  ]), /per-recipient cap/));
ok('recipient count cap is enforced', () =>
  assert.throws(() => checkPolicy(
    Array.from({ length: 11 }, () => ({ address: StellarSdk.Keypair.random().publicKey(), amount: '1' })),
  ), /too many recipients/));
ok('invalid address / amount / empty list are rejected', () => {
  assert.throws(() => checkPolicy([{ address: 'not-an-address', amount: '1' }]), /invalid Stellar address/);
  assert.throws(() => checkPolicy([{ address: a, amount: '-1' }]), /invalid amount/);
  assert.throws(() => checkPolicy([]), /no recipients/);
});

// --- rolling budget tracker ---
ok('rolling budget blocks cumulative overspend across tips', () => {
  const t = createSpendTracker({ budgetXlm: 30 });
  t.record('12'); t.record('12');
  assert.strictEqual(t.remainingXlm(), 6);
  assert.throws(() => t.assertCanSpend('12'), /rolling budget exceeded/);
  t.assertCanSpend('6'); // exactly at budget is allowed
});
ok('rolling budget window expires old spend', () => {
  let clock = 1_000_000;
  const t = createSpendTracker({ budgetXlm: 10, windowMs: 1000, now: () => clock });
  t.record('10');
  assert.throws(() => t.assertCanSpend('1'), /rolling budget/);
  clock += 1001;
  t.assertCanSpend('10'); // window passed, budget restored
});

// --- dry-run plan ---
ok('planTip previews split + policy without signing', () => {
  const plan = planTip({
    totalXlm: '12', memo: 'TipOrbit: great stream!',
    shares: [{ address: a, percent: 70, label: 'video' }, { address: b, percent: 30, label: 'music' }],
  });
  assert.strictEqual(plan.total, '12.0000000');
  assert.strictEqual(plan.operations, 2);
  assert.strictEqual(plan.recipients[0].amount, '8.4000000');
});
ok('planTip surfaces the guardrail reason for a hijacked overspend', () =>
  assert.throws(() => planTip({
    totalXlm: '5000', shares: [{ address: a, percent: 100 }],
    policy: { maxTotalXlm: 50, maxPerRecipientXlm: 25 },
  }), /cap/));

// --- memo byte limit ---
ok('memo truncation respects the 28-BYTE limit for non-ASCII text', () => {
  const m = truncateMemo('打赏'.repeat(20)); // 3 bytes per char in UTF-8
  assert.ok(Buffer.byteLength(m, 'utf8') <= 28);
  assert.ok(!m.includes('�'));
  assert.strictEqual(truncateMemo('TipOrbit: great stream!'), 'TipOrbit: great stream!');
});

// --- verify input validation (offline) ---
(async () => {
  await assert.rejects(() => verifyTx('not-a-hash'), /invalid transaction hash/);
  n += 1; console.log(`  ok ${n} - verifyTx rejects malformed hashes before any network call`);
  console.log(`\nAll ${n} TipOrbit unit tests passed.`);
})().catch((e) => { console.error(e); process.exit(1); });
