// Reads and rewrites lib/dividends/data.ts for scripts/update-dividends.mjs.
//
// The data file is hand-formatted TypeScript, so this works on its text: it finds each
// project block, appends epochs, and recomputes the aggregates with exactly the formulas
// (and rounding) the file has always used. `rerender()` must reproduce the current file
// byte for byte; the script's --selftest checks that before it trusts itself with a write.

const BLOCK = /  \{\n    name: '([^']+)',[\s\S]*?\n  \},/g;

/** Rounds like Python's round(): exact ties go to the even digit, everything else rounds normally. */
export function roundHalfEven(x, digits) {
  const factor = 10 ** digits;
  const scaled = x * factor;
  const floor = Math.floor(scaled);
  if (scaled - floor === 0.5) return (floor % 2 === 0 ? floor : floor + 1) / factor;
  return Number(x.toFixed(digits));
}

/** Formats a number the way the data file spells it (no exponent, no trailing zeros, null as null). */
export function fmt(value) {
  if (value === null || value === undefined) return 'null';
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
}

function toNumberOrNull(text) {
  return text === 'null' ? null : Number(text);
}

export function parseProjects(src) {
  const projects = [];
  for (const match of src.matchAll(BLOCK)) {
    const text = match[0];
    const field = (key) => {
      const found = text.match(new RegExp(`\\n    ${key}: ([^,\\n]+),`));
      if (!found) throw new Error(`data.ts: project ${match[1]} has no "${key}" field`);
      return found[1].trim();
    };
    const epochsMatch = text.match(/\n    epochs: \[([\s\S]*?)\],/);
    if (!epochsMatch) throw new Error(`data.ts: project ${match[1]} has no epochs array`);
    projects.push({
      name: match[1],
      text,
      kind: field('kind').replace(/'/g, ''),
      scIndex: toNumberOrNull(field('scIndex')),
      price: toNumberOrNull(field('price')),
      epochs: epochsMatch[1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map(toNumberOrNull),
    });
  }
  if (projects.length === 0) throw new Error('data.ts: no project blocks found');
  return projects;
}

export function aggregates(epochs, price) {
  const values = epochs.filter((v) => v !== null);
  const total = values.reduce((sum, v) => sum + v, 0);
  const avg = values.length ? total / values.length : 0;
  return {
    totalDividends: roundHalfEven(total, 2),
    avgWeekly: roundHalfEven(avg, 2),
    weeklyYieldPct: price ? roundHalfEven((avg / price) * 100, 4) : 0,
    annualYieldPct: price ? roundHalfEven((avg / price) * 100 * 52, 2) : 0,
    paybackWeeks: avg ? roundHalfEven(price / avg, 1) : null,
  };
}

function replaceOnce(text, pattern, replacement, label) {
  let hit = false;
  const out = text.replace(pattern, (...args) => {
    hit = true;
    return typeof replacement === 'function' ? replacement(...args) : replacement;
  });
  if (!hit) throw new Error(`data.ts: could not find ${label}`);
  return out;
}

/** Rewrites one project block with new epochs and price; aggregates are recomputed from the epochs. */
export function renderBlock(project, epochs, price, lastEpoch) {
  const agg = aggregates(epochs, price);
  let text = project.text;
  const fields = {
    weeklyYieldPct: agg.weeklyYieldPct,
    annualYieldPct: agg.annualYieldPct,
    paybackWeeks: agg.paybackWeeks,
    avgWeekly: agg.avgWeekly,
    totalDividends: agg.totalDividends,
    price,
  };
  for (const [key, value] of Object.entries(fields)) {
    text = replaceOnce(text, new RegExp(`(\\n    ${key}: )[^,\\n]+,`), (_, head) => `${head}${fmt(value)},`, `${project.name}.${key}`);
  }
  text = replaceOnce(text, /(\/\/ epochs 184\.\.)\d+/, (_, head) => `${head}${lastEpoch}`, `${project.name} epoch comment`);
  text = replaceOnce(
    text,
    /(\n    epochs: \[)[\s\S]*?\],/,
    (_, head) => `${head}${epochs.map(fmt).join(', ')}],`,
    `${project.name}.epochs`
  );
  return text;
}

export function readEpochTo(src) {
  const found = src.match(/export const EPOCH_TO = (\d+);/);
  if (!found) throw new Error('data.ts: no EPOCH_TO');
  return Number(found[1]);
}

/** Re-renders every block from its own parsed values. Must return `src` unchanged. */
export function rerender(src) {
  const lastEpoch = readEpochTo(src);
  let out = src;
  for (const project of parseProjects(src)) {
    out = out.replace(project.text, () => renderBlock(project, project.epochs, project.price, lastEpoch));
  }
  return out;
}

/**
 * Applies a weekly update: appends `newEpochs[name]` (array, in epoch order) to every project,
 * sets prices, moves EPOCH_TO, refreshes the dates in the header comment, and records the
 * circulating QTREAT supply when it is known.
 */
export function applyUpdate(src, { newEpochs, prices, lastEpoch, today, supply }) {
  let out = src;
  for (const project of parseProjects(src)) {
    const added = newEpochs[project.name];
    if (!added) throw new Error(`no values for project ${project.name}`);
    const epochs = [...project.epochs, ...added];
    const price = prices[project.name] ?? project.price;
    out = out.replace(project.text, () => renderBlock(project, epochs, price, lastEpoch));
  }
  out = replaceOnce(out, /export const EPOCH_TO = \d+;/, `export const EPOCH_TO = ${lastEpoch};`, 'EPOCH_TO');
  out = replaceOnce(
    out,
    /epochs 184-\d+ \(\d+ is the last complete epoch as of [\d-]+; \d+ is\n \* still in progress\)\./,
    `epochs 184-${lastEpoch} (${lastEpoch} is the last complete epoch as of ${today}; ${lastEpoch + 1} is\n * still in progress).`,
    'header epoch range'
  );
  out = replaceOnce(out, /refreshed [\d-]+(?:, previously [^;]*)?;/, `refreshed ${today};`, 'header price date');
  if (supply) {
    out = replaceOnce(
      out,
      /(export const QTREAT_SUPPLY_BY_EPOCH: Record<number, number> = \{\n[\s\S]*?)(\n\};)/,
      (_, body, close) => {
        const lines = body.split('\n');
        const known = new Set(lines.map((l) => Number(l.match(/^\s+(\d+):/)?.[1])));
        const extra = Object.entries(supply)
          .filter(([epoch]) => !known.has(Number(epoch)))
          .map(([epoch, circulating]) => `\n  ${epoch}: ${circulating},`)
          .join('');
        return `${body}${extra}${close}`;
      },
      'QTREAT_SUPPLY_BY_EPOCH'
    );
  }
  return out;
}
