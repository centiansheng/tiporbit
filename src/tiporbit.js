'use strict';
/**
 * TipOrbit core — AI-agent micro-tipping on Stellar testnet.
 * Classic payment operations via Horizon (no Soroban toolchain needed):
 * one transaction can carry several payment operations, so an agent can
 * split a single tip across multiple creators atomically.
 *
 * Safety model: the agent never signs first and asks later. Every tip is
 * planned (planTip), checked against hard policy caps (checkPolicy) and an
 * optional cumulative spend tracker, and only then signed (sendTip).
 */
const StellarSdk = require('@stellar/stellar-sdk');

const HORIZON_TESTNET = 'https://horizon-testnet.stellar.org';
const FRIENDBOT = 'https://friendbot.stellar.org';
const MEMO_MAX_BYTES = 28; // Stellar text memo limit is 28 BYTES, not chars.

function server() {
  return new StellarSdk.Horizon.Server(HORIZON_TESTNET);
}

/** Create a fresh keypair and fund it on testnet via Friendbot (free). */
async function createFundedWallet() {
  const keypair = StellarSdk.Keypair.random();
  const res = await fetch(`${FRIENDBOT}/?addr=${encodeURIComponent(keypair.publicKey())}`);
  if (!res.ok) throw new Error(`Friendbot funding failed: HTTP ${res.status}`);
  await res.json().catch(() => ({}));
  return keypair;
}

async function getBalance(publicKey) {
  const account = await server().loadAccount(publicKey);
  const native = account.balances.find((b) => b.asset_type === 'native');
  return native ? native.balance : '0';
}

/**
 * Truncate a memo to Stellar's 28-byte limit without splitting a UTF-8
 * character (slicing by JS string length can exceed 28 bytes for
 * non-ASCII text and make Horizon reject the transaction).
 */
function truncateMemo(memo) {
  const buf = Buffer.from(String(memo ?? ''), 'utf8');
  if (buf.length <= MEMO_MAX_BYTES) return buf.toString('utf8');
  let end = MEMO_MAX_BYTES;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1; // back off continuation bytes
  return buf.subarray(0, end).toString('utf8');
}

/**
 * Split a total amount by percentage shares.
 * Rounding remainder goes to the last recipient so the sum is exact.
 * Amounts are XLM strings with up to 7 decimals (1 stroop = 0.0000001).
 */
function splitAmount(totalXlm, shares) {
  const totalStroops = Math.round(Number(totalXlm) * 1e7);
  if (!Number.isFinite(totalStroops) || totalStroops <= 0) throw new Error('total must be positive');
  if (!Array.isArray(shares) || shares.length === 0) throw new Error('no shares');
  for (const s of shares) {
    if (!Number.isFinite(s.percent) || s.percent <= 0 || s.percent > 100) {
      throw new Error(`invalid percent: ${s.percent} (must be > 0 and <= 100)`);
    }
  }
  const pctSum = shares.reduce((a, s) => a + s.percent, 0);
  if (Math.abs(pctSum - 100) > 1e-9) throw new Error(`shares must sum to 100%, got ${pctSum}`);
  let assigned = 0;
  const parts = shares.map((s, i) => {
    let stroops;
    if (i === shares.length - 1) stroops = totalStroops - assigned;
    else { stroops = Math.floor((totalStroops * s.percent) / 100); assigned += stroops; }
    if (stroops <= 0) throw new Error(`share for ${s.label || s.address} rounds to zero; increase the total or the percent`);
    return { ...s, amount: (stroops / 1e7).toFixed(7) };
  });
  return parts;
}

/**
 * Agent spending policy guardrails. An autonomous agent should never be
 * able to drain a wallet: every tip is checked against hard caps first.
 * Caps are applied to the AGGREGATED amount per address, so splitting one
 * person into many payment operations cannot bypass the per-recipient cap.
 */
function checkPolicy(recipients, policy = {}) {
  const maxTotal = policy.maxTotalXlm ?? 50;
  const maxPerRecipient = policy.maxPerRecipientXlm ?? 25;
  const maxRecipients = policy.maxRecipients ?? 10;
  if (!Array.isArray(recipients) || recipients.length === 0) throw new Error('no recipients');
  if (recipients.length > maxRecipients) throw new Error(`too many recipients: ${recipients.length} > ${maxRecipients}`);
  const perAddress = new Map();
  let total = 0;
  for (const r of recipients) {
    if (!StellarSdk.StrKey.isValidEd25519PublicKey(r.address)) throw new Error(`invalid Stellar address: ${r.address}`);
    const amt = Number(r.amount);
    if (!Number.isFinite(amt) || amt <= 0) throw new Error(`invalid amount: ${r.amount}`);
    perAddress.set(r.address, (perAddress.get(r.address) || 0) + amt);
    total += amt;
  }
  for (const [address, amt] of perAddress) {
    if (amt > maxPerRecipient) {
      throw new Error(`amount ${amt.toFixed(7)} to ${address} exceeds per-recipient cap ${maxPerRecipient} XLM`);
    }
  }
  if (total > maxTotal) throw new Error(`total ${total.toFixed(7)} exceeds policy cap ${maxTotal} XLM`);
  return { total: total.toFixed(7), uniqueRecipients: perAddress.size };
}

/**
 * Cumulative spend tracker: per-tip caps alone do not stop an agent from
 * sending the maximum tip a thousand times. The tracker enforces a rolling
 * budget (default 24h) across tips. In-memory by design for the demo; the
 * roadmap moves this on-chain (Soroban policy contract + session keys).
 */
function createSpendTracker({ budgetXlm = 100, windowMs = 24 * 60 * 60 * 1000, now = () => Date.now() } = {}) {
  if (!Number.isFinite(budgetXlm) || budgetXlm <= 0) throw new Error('budgetXlm must be positive');
  const entries = []; // {at, amount}
  const prune = () => {
    const cutoff = now() - windowMs;
    while (entries.length && entries[0].at <= cutoff) entries.shift();
  };
  const spent = () => { prune(); return entries.reduce((a, e) => a + e.amount, 0); };
  return {
    budgetXlm,
    spentXlm: () => Number(spent().toFixed(7)),
    remainingXlm: () => Number(Math.max(0, budgetXlm - spent()).toFixed(7)),
    /** Throws if adding `amount` would exceed the rolling budget. */
    assertCanSpend(amount) {
      const amt = Number(amount);
      if (!Number.isFinite(amt) || amt <= 0) throw new Error(`invalid amount: ${amount}`);
      if (spent() + amt > budgetXlm + 1e-9) {
        throw new Error(`rolling budget exceeded: spent ${spent().toFixed(7)} + ${amt.toFixed(7)} > budget ${budgetXlm} XLM`);
      }
    },
    record(amount) {
      this.assertCanSpend(amount);
      entries.push({ at: now(), amount: Number(amount) });
    },
  };
}

/**
 * Dry-run a tip: split + policy + budget check, WITHOUT signing or touching
 * the network. Agents (and judges) can preview exactly what would happen.
 * Returns a human-readable plan; throws with the guardrail reason if blocked.
 */
function planTip({ totalXlm, shares, memo = 'TipOrbit tip', policy, tracker } = {}) {
  const recipients = splitAmount(totalXlm, shares);
  const { total, uniqueRecipients } = checkPolicy(recipients, policy);
  if (tracker) tracker.assertCanSpend(total);
  return {
    total,
    uniqueRecipients,
    memo: truncateMemo(memo),
    recipients: recipients.map((r) => ({
      address: r.address, label: r.label || null, percent: r.percent, amount: r.amount,
    })),
    policy: {
      maxTotalXlm: policy?.maxTotalXlm ?? 50,
      maxPerRecipientXlm: policy?.maxPerRecipientXlm ?? 25,
      maxRecipients: policy?.maxRecipients ?? 10,
    },
    budgetRemainingXlm: tracker ? tracker.remainingXlm() : null,
    operations: recipients.length,
    note: 'Dry run only — nothing signed, nothing sent.',
  };
}

/**
 * Send a (possibly split) tip in ONE Stellar transaction.
 * recipients: [{address, amount, label?}]
 * Optional tracker: checked before signing, recorded only after success.
 * Returns {hash, ledger, explorerUrl, total, recipients}.
 */
async function sendTip({ secret, recipients, memo = 'TipOrbit tip', policy, tracker } = {}) {
  const { total } = checkPolicy(recipients, policy);
  if (tracker) tracker.assertCanSpend(total);
  const source = StellarSdk.Keypair.fromSecret(secret);
  const srv = server();
  const account = await srv.loadAccount(source.publicKey());
  const fee = await srv.fetchBaseFee();
  let builder = new StellarSdk.TransactionBuilder(account, {
    fee: String(fee * recipients.length),
    networkPassphrase: StellarSdk.Networks.TESTNET,
  });
  for (const r of recipients) {
    builder = builder.addOperation(StellarSdk.Operation.payment({
      destination: r.address,
      asset: StellarSdk.Asset.native(),
      amount: Number(r.amount).toFixed(7),
    }));
  }
  const safeMemo = truncateMemo(memo);
  const tx = builder
    .addMemo(StellarSdk.Memo.text(safeMemo))
    .setTimeout(60)
    .build();
  tx.sign(source);
  const result = await srv.submitTransaction(tx);
  if (tracker) tracker.record(total);
  return {
    hash: result.hash,
    ledger: result.ledger,
    total,
    from: source.publicKey(),
    recipients,
    memo: safeMemo,
    explorerUrl: `https://stellar.expert/explorer/testnet/tx/${result.hash}`,
  };
}

/**
 * One-call agent SDK entry point — the whole product in one function:
 *   await tip({ secret, totalXlm: '12', memo: 'TipOrbit: great stream!',
 *               shares: [{address, percent: 70, label: 'video'}, ...],
 *               policy, tracker })
 */
async function tip({ secret, totalXlm, shares, memo, policy, tracker } = {}) {
  const plan = planTip({ totalXlm, shares, memo, policy, tracker });
  return sendTip({ secret, recipients: plan.recipients, memo: plan.memo, policy, tracker });
}

/** Verify a transaction on Horizon testnet by hash. */
async function verifyTx(hash) {
  if (!/^[0-9a-fA-F]{64}$/.test(String(hash || ''))) throw new Error('invalid transaction hash (expected 64 hex chars)');
  const tx = await server().transactions().transaction(hash).call();
  const ops = await server().operations().forTransaction(hash).call();
  return {
    hash: tx.hash,
    ledger: tx.ledger_attr ?? tx.ledger,
    successful: tx.successful,
    memo: tx.memo || null,
    createdAt: tx.created_at,
    payments: ops.records
      .filter((o) => o.type === 'payment')
      .map((o) => ({ from: o.from, to: o.to, amount: o.amount, asset: o.asset_type })),
    explorerUrl: `https://stellar.expert/explorer/testnet/tx/${tx.hash}`,
  };
}

module.exports = {
  createFundedWallet, getBalance, splitAmount, checkPolicy, createSpendTracker,
  planTip, sendTip, tip, verifyTx, truncateMemo, HORIZON_TESTNET,
};
