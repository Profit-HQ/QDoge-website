#!/usr/bin/env node
// Weekly update of lib/dividends/data.ts: adds every epoch that has finished since the file's
// EPOCH_TO, refreshes prices, and recomputes yields. Run by .github/workflows/update-dividends.yml
// (Wednesdays 12:30 and 13:30 UTC) and safe to run by hand:
//
//   node scripts/update-dividends.mjs              update the file in place
//   node scripts/update-dividends.mjs --dry-run    show what would change, write nothing
//   node scripts/update-dividends.mjs --selftest   offline check that the file round-trips exactly
//
// FINAL=true (the last scheduled run, and manual runs) accepts chain figures where the feed is
// missing a payout, instead of waiting for it. Without it, anything uncertain leaves the file alone.
//
// Sources
//   payouts   dividends.qubic.tools public feed (it reads the chain's event log)
//   chain     rpc.qubic.org: QTREAT token + QTREATSC (the feed misses some epochs), and a check
//             that no contract paid something the feed lacks
//   prices    api.quhub.app: 7-day volume-weighted average of QX trades

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyUpdate, parseProjects, readEpochTo, rerender } from './lib/dividends-data.mjs';
import * as chain from './lib/dividends-chain.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_FILE = path.join(ROOT, 'lib/dividends/data.ts');

const FEED = 'https://dividends.qubic.tools/api/v2/public';
const QUHUB = 'https://api.quhub.app/service/v1/qx';
const SITE = process.env.SITE_URL || 'https://qdogeonqubic.netlify.app';

const QDOGE_ISSUER = 'QDOGEEESKYPAICECHEAHOXPULEOADTKGEJHAVYPFKHLEWGXXZQUGIGMBUTZE';
/** QX issuers of the dividend-paying tokens. Contract shares are all issued by the zero identity. */
const TOKEN_ISSUERS = {
  QTREAT: QDOGE_ISSUER,
  QMINE: 'QMINEQQXYBEGBHNSUPOUYDIQKZPCBPQIIHUUZMCPLBPCCAIARVZBTYKGFCWM',
  QCAP: 'QCAPWMYRSHLBJHSTTZQVCIBARVOASKDENASAKNOBRGPFWWKRCUVUAXYEZVOG',
  QPAY: 'QPAYNOWSWZMGHFEAEVJXGZAVSHABAZDDBDIHTEBOPCOGHRGBCYCUZOHCVLXG',
};
const QTREAT_CONTRACT_INDEX = 30;

/** The feed has processed an epoch once at least this many of these regular payers show it. */
const SENTINELS = ['QCAP', 'QRAFFLE', 'MSVAULT', 'QBAY', 'QPAYHUB', 'QPAY'];
const SENTINELS_NEEDED = 3;
/** Contracts the chain check can't see (they pay without dividend-tagged transfers) or that need no check. */
const NO_CHAIN_CHECK = new Set(['QX', 'QSWAP', 'QRWA', 'QTF', 'QTREATSC']);
/** Feed assets that are deliberately not on the page. */
const IGNORED_FEED_ASSETS = new Set(['ML', 'WP']);
const PRICE_WINDOW_DAYS = 7;
const PRICE_STALE_DAYS = 60;

const args = new Set(process.argv.slice(2));
const FINAL = process.env.FINAL === 'true';
const warnings = [];
const notes = [];

const warn = (message) => {
  warnings.push(message);
  console.log(`::warning::${message}`);
};
const log = (message) => console.log(message);

async function getJson(url, tries = 3) {
  let lastError;
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60_000), headers: { 'User-Agent': 'qdoge-dividends-update' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (error) {
      lastError = new Error(`${url}: ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, 800 * (attempt + 1)));
    }
  }
  throw lastError;
}

function writeOutputs(values) {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  fs.appendFileSync(file, Object.entries(values).map(([k, v]) => `${k}=${v}\n`).join(''));
}

function writeSummary(lines) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) fs.appendFileSync(file, `${lines.join('\n')}\n`);
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
}

/* ---------------- prices ---------------- */

async function priceFor(project) {
  const isShare = project.kind === 'contract';
  const issuer = isShare ? chain.NULL_ISSUER : TOKEN_ISSUERS[project.name];
  const asset = project.name === 'QTREATSC' ? 'QTREAT' : project.name;
  if (!issuer) return { price: project.price, basis: 'kept (issuer unknown)' };

  const days = await getJson(`${QUHUB}/issuer/${issuer}/asset/${asset}/chart/average-price`);
  const traded = days.filter((d) => d.totalShares > 0 && d.totalAmount > 0);
  const now = Date.now();
  const recent = traded.filter((d) => new Date(d.time).getTime() >= now - PRICE_WINDOW_DAYS * 86_400_000);
  const round = (price) => (price >= 1000 ? Math.round(price) : Math.round(price * 100) / 100);

  if (recent.length) {
    const shares = recent.reduce((s, d) => s + d.totalShares, 0);
    const amount = recent.reduce((s, d) => s + d.totalAmount, 0);
    return { price: round(amount / shares), basis: `7d average, ${recent.reduce((s, d) => s + d.totalTrades, 0)} trades` };
  }
  const last = traded.at(-1);
  if (last && new Date(last.time).getTime() >= now - PRICE_STALE_DAYS * 86_400_000) {
    return { price: round(last.averagePrice), basis: `last trade ${last.time.slice(0, 10)}` };
  }
  return { price: project.price, basis: 'kept (no recent trade)' };
}

/* ---------------- main ---------------- */

async function main() {
  const src = fs.readFileSync(DATA_FILE, 'utf8');

  if (args.has('--selftest')) {
    const same = rerender(src) === src;
    console.log(same ? 'selftest ok: data.ts re-renders identically' : 'selftest FAILED: data.ts does not round-trip');
    process.exit(same ? 0 : 1);
  }
  if (rerender(src) !== src) throw new Error('data.ts does not round-trip through the updater; refusing to touch it');

  const projects = parseProjects(src);
  const lastEpoch = readEpochTo(src);
  const currentEpoch = await chain.fetchCurrentEpoch();
  const targets = [];
  for (let epoch = lastEpoch + 1; epoch < currentEpoch; epoch++) targets.push(epoch);
  log(`data.ts is at epoch ${lastEpoch}; the chain is in epoch ${currentEpoch}; to add: ${targets.join(', ') || 'nothing'}`);
  if (targets.length === 0) {
    writeOutputs({ changed: 'false', incomplete: 'false' });
    writeSummary(['**Dividends:** already up to date.']);
    return;
  }

  /* feed */
  const feedAssets = await getJson(`${FEED}/assets`);
  const feed = new Map(); // project name -> Map(epoch -> qu per share)
  const known = new Set(projects.map((p) => p.name));
  for (const asset of feedAssets) {
    if (asset.name === 'QTREAT') continue; // two assets share this name; both are measured on chain
    if (!known.has(asset.name)) {
      if (!IGNORED_FEED_ASSETS.has(asset.name) && asset.lastPaidEpoch >= lastEpoch) {
        warn(`The feed lists ${asset.name} (${asset.type}) paying up to epoch ${asset.lastPaidEpoch}, but it is not on the page. Not added.`);
      }
      continue;
    }
    const rows = await getJson(`${FEED}/assets/${asset.name}/dividends?includeEmpty=False`);
    feed.set(asset.name, new Map(rows.map((r) => [r.epoch, Number(r.dividendPerShareQU)])));
  }
  const sentinelCount = (epoch) => SENTINELS.filter((name) => feed.get(name)?.has(epoch)).length;

  /* chain: QTREAT token and QTREATSC */
  const first = targets[0];
  const last = targets.at(-1);
  const scId = await chain.contractIdentity(QTREAT_CONTRACT_INDEX);
  const tokenPerUnit = await chain.fetchTokenPerUnit({ contractId: scId, issuer: QDOGE_ISSUER, assetName: 'QTREAT', fromEpoch: first, toEpoch: last });
  const sharePerShare = await chain.fetchContractPerShare({ contractId: scId, assetName: 'QTREAT', fromEpoch: first, toEpoch: last });
  const feedQtreatToken = new Map(
    (await getJson(`${FEED}/assets/QTREAT/dividends?includeEmpty=False`)).map((r) => [r.epoch, Number(r.dividendPerShareQU)])
  );

  /* chain: contracts the feed may have missed */
  const guardCache = new Map();
  const guardFor = async (project) => {
    if (!guardCache.has(project.name)) {
      try {
        guardCache.set(
          project.name,
          await chain.fetchContractPerShare({
            contractId: await chain.contractIdentity(project.scIndex),
            assetName: project.name,
            fromEpoch: first,
            toEpoch: last,
          })
        );
      } catch (error) {
        // The check is a safety net; one contract the node can't answer for shouldn't stop the update.
        warn(`Could not cross-check ${project.name} against the chain (${error.message}); relying on the feed.`);
        guardCache.set(project.name, new Map());
      }
    }
    return guardCache.get(project.name);
  };

  /* values per epoch, plus anything that needs a decision */
  const values = Object.fromEntries(projects.map((p) => [p.name, []]));
  const problems = []; // { epoch, project, message, adopted }

  for (const epoch of targets) {
    for (const project of projects) {
      const previous = project.epochs.at(-1);
      const fed = feed.get(project.name)?.get(epoch);
      let value;

      if (project.name === 'QTREAT') {
        const measured = tokenPerUnit.get(epoch);
        if (measured.perToken !== null) {
          value = measured.perToken;
          const fromFeed = feedQtreatToken.get(epoch);
          if (fromFeed !== undefined && Math.abs(fromFeed - value) > 1) {
            warn(`QTREAT epoch ${epoch}: chain says ${value} per token, the feed says ${fromFeed}. Using the chain figure.`);
          }
        } else {
          value = 0;
          problems.push({ epoch, project: project.name, message: `no clear QTREAT payout on chain (${measured.agreeing} of ${measured.sampled} transfers agree)`, adopted: 0 });
        }
      } else if (project.name === 'QTREATSC') {
        const measured = sharePerShare.get(epoch);
        if (measured.ticks > 0) {
          value = measured.perShare;
        } else {
          value = 0;
          problems.push({ epoch, project: project.name, message: 'no QTREAT contract-share dividend seen on chain', adopted: 0 });
        }
      } else if (previous === null) {
        // Not tracked so far (no payouts ever recorded here). Start tracking only if the feed shows a payout.
        value = fed > 0 ? fed : null;
        if (fed > 0) warn(`${project.name} paid ${fed} per share in epoch ${epoch} and was not tracked before; it is now recorded.`);
      } else {
        value = fed ?? 0;
        const checkable = project.kind === 'contract' && project.scIndex !== null && !NO_CHAIN_CHECK.has(project.name);
        if (checkable && !(fed > 0)) {
          const onChain = (await guardFor(project)).get(epoch)?.perShare ?? 0;
          const recent = project.epochs.filter((v) => v > 0).slice(-8);
          const threshold = recent.length ? 0.3 * median(recent) : 0;
          if (onChain > threshold) {
            problems.push({ epoch, project: project.name, message: `the feed has no payout, but the chain shows ${onChain} per share`, adopted: onChain });
            value = onChain;
          }
        }
      }
      values[project.name].push(value);
    }
  }

  /* decide how many epochs are safe to add */
  const done = [];
  for (const epoch of targets) {
    if (sentinelCount(epoch) < SENTINELS_NEEDED) {
      notes.push(`Epoch ${epoch}: the feed has not processed it yet (${sentinelCount(epoch)} of ${SENTINELS.length} regular payers listed).`);
      break;
    }
    const open = problems.filter((p) => p.epoch === epoch);
    if (open.length && !FINAL) {
      for (const p of open) notes.push(`Epoch ${epoch}: ${p.project}: ${p.message}. Waiting for the final run.`);
      break;
    }
    for (const p of open) warn(`Epoch ${epoch}: ${p.project}: ${p.message}. Recorded ${p.adopted}.`);
    done.push(epoch);
  }
  for (const note of notes) log(note);

  const incomplete = done.length < targets.length;
  if (done.length === 0) {
    log('Nothing safe to add yet.');
    writeOutputs({ changed: 'false', incomplete: String(incomplete && FINAL) });
    writeSummary(['**Dividends:** nothing added.', ...notes.map((n) => `- ${n}`)]);
    return;
  }
  const newLast = done.at(-1);
  const keep = done.length;

  /* prices */
  const prices = {};
  const priceLines = [];
  let priceFailures = 0;
  const priceFailed = [];
  for (const project of projects) {
    try {
      const { price, basis } = await priceFor(project);
      prices[project.name] = price;
      if (price !== project.price) priceLines.push(`${project.name}: ${project.price} -> ${price} (${basis})`);
    } catch {
      priceFailures++;
      priceFailed.push(project.name);
      prices[project.name] = project.price;
    }
  }
  if (priceFailed.length && priceFailed.length <= projects.length / 2) {
    warn(`Price could not be fetched for ${priceFailed.join(', ')}; their previous prices are kept.`);
  }
  if (priceFailures > projects.length / 2) {
    if (!FINAL) {
      const note = 'quhub prices are unavailable. Waiting for the final run.';
      log(note);
      writeOutputs({ changed: 'false', incomplete: 'false' });
      writeSummary(['**Dividends:** nothing added.', `- ${note}`]);
      return;
    }
    // Last resort: publish the new payouts with last week's prices rather than nothing (yields shift only slightly).
    for (const project of projects) prices[project.name] = project.price;
    priceLines.length = 0;
    warn('quhub prices are unavailable; the new epochs are added but every price is unchanged from last time.');
  }

  /* circulating QTREAT supply, read from the site's own holders API */
  let supply;
  try {
    const holders = await getJson(`${SITE}/api/tokens/holders?asset=QTREAT`, 2);
    if (Number.isFinite(holders.circulating)) supply = { [newLast]: holders.circulating };
  } catch (error) {
    warn(`QTREAT circulating supply not recorded (${error.message}); the page falls back to the last known figure.`);
  }

  const newEpochs = Object.fromEntries(Object.entries(values).map(([name, list]) => [name, list.slice(0, keep)]));
  const today = new Date().toISOString().slice(0, 10);
  const updated = applyUpdate(src, { newEpochs, prices, lastEpoch: newLast, today, supply });

  /* report */
  const report = [`**Dividends:** added epochs ${done.join(', ')}.`, '', '| project | ' + done.map((e) => `e${e}`).join(' | ') + ' |', '|---|' + done.map(() => '---|').join('')];
  for (const project of projects) {
    const row = newEpochs[project.name];
    if (row.every((v) => v === null)) continue;
    report.push(`| ${project.name} | ${row.map((v) => (v === null ? '-' : v)).join(' | ')} |`);
  }
  if (priceLines.length) report.push('', 'Prices:', ...priceLines.map((l) => `- ${l}`));
  if (warnings.length) report.push('', 'Warnings:', ...warnings.map((w) => `- ${w}`));
  if (notes.length) report.push('', 'Not added yet:', ...notes.map((n) => `- ${n}`));
  console.log(report.join('\n'));
  writeSummary(report);

  if (args.has('--dry-run')) {
    log('--dry-run: nothing written.');
    writeOutputs({ changed: 'false', incomplete: String(incomplete && FINAL) });
    return;
  }
  fs.writeFileSync(DATA_FILE, updated);
  writeOutputs({ changed: 'true', last_epoch: String(newLast), incomplete: String(incomplete && FINAL), warned: String(warnings.length > 0) });
}

main().catch((error) => {
  console.error(error);
  writeSummary([`**Dividends update failed:** ${error.message}`]);
  process.exit(1);
});
