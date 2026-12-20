'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { DividendsNavigation } from '@/components/dividends-navigation';
import { compareHistoryAmounts, formatHistoryAmount as amount, groupEpochPayouts, rankWallets, sumHistoryAmounts, type AddressPayout, type HistorySummary, type RankingEntry } from '@/lib/dividends/history';

const panel = 'rounded-2xl border border-border bg-surface/60 p-5 sm:p-6';
const control = 'mt-2 w-full rounded-xl border border-border bg-background px-4 py-3 text-foreground focus:outline-none focus:ring-2 focus:ring-cyan-400';

function WalletLink({ wallet }: { wallet: string }) {
  return <Link href={`/dividends/wallet?address=${wallet}`} className='block max-w-sm break-all font-mono text-xs leading-relaxed text-cyan-300 hover:underline'>{wallet}</Link>;
}

function downloadCsv(name: string, rows: (string | number)[][]) {
  const text = rows.map(row => row.map(value => `"${String(value).replaceAll('"', '""')}"`).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a'); link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function ExplorerContent({ mode, data, initialEpoch, initialProject }: {
  mode: 'epoch' | 'leaderboard'; data: HistorySummary; initialEpoch?: number; initialProject?: string;
}) {
  const [epoch, setEpoch] = useState(data.epochs.some(row => row.epoch === initialEpoch) ? initialEpoch! : data.epochs.at(-1)!.epoch);
  const [project, setProject] = useState(data.streams.some(row => row.id === initialProject) ? initialProject! : 'all');
  const [assetFilter, setAssetFilter] = useState(mode === 'epoch' ? 'all' : 'QUBIC');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; entries: AddressPayout[] | RankingEntry[] } | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const stream = data.streams.find(row => row.id === project);
  const asset = stream?.payoutAsset ?? assetFilter;
  const file = mode === 'epoch' ? `epochs/${epoch}.json` : 'leaderboard.json';
  const key = `${file}?v=${data.dataVersion}`;
  const current = loaded?.key === key ? loaded.entries : null;
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/data/profit-hq/${key}`, { signal: controller.signal }).then(response => {
      if (!response.ok) throw new Error('Unable to load payouts. Please try again.');
      return response.json();
    }).then(entries => { if (!controller.signal.aborted) { setLoaded({ key, entries }); setError(''); } })
      .catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Unable to load payouts.'); });
    return () => controller.abort();
  }, [key, attempt]);

  const streams = useMemo(() => new Map(data.streams.map(item => [item.id, item])), [data.streams]);
  const payouts = useMemo(() => mode !== 'epoch' || !current ? [] : groupEpochPayouts(current as AddressPayout[])
    .filter(row => (project === 'all' || row.stream === project) && (asset === 'all' || streams.get(row.stream)?.payoutAsset === asset))
    .sort((a, b) => {
      const aa = streams.get(a.stream)!.payoutAsset, ba = streams.get(b.stream)!.payoutAsset;
      return (aa === ba ? 0 : aa === 'QUBIC' ? -1 : ba === 'QUBIC' ? 1 : aa.localeCompare(ba)) || compareHistoryAmounts(b.amount, a.amount) || a.wallet.localeCompare(b.wallet) || a.id.localeCompare(b.id);
    }), [mode, current, project, asset, streams]);
  const ranking = useMemo(() => mode !== 'leaderboard' || !current ? [] : rankWallets(current as RankingEntry[], data.streams, project, asset), [mode, current, data.streams, project, asset]);
  const search = query.trim().toUpperCase();
  const filteredPayouts = payouts.filter(row => row.wallet.includes(search));
  const filteredRanking = ranking.map((row, index) => ({ ...row, rank: index + 1 })).filter(row => row.wallet.includes(search));
  const count = mode === 'epoch' ? filteredPayouts.length : filteredRanking.length;
  const pageSize = 25;
  const totals: Record<string, string[]> = {};
  if (mode === 'epoch') for (const row of filteredPayouts) (totals[streams.get(row.stream)!.payoutAsset] ??= []).push(row.amount);
  else totals[asset] = filteredRanking.map(row => row.amount);
  const change = () => setPage(0);
  const exportRows = () => {
    const rows: (string | number)[][] = mode === 'epoch'
      ? [['wallet', 'epoch', 'project', 'amount', 'asset', 'balance', 'base_rate', 'transfers', 'rarity'], ...filteredPayouts.map(row => [row.wallet, row.epoch || 'Extra', streams.get(row.stream)!.name, row.amount, streams.get(row.stream)!.payoutAsset, row.balance ?? '', row.rate ?? '', row.transfers ?? (row.rarityCounts ? Number(row.balance) : 1), Object.entries(row.rarityCounts ?? {}).map(([rarity, n]) => `${n} ${rarity}`).join('; ')])]
      : [['rank', 'wallet', 'total', 'asset', 'payouts', 'projects'], ...filteredRanking.map(row => [row.rank, row.wallet, row.amount, asset, row.payouts, row.projects.map(item => `${streams.get(item.stream)!.name}: ${item.amount}`).join('; ')])];
    downloadCsv(`profit-hq-${mode === 'epoch' ? `epoch-${epoch}` : 'leaderboard'}-${project}.csv`, rows);
  };
  return <div className='space-y-6'>
    <div className={`${panel} grid gap-4 sm:grid-cols-2 lg:grid-cols-4`}>
      {mode === 'epoch' && <label className='text-sm text-muted-text'>Epoch<select className={control} value={epoch} onChange={event => { setEpoch(Number(event.target.value)); setError(''); change(); }}>{[...data.epochs].reverse().map(row => <option key={row.epoch} value={row.epoch}>{row.epoch || 'Extra'}</option>)}</select></label>}
      <label className='text-sm text-muted-text'>Project / token<select className={control} value={project} onChange={event => { setProject(event.target.value); change(); }}><option value='all'>All projects</option>{data.streams.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
      <label className='text-sm text-muted-text'>Payout currency<select className={control} value={asset} disabled={Boolean(stream)} onChange={event => { setAssetFilter(event.target.value); change(); }}>{mode === 'epoch' && <option value='all'>All currencies (separate)</option>}{Object.keys(data.totals).sort((a, b) => a === 'QUBIC' ? -1 : b === 'QUBIC' ? 1 : a.localeCompare(b)).map(value => <option key={value} value={value}>{value}</option>)}</select></label>
      <label className='text-sm text-muted-text'>Find wallet<input className={`${control} font-mono`} value={query} onChange={event => { setQuery(event.target.value); change(); }} placeholder='Address or part of address' spellCheck={false} /></label>
    </div>
    {mode === 'epoch' && <Link className='inline-block text-sm text-cyan-300 underline' href={`/dividends/leaderboard?project=${project}`}>View all-time leaderboard{stream ? ` · ${stream.name}` : ''}</Link>}
    {error ? <div role='alert' className={panel}>{error} <button className='text-cyan-300 underline' onClick={() => { setError(''); setAttempt(value => value + 1); }}>Retry</button></div> : !current ? <p role='status' className='py-8 text-cyan-300'>Loading payouts…</p> : <>
      <div className='grid gap-4 sm:grid-cols-3'>{Object.entries(totals).map(([currency, values]) => <div key={currency} className={panel}><p className='text-sm text-muted-text'>Total · {currency}</p><p className='mt-3 break-words font-mono text-2xl'>{amount(sumHistoryAmounts(values))} <span className='text-sm text-cyan-300'>{currency}</span></p></div>)}<div className={panel}><p className='text-sm text-muted-text'>Wallets</p><p className='mt-3 font-mono text-2xl'>{mode === 'epoch' ? new Set(filteredPayouts.map(row => row.wallet)).size : count}</p></div></div>
      <section className={`${panel} overflow-hidden`}>
        <div className='mb-4 flex flex-wrap items-center justify-between gap-3'><h2 className='font-mono text-lg font-bold'>{mode === 'epoch' ? (epoch ? `Epoch ${epoch} payouts` : 'Extra payouts (epoch unknown)') : `${stream?.name ?? 'All projects'} · ${asset} leaderboard`}</h2><button disabled={!count} onClick={exportRows} className='rounded-lg border border-border px-3 py-2 text-sm text-cyan-300 disabled:opacity-40'>Export filtered CSV</button></div>
        <p className='mb-4 text-sm text-muted-text'>Largest payouts first.{asset === 'all' ? ' Currencies are listed separately, with QUBIC first.' : ''} {mode === 'leaderboard' ? 'All-time totals per wallet. Select a wallet to open its history.' : 'NFT rewards are combined per wallet and epoch.'}</p>
        {!count ? <p className='py-8 text-muted-text'>No payouts match these filters.</p> : <div className='overflow-x-auto'><table className='w-full text-left text-sm'>
          <thead className='text-muted-text'><tr>{mode === 'leaderboard' && <th className='p-3'>Rank</th>}<th className='p-3'>Wallet</th><th className='p-3'>{mode === 'epoch' ? 'Project' : 'Projects'}</th><th className='p-3 text-right'>Paid</th><th className='p-3'>{mode === 'epoch' ? 'Eligible holdings' : 'Payout records'}</th></tr></thead>
          <tbody>{mode === 'epoch' ? filteredPayouts.slice(page * pageSize, (page + 1) * pageSize).map(row => <tr key={`${row.wallet}-${row.id}`} className='border-t border-border align-top'><td className='min-w-60 p-3'><WalletLink wallet={row.wallet} /></td><td className='p-3'>{streams.get(row.stream)!.name}</td><td className='p-3 text-right font-mono whitespace-nowrap'>{amount(row.amount)} <span className='text-cyan-300'>{streams.get(row.stream)!.payoutAsset}</span></td><td className='p-3'><p>{row.balance === null ? 'Unavailable' : `${row.balanceMethod === 'minimum-payout' ? '≈ ' : ''}${amount(row.balance)} ${streams.get(row.stream)!.holdingAsset}`}</p>{row.rate != null && <p className='mt-1 text-xs text-muted-text'>Base rate {amount(row.rate)} {streams.get(row.stream)!.payoutAsset} / {row.stream.startsWith('qraffle-dao-') ? 'participant' : 'share'}</p>}{row.transfers && row.transfers > 1 && <p className='text-xs text-muted-text'>{row.transfers} transfers</p>}{row.rarityCounts && <p className='mt-1 text-xs text-muted-text'>{Object.entries(row.rarityCounts).map(([rarity, n]) => `${n} ${rarity}`).join(' · ')}</p>}</td></tr>)
            : filteredRanking.slice(page * pageSize, (page + 1) * pageSize).map(row => <tr key={row.wallet} className='border-t border-border align-top'><td className='p-3 font-mono text-cyan-300'>#{row.rank}</td><td className='min-w-60 p-3'><WalletLink wallet={row.wallet} /></td><td className='p-3'><details><summary className='cursor-pointer text-cyan-300'>{row.projects.length} {row.projects.length === 1 ? 'project' : 'projects'}</summary><div className='mt-2 space-y-2'>{[...row.projects].sort((a, b) => compareHistoryAmounts(b.amount, a.amount)).map(item => <p key={item.stream} className='text-xs'>{streams.get(item.stream)!.name}: {amount(item.amount)} {asset}</p>)}</div></details></td><td className='p-3 text-right font-mono whitespace-nowrap'>{amount(row.amount)} <span className='text-cyan-300'>{asset}</span></td><td className='p-3'>{row.payouts}</td></tr>)}</tbody>
        </table></div>}
        {count > pageSize && <div className='mt-5 flex items-center justify-between gap-3 text-sm'><button className='rounded-lg border border-border px-4 py-2 disabled:opacity-40' disabled={page === 0} onClick={() => setPage(value => value - 1)}>Previous</button><span>{page + 1} / {Math.ceil(count / pageSize)}</span><button className='rounded-lg border border-border px-4 py-2 disabled:opacity-40' disabled={(page + 1) * pageSize >= count} onClick={() => setPage(value => value + 1)}>Next</button></div>}
      </section>
    </>}
  </div>;
}

export function DividendExplorer({ mode, initialEpoch, initialProject }: { mode: 'epoch' | 'leaderboard'; initialEpoch?: number; initialProject?: string }) {
  const [data, setData] = useState<HistorySummary | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/data/profit-hq/summary.json', { signal: controller.signal, cache: 'no-cache' }).then(response => {
      if (!response.ok) throw new Error('Unable to load history'); return response.json();
    }).then(value => { if (!controller.signal.aborted) setData(value); }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [attempt]);
  return <div className='min-h-screen bg-background'><div className='mx-auto max-w-7xl px-4 pt-28 pb-16 sm:px-6 lg:px-8 md:pt-32'>
    <DividendsNavigation />
    <p className='mb-3 font-mono text-sm uppercase tracking-widest text-cyan-300'>Profit HQ · Dividends</p>
    <h1 className='mb-4 font-mono text-3xl font-bold sm:text-5xl'>{mode === 'epoch' ? 'Every payout. Every wallet.' : 'Dividend leaderboard'}</h1>
    <p className='mb-8 text-muted-text'>{mode === 'epoch' ? 'Explore payouts by epoch and project.' : 'See which wallets have received the most, across projects or for a single token.'} Each payout currency is ranked separately.</p>
    {error ? <div role='alert' className={panel}>Unable to load history. <button className='text-cyan-300 underline' onClick={() => { setError(false); setAttempt(value => value + 1); }}>Retry</button></div> : data ? <ExplorerContent key={`${initialEpoch}-${initialProject}`} mode={mode} data={data} initialEpoch={initialEpoch} initialProject={initialProject} /> : <p role='status'>Loading history…</p>}
  </div></div>;
}
