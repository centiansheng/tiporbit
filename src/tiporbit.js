'use strict';
/**
 * TipOrbit core — AI-agent micro-tipping on Stellar testnet.
 * Classic payment operations via Horizon (no Soroban toolchain needed):
 * one transaction can carry several payment operations, so an agent can
 * split a single tip across multiple creators atomically.
 */
const StellarSdk = require('@stellar/stellar-sdk');

const HORIZON_TESTNET = 'https://horizon-testnet.stellar.org';
const FRIENDBOT = 'https://friendbot.stellar.org';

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
 * Split a total amount by percentage shares.
 * Rounding remainder goes to the first recipient so the sum is exact.
 * Amounts are XLM strings with up to 7 decimals (1 stroop = 0.0000001).
 */
function splitAmount(totalXlm, shares) {
  const totalStroops = Math.round(Number(totalXlm) * 1e7);
  if (!Number.isFinite(totalStroops) || totalStroops <= 0) throw new Error('total must be positive');
  const pctSum = shares.reduce((a, s) => a + s.percent, 0);
  if (Math.abs(pctSum - 100) > 1e-9) throw new Error(`shares must sum to 100%, got ${pctSum}`);
  let assigned = 0;
  const parts = shares.map((s, i) => {
    let stroops;
    if (i === shares.length - 1) stroops = totalStroops - assigned;
    else { stroops = Math.floor((totalStroops * s.percent) / 100); assigned += stroops; }
    return { ...s, amount: (stroops / 1e7).toFixed(7) };
  });
  return parts;
}

/**
 * Agent spending policy guardrails. An autonomous agent should never be
 * able to drain a wallet: every tip is checked against hard caps first.
 */
function checkPolicy(recipients, policy = {}) {
  const maxTotal = policy.maxTotalXlm ?? 50;
  const maxPerRecipient = policy.maxPerRecipientXlm ?? 25;
  const maxRecipients = policy.maxRecipients ?? 10;
  if (!Array.isArray(recipients) || recipients.length === 0) throw new Error('no recipients');
  if (recipients.length > maxRecipients) throw new Error(`too many recipients: ${recipients.length} > ${maxRecipients}`);
  let total = 0;
  for (const r of recipients) {
    if (!StellarSdk.StrKey.isValidEd25519PublicKey(r.address)) throw new Error(`invalid Stellar address: ${r.address}`);
    const amt = Number(r.amount);
    if (!Number.isFinite(amt) || amt <= 0) throw new Error(`invalid amount: ${r.amount}`);
    if (amt > maxPerRecipient) throw new Error(`amount ${amt} exceeds per-recipient cap ${maxPerRecipient} XLM`);
    total += amt;
  }
  if (total > maxTotal) throw new Error(`total ${total} exceeds policy cap ${maxTotal} XLM`);
  return { total: total.toFixed(7) };
}

/**
 * Send a (possibly split) tip in ONE Stellar transaction.
 * recipients: [{address, amount, label?}]
 * Returns {hash, ledger, explorerUrl, total, recipients}.
 */
async function sendTip({ secret, recipients, memo = 'TipOrbit tip', policy } = {}) {
  const { total } = checkPolicy(recipients, policy);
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
  const tx = builder
    .addMemo(StellarSdk.Memo.text(String(memo).slice(0, 28)))
    .setTimeout(60)
    .build();
  tx.sign(source);
  const result = await srv.submitTransaction(tx);
  return {
    hash: result.hash,
    ledger: result.ledger,
    total,
    from: source.publicKey(),
    recipients,
    memo: String(memo).slice(0, 28),
    explorerUrl: `https://stellar.expert/explorer/testnet/tx/${result.hash}`,
  };
}

/** Verify a transaction on Horizon testnet by hash. */
async function verifyTx(hash) {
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

module.exports = { createFundedWallet, getBalance, splitAmount, checkPolicy, sendTip, verifyTx, HORIZON_TESTNET };
