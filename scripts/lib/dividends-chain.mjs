// On-chain readers for scripts/update-dividends.mjs (rpc.qubic.org only, no third party).
//
// Two things are measured from the chain's event log because the dividends.qubic.tools feed
// does not reliably carry them:
//   - the QTREAT token payout (the QTREAT contract pays each holder a plain qu transfer), and
//   - the QTREAT contract's own shares (dividend-tagged transfers, event category 7).
// A third helper checks contracts for a payout the feed has missed.
//
// Method for contract shares: a contract pays shareholders with distributeDividends(), and the
// node tags each resulting transfer with category 7. Every holder gets `perShare * shares`, so for
// a handful of the smallest holders we divide what they received by their share count and keep
// the amount most of them agree on at each tick. The epoch's per-share figure is the sum over ticks.

import { QubicHelper } from '@qubic-lib/qubic-ts-library/dist/qubicHelper.js';

const RPC = process.env.QUBIC_RPC || 'https://rpc.qubic.org';
/** QX lists contract-issued shares under the zero identity. */
export const NULL_ISSUER = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFXIB';
const DIVIDEND_CATEGORY = '7';
const PAGE_SIZE = 100;
const MAX_PAGES = 400;

const helper = new QubicHelper();

async function request(path, init, retries = 4) {
  let lastError;
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const res = await fetch(`${RPC}${path}`, { ...init, signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
      return await res.json();
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
  throw lastError;
}

const getJson = (path) => request(path);
const postJson = (path, body) =>
  request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    })
  );
  return out;
}

/** A smart contract's identity: its index is the first byte of the public key, the rest zeros. */
export async function contractIdentity(index) {
  const publicKey = new Uint8Array(32);
  publicKey[0] = index;
  return helper.getIdentity(publicKey);
}

export async function fetchCurrentEpoch() {
  const res = await getJson('/live/v1/tick-info');
  const epoch = res?.tickInfo?.epoch;
  if (typeof epoch !== 'number') throw new Error('tick-info returned no epoch');
  return epoch;
}

/** Holders of an asset, smallest first. Identities that are smart contracts are left out. */
export async function fetchHolders(issuer, assetName) {
  const data = await getJson(`/v1/assets/ownerships?issuerIdentity=${issuer}&assetName=${assetName}`);
  const byOwner = new Map();
  for (const asset of data.assets ?? []) {
    const units = Number(asset.data.numberOfUnits);
    if (units > 0) byOwner.set(asset.data.ownerIdentity, (byOwner.get(asset.data.ownerIdentity) ?? 0) + units);
  }
  return [...byOwner.entries()]
    .map(([identity, units]) => ({ identity, units }))
    .filter((h) => !/^[A-Z]{1,3}A{40,}/.test(h.identity))
    .sort((a, b) => a.units - b.units || a.identity.localeCompare(b.identity));
}

/** Qu transfers from `source` to `destination`, newest first, back to `fromEpoch`. */
async function fetchTransfers({ source, destination, categories, fromEpoch }) {
  const out = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const filters = { source, destination };
    if (categories) filters.categories = categories;
    const res = await postJson('/query/v1/getEventLogs', {
      filters,
      pagination: { offset: page * PAGE_SIZE, size: PAGE_SIZE },
    });
    const logs = res.eventLogs ?? [];
    for (const log of logs) if (log.quTransfer && log.epoch >= fromEpoch) out.push(log);
    const oldest = logs.length ? Math.min(...logs.map((l) => l.epoch)) : 0;
    if (logs.length < PAGE_SIZE || oldest < fromEpoch) break;
  }
  return out;
}

/**
 * qu per share for each epoch fromEpoch..toEpoch of a contract's shares.
 * Returns Map(epoch -> { perShare, ticks }); `ticks` is how many dividend ticks were agreed on
 * (0 means no payout was seen).
 */
export async function fetchContractPerShare({ contractId, assetName, fromEpoch, toEpoch, sample = 9 }) {
  const holders = (await fetchHolders(NULL_ISSUER, assetName)).slice(0, sample);
  if (holders.length === 0) throw new Error(`no holders found for ${assetName}`);

  const perHolder = await mapLimit(holders, 3, async (holder) => {
    const ticks = new Map();
    for (const log of await fetchTransfers({
      source: contractId,
      destination: holder.identity,
      categories: DIVIDEND_CATEGORY,
      fromEpoch,
    })) {
      if (log.epoch > toEpoch) continue;
      const entry = ticks.get(log.tickNumber) ?? { epoch: log.epoch, total: 0 };
      entry.total += Number(log.quTransfer.amount);
      ticks.set(log.tickNumber, entry);
    }
    return { units: holder.units, ticks };
  });

  const allTicks = new Set(perHolder.flatMap((h) => [...h.ticks.keys()]));
  const byEpoch = new Map();
  for (let epoch = fromEpoch; epoch <= toEpoch; epoch++) byEpoch.set(epoch, { perShare: 0, ticks: 0 });

  for (const tick of allTicks) {
    const votes = new Map();
    let epoch = 0;
    let voters = 0;
    for (const holder of perHolder) {
      const entry = holder.ticks.get(tick);
      if (!entry) continue;
      epoch = entry.epoch;
      voters++;
      if (entry.total % holder.units !== 0) continue; // not a clean multiple of their shares
      const perShare = entry.total / holder.units;
      votes.set(perShare, (votes.get(perShare) ?? 0) + 1);
    }
    const top = [...votes.entries()].sort((a, b) => b[1] - a[1])[0];
    // A real distribution reaches every shareholder: at least two holders must agree, and a clear majority.
    if (top && top[1] >= Math.min(2, holders.length) && top[1] / voters >= 0.6) {
      const acc = byEpoch.get(epoch);
      if (acc) {
        acc.perShare += top[0];
        acc.ticks++;
      }
    }
  }
  return byEpoch;
}

/**
 * qu per token for each epoch of a token the contract pays out as plain qu transfers (QTREAT).
 * Uses holders with 5..60 tokens (ordinary wallets, large enough that rounding is invisible).
 * Everyone who held the same number of tokens all week got the same amount per token, so the
 * real payout shows up as a tight cluster of identical ratios; holders who traded mid-week or
 * also own contract shares scatter. The cluster must have at least 5 members, make up at least
 * 40% of the transfers seen, and be twice the size of any rival cluster.
 * Returns Map(epoch -> { perToken, agreeing, sampled }); perToken is null when no cluster qualifies.
 */
export async function fetchTokenPerUnit({ contractId, issuer, assetName, fromEpoch, toEpoch, sample = 20 }) {
  const holders = (await fetchHolders(issuer, assetName)).filter((h) => h.units >= 5 && h.units <= 60);
  const step = Math.max(1, Math.floor(holders.length / sample));
  const picked = holders.filter((_, i) => i % step === 0).slice(0, sample);
  if (picked.length === 0) throw new Error(`no suitable ${assetName} holders found`);

  const perHolder = await mapLimit(picked, 3, async (holder) => {
    const logs = await fetchTransfers({ source: contractId, destination: holder.identity, fromEpoch });
    // Plain transfers only: a holder who also owns contract shares gets category-7 dividends in the same tick.
    return logs
      .filter((l) => !(l.categories ?? []).includes(7))
      .map((l) => ({ epoch: l.epoch, perToken: Number(l.quTransfer.amount) / holder.units }));
  });

  const TOLERANCE = 0.6;
  const results = new Map();
  for (let epoch = fromEpoch; epoch <= toEpoch; epoch++) {
    const ratios = perHolder
      .flat()
      .filter((c) => c.epoch === epoch && c.perToken >= 1000)
      .map((c) => c.perToken)
      .sort((a, b) => a - b);
    const around = (center) => ratios.filter((r) => Math.abs(r - center) <= TOLERANCE);
    let best = [];
    for (const center of ratios) {
      const members = around(center);
      if (members.length > best.length) best = members;
    }
    const centerOfBest = best.length ? best[Math.floor(best.length / 2)] : 0;
    let rival = 0;
    for (const center of ratios) {
      if (Math.abs(center - centerOfBest) <= 2 * TOLERANCE) continue;
      rival = Math.max(rival, around(center).length);
    }
    const qualifies = best.length >= 5 && best.length / ratios.length >= 0.4 && best.length >= 2 * rival;
    results.set(epoch, {
      perToken: qualifies ? Math.round(centerOfBest) : null,
      agreeing: best.length,
      sampled: ratios.length,
    });
  }
  return results;
}
