export type Totals = Record<string, string>;
export type EpochSummary = { rate?: string | null; epoch: number; totals: Totals; recipients: number; payouts: number };
export type HistoryStream = {
  id: string; name: string; holdingAsset: string; payoutAsset: string;
  from: number; to: number; totals: Totals; recipients: number; payouts: number;
  epochs: EpochSummary[];
  supply?: number;
};
export type NftRarity = { name: string; supply: number; boost: number; weeklyQdoge: string };
export type HistorySummary = {
  schemaVersion: number; dataVersion: string; nftRarities: NftRarity[];
  totals: Totals; recipients: number; payouts: number; excluded: string[];
  streams: HistoryStream[]; epochs: EpochSummary[];
};
export type WalletPayout = {
  id: string;
  stream: string; epoch: number; amount: string; balance: string | null;
  balanceMethod: 'recorded' | 'minimum-payout' | 'unavailable' | 'verified-shares' | 'nft-reward' | 'participation';
  rate?: string; transfers?: number;
  period?: string; tick?: string; time?: string; rarity?: string; boost?: number;
  rarityCounts?: Record<string, number>;
};
export type AddressPayout = WalletPayout & { wallet: string };
export type RankingEntry = { wallet: string; stream: string; amount: string; payouts: number };
export type RankedWallet = { wallet: string; amount: string; payouts: number; projects: RankingEntry[] };

export function compareHistoryAmounts(a: string, b: string): number {
  const [aw, af = ''] = a.split('.');
  const [bw, bf = ''] = b.split('.');
  const scale = Math.max(af.length, bf.length);
  const left = BigInt(aw + af.padEnd(scale, '0'));
  const right = BigInt(bw + bf.padEnd(scale, '0'));
  return left < right ? -1 : left > right ? 1 : 0;
}

export function rankWallets(entries: RankingEntry[], streams: HistoryStream[], project: string, asset: string): RankedWallet[] {
  const assets = new Map(streams.map(stream => [stream.id, stream.payoutAsset]));
  const groups = new Map<string, RankingEntry[]>();
  for (const entry of entries) {
    if ((project !== 'all' && entry.stream !== project) || assets.get(entry.stream) !== asset) continue;
    const rows = groups.get(entry.wallet) ?? [];
    rows.push(entry);
    groups.set(entry.wallet, rows);
  }
  return [...groups].map(([wallet, projects]) => ({ wallet, projects,
    amount: sumHistoryAmounts(projects.map(row => row.amount)), payouts: projects.reduce((sum, row) => sum + row.payouts, 0),
  })).sort((a, b) => compareHistoryAmounts(b.amount, a.amount) || a.wallet.localeCompare(b.wallet));
}

export function groupEpochPayouts(entries: AddressPayout[]): AddressPayout[] {
  const wallets = new Map<string, WalletPayout[]>();
  for (const entry of entries) {
    const rows = wallets.get(entry.wallet) ?? [];
    rows.push(entry);
    wallets.set(entry.wallet, rows);
  }
  return [...wallets].flatMap(([wallet, rows]) => groupNftPayouts(rows).map(row => ({ ...row, wallet })));
}

export function groupNftPayouts(rows: WalletPayout[]): WalletPayout[] {
  const grouped = new Map<number, WalletPayout[]>();
  const result = rows.filter(row => {
    if (row.stream !== 'nft-airdrops') return true;
    const entries = grouped.get(row.epoch) ?? [];
    entries.push(row);
    grouped.set(row.epoch, entries);
    return false;
  });
  for (const [epoch, entries] of grouped) {
    const rarityCounts: Record<string, number> = {};
    for (const entry of entries) {
      if (entry.rarity) rarityCounts[entry.rarity] = (rarityCounts[entry.rarity] ?? 0) + 1;
    }
    result.push({ ...entries[0], id: `nft-airdrops-${epoch}`, amount: sumHistoryAmounts(entries.map(entry => entry.amount)),
      balance: String(entries.length), rarity: undefined, boost: undefined, rarityCounts });
  }
  return result.sort((a, b) => b.epoch - a.epoch || a.stream.localeCompare(b.stream));
}

export function formatHistoryAmount(value: string | number) {
  return Number(value).toLocaleString('en-US', { maximumFractionDigits: 8 });
}

// Decimal-string addition avoids losing source precision in cumulative totals.
export function sumHistoryAmounts(values: string[]): string {
  const scale = Math.max(0, ...values.map(value => value.split('.')[1]?.length ?? 0));
  let total = BigInt(0);
  for (const value of values) {
    const [whole, fraction = ''] = value.split('.');
    total += BigInt(whole + fraction.padEnd(scale, '0'));
  }
  const digits = total.toString().padStart(scale + 1, '0');
  return scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits;
}
