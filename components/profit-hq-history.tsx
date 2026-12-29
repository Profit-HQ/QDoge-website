'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ChevronDown, Download, Search } from 'lucide-react';
import { DividendsNavigation } from '@/components/dividends-navigation';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { formatHistoryAmount as amount, sumHistoryAmounts, groupNftPayouts, type HistorySummary, type WalletPayout, type HistoryStream } from '@/lib/dividends/history';

const panel = 'rounded-2xl border border-border bg-surface/60 p-5 sm:p-6';
const control = 'w-full rounded-xl border border-border bg-background px-4 py-3 text-foreground focus:outline-none focus:ring-2 focus:ring-cyan-400';

function Metric({ label, children }: { label: string; children: ReactNode }) {
  return <div className={panel}><p className='mb-3 text-sm text-muted-text'>{label}</p><div className='font-mono text-2xl font-bold text-foreground break-words'>{children}</div></div>;
}

const rarityColors: Record<string, string> = {
  Legendary: 'text-amber-300', Epic: 'text-purple-300', Rare: 'text-blue-300', Uncommon: 'text-emerald-300', Common: 'text-muted-text',
};

function RarityTable({ data }: { data: HistorySummary }) {
  return <section className={panel}>
    <h2 className='text-lg font-mono font-bold'>QDOGE NFT rewards</h2>
    <p className='mt-2 text-sm text-muted-text'>200 NFTs in the collection. Each NFT earns a weekly QDOGE reward based on its rarity. A wallet can hold multiple NFTs.</p>
    <div className='mt-4 overflow-x-auto'><table className='w-full text-left text-sm'>
      <thead className='text-muted-text'><tr><th className='p-3'>Rarity</th><th className='p-3 text-right'>Supply</th><th className='p-3 text-right'>Boost</th><th className='p-3 text-right'>Weekly QDOGE / NFT</th></tr></thead>
      <tbody>{data.nftRarities.map(rarity => <tr key={rarity.name} className='border-t border-border'><td className={`p-3 font-semibold ${rarityColors[rarity.name]}`}>{rarity.name}</td><td className='p-3 text-right'>{rarity.supply}</td><td className='p-3 text-right'>{rarity.boost}×</td><td className='p-3 text-right font-mono'>{amount(rarity.weeklyQdoge)}</td></tr>)}</tbody>
    </table></div>
  </section>;
}

function payoutDetails(row: WalletPayout) {
  if (row.rarityCounts) return Object.entries(row.rarityCounts).map(([rarity, count]) => `${count} ${rarity}`).join(' · ');
  if (row.stream.startsWith('qraffle-')) {
    const unit = row.stream.startsWith('qraffle-dao-') ? 'participant' : 'share';
    return [row.rate != null && `Base: ${amount(row.rate)} per ${unit}`, row.transfers && row.transfers > 1 && `${row.transfers} transfers`].filter(Boolean).join(' \u00b7 ') || '\u2014';
  }
  if (row.stream === 'qpump') return '676 total shares';
  return row.period?.replace(/^WEEK \d+ /, '') ?? row.time ?? '—';
}

function StreamSelect({ streams, value, onChange }: { streams: HistoryStream[]; value: string; onChange: (value: string) => void }) {
  return <label className='block text-sm text-muted-text'>Project / distribution
    <div className='relative mt-2'><select className={`${control} appearance-none pr-10`} value={value} onChange={event => onChange(event.target.value)}>
      <option value='all'>All projects</option>{streams.map(stream => <option key={stream.id} value={stream.id}>{stream.name}</option>)}
    </select><ChevronDown aria-hidden className='pointer-events-none absolute right-3 top-4 h-4 w-4' /></div>
  </label>;
}

function Overview({ data }: { data: HistorySummary }) {
  const [showRaffleTokens, setShowRaffleTokens] = useState(false);
  const isRaffleToken = (item: HistoryStream) => item.id.startsWith('qraffle-') && item.payoutAsset !== 'QUBIC';
  const raffleTokens = data.streams.filter(isRaffleToken);
  function projectCard(item: HistoryStream) {
    return <button key={item.id} onClick={() => setSelected(item.id)} className='rounded-xl border border-border p-4 text-left transition-colors hover:border-cyan-400/50 focus-visible:outline-2 focus-visible:outline-cyan-400'>
      <div className='font-mono font-bold text-cyan-300'>{item.name}</div>
      <div className='mt-2 text-lg tabular-nums'>{amount(item.totals[item.payoutAsset])} <span className='text-sm text-muted-text'>{item.payoutAsset}</span></div>
      <p className='mt-2 text-sm text-muted-text'>{item.recipients} recipients · epochs {item.from}–{item.to}</p>
    </button>;
  }
  const router = useRouter();
  const [selected, setSelected] = useState('all');
  const stream = data.streams.find(item => item.id === selected);
  const stats = stream ?? data;
  const epochs = [...stats.epochs].sort((a, b) => b.epoch - a.epoch);
  const currency = stream?.payoutAsset ?? 'QUBIC';
  const chart = [...epochs].filter(row => row.epoch > 0).reverse().map(row => ({ epoch: row.epoch, payout: Number(row.totals[currency] ?? 0) }));
  return <div className='space-y-6'>
    <div className='max-w-md'><StreamSelect streams={data.streams} value={selected} onChange={setSelected} /></div>
    <div className='grid gap-4 sm:grid-cols-2 lg:grid-cols-4'>
      {Object.entries(stats.totals).sort(([a], [b]) => a === 'QUBIC' ? -1 : b === 'QUBIC' ? 1 : a.localeCompare(b)).map(([asset, value]) => <Metric key={asset} label={`Total distributed · ${asset}`}>{amount(value)} <span className='text-sm text-cyan-300'>{asset}</span></Metric>)}
      <Metric label='Unique recipients'>{stats.recipients.toLocaleString('en-US')}</Metric>
      <Metric label='Payout records'>{stats.payouts.toLocaleString('en-US')}</Metric>
      {stream?.supply && <Metric label={stream.supply === 676 ? 'Total shares' : 'NFT collection supply'}>{stream.supply}</Metric>}
    </div>
    {(selected === 'all' || selected === 'nft-airdrops') && <RarityTable data={data} />}
    <section className={panel}>
      <h2 className='text-lg font-mono font-bold'>Distributions by epoch</h2>
      <p className='mt-2 text-sm text-muted-text'>{currency} only · epochs {epochs.filter(row => row.epoch).at(-1)?.epoch}–{epochs[0]?.epoch}</p>
      <div className='mt-6 h-72' role='img' aria-label={`${currency} distributions by epoch; values are available in the table below`}>
        <ResponsiveContainer width='100%' height='100%'><BarChart data={chart} margin={{ left: 8, right: 12, bottom: 8 }}>
          <CartesianGrid stroke='rgba(34,211,238,0.1)' vertical={false} />
          <XAxis dataKey='epoch' tick={{ fill: '#9ca3af', fontSize: 12 }} />
          <YAxis tick={{ fill: '#9ca3af', fontSize: 12 }} tickFormatter={value => Intl.NumberFormat('en', { notation: 'compact' }).format(value)} />
          <Tooltip contentStyle={{ background: '#10151d', border: '1px solid #155e75', borderRadius: 12, color: '#e5e7eb' }} formatter={value => [`${amount(String(value))} ${currency}`, 'Distributed']} labelFormatter={value => `Epoch ${value}`} />
          <Bar dataKey='payout' fill='#22d3ee' radius={[4, 4, 0, 0]} cursor='pointer' onClick={entry => {
            const point = entry as unknown as { epoch?: number; payload?: { epoch?: number } };
            const epoch = point.epoch ?? point.payload?.epoch;
            if (epoch) router.push(`/dividends/payouts?epoch=${epoch}&project=${selected}`);
          }} />
        </BarChart></ResponsiveContainer>
      </div>
    </section>
    {selected === 'all' && <section className={panel}>
      <h2 className='mb-4 text-lg font-mono font-bold'>By project</h2>
      <div className='grid gap-3 md:grid-cols-2'>{data.streams.filter(item => !isRaffleToken(item)).map(projectCard)}</div>
      {raffleTokens.length > 0 && <>
        <button type='button' aria-expanded={showRaffleTokens} aria-controls='qraffle-token-cards'
          onClick={() => setShowRaffleTokens(open => !open)}
          className='mt-3 flex w-full items-center justify-center gap-2 rounded-xl border border-border px-4 py-3 text-sm text-cyan-300 hover:border-cyan-400/50 focus-visible:outline-2 focus-visible:outline-cyan-400'>
          {showRaffleTokens ? 'Hide other QRAFFLE tokens' : 'Show other QRAFFLE tokens'}
          <ChevronDown aria-hidden className={`h-4 w-4 transition-transform ${showRaffleTokens ? 'rotate-180' : ''}`} />
        </button>
        <div id='qraffle-token-cards' hidden={!showRaffleTokens}>
          {showRaffleTokens && <div className='mt-3 grid gap-3 md:grid-cols-2'>{raffleTokens.map(projectCard)}</div>}
        </div>
      </>}
    </section>}
    <section className={`${panel} overflow-hidden`}>
      <h2 className='mb-2 text-lg font-mono font-bold'>Epoch history</h2>
      {selected.startsWith('qraffle-') && <p className='mb-3 text-sm text-muted-text'>Base rates are per {selected.startsWith('qraffle-dao-') ? 'DAO participant' : 'share'}. Actual payments can include additional distributions. Extra covers payments without an epoch number.</p>}
      <p className='mb-4 text-sm text-muted-text'>Select an epoch to view every recipient and payout, largest first.</p>
      <div className='overflow-x-auto'><table className='w-full text-sm text-left'>
        <thead className='text-muted-text'><tr><th className='p-3'>Epoch</th><th className='p-3'>Distributed by asset</th><th className='p-3 text-right'>Recipients</th><th className='p-3 text-right'>Payout records</th></tr></thead>
        <tbody>{epochs.map(row => <tr key={row.epoch} className='border-t border-border'><td className='p-3 font-mono'><Link className='text-cyan-300 underline underline-offset-4' href={`/dividends/payouts?epoch=${row.epoch}&project=${selected}`}>{row.epoch || 'Extra'}</Link></td><td className='p-3 tabular-nums'><div className='flex flex-wrap gap-x-4 gap-y-1'>{Object.entries(row.totals).sort(([a], [b]) => Number(b === 'QUBIC') - Number(a === 'QUBIC')).map(([asset, value]) => <div key={asset}>{amount(value)} <span className='text-cyan-300'>{asset}</span></div>)}</div>{row.rate != null && <span className='text-xs text-muted-text'>Base rate {amount(row.rate)} {currency}</span>}</td><td className='p-3 text-right'>{row.recipients}</td><td className='p-3 text-right'>{row.payouts}</td></tr>)}</tbody>
      </table></div>
    </section>
  </div>;
}

function exportWallet(wallet: string, rows: WalletPayout[], streams: HistoryStream[]) {
  const header = ['wallet', 'project', 'epoch', 'payout_asset', 'amount', 'holding_asset', 'balance', 'estimated_balance', 'rarity_breakdown', 'period', 'tick', 'time', 'base_rate', 'transfers'];
  const lines = rows.map(row => {
    const stream = streams.find(item => item.id === row.stream)!;
    return [wallet, stream.name, row.epoch || 'Extra', stream.payoutAsset, row.amount, stream.holdingAsset, row.balance ?? '', row.balanceMethod === 'minimum-payout', row.rarityCounts ? payoutDetails(row) : '', row.period ?? '', row.tick ?? '', row.time ?? '', row.rate ?? '', row.transfers ?? (row.rarityCounts ? Number(row.balance) : 1)];
  });
  const csv = [header, ...lines].map(row => row.map(value => `"${String(value).replaceAll('"', '""')}"`).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url; link.download = `profit-hq-${wallet}.csv`; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function WalletHistory({ data, initialWallet }: { data: HistorySummary; initialWallet?: string }) {
  const [input, setInput] = useState('');
  const [wallet, setWallet] = useState('');
  const [rows, setRows] = useState<WalletPayout[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState('all');
  const [epoch, setEpoch] = useState('all');
  const [page, setPage] = useState(0);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const visible = useMemo(() => (rows ?? []).filter(row => (selected === 'all' || row.stream === selected) && (epoch === 'all' || row.epoch === Number(epoch))), [rows, selected, epoch]);
  const perAsset = useMemo(() => {
    const values: Record<string, string[]> = {};
    for (const row of visible) {
      const asset = data.streams.find(stream => stream.id === row.stream)!.payoutAsset;
      (values[asset] ??= []).push(row.amount);
    }
    return Object.entries(values).map(([asset, amounts]) => [asset, sumHistoryAmounts(amounts)]);
  }, [visible, data.streams]);
  const search = useCallback(async (address: string) => {
    request.current?.abort();
    const normalized = address.trim().toUpperCase();
    setError(''); setRows(null); setLoading(false); setWallet('');
    if (!/^[A-Z]{60}$/.test(normalized)) { setError('Enter a Qubic wallet address: 60 letters, A–Z.'); return; }
    setInput(normalized); setWallet(normalized); setLoading(true); setSelected('all'); setEpoch('all'); setPage(0);
    const controller = new AbortController(); request.current = controller;
    try {
      const response = await fetch(`/data/profit-hq/wallets-${normalized[0]}.json?v=${data.dataVersion}`, { signal: controller.signal });
      if (!response.ok) throw new Error('Unable to load wallet history. Please try again.');
      const shard: Record<string, WalletPayout[]> = await response.json();
      if (!controller.signal.aborted) setRows(groupNftPayouts(shard[normalized] ?? []));
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Unable to load wallet history.');
    } finally { if (!controller.signal.aborted) setLoading(false); }
  }, [data.dataVersion]);
  useEffect(() => { if (initialWallet) void search(initialWallet); }, [initialWallet, search]);
  return <div className='space-y-6'>
    <form onSubmit={event => { event.preventDefault(); void search(input); }} className={panel}>
      <label htmlFor='history-wallet' className='block font-mono text-lg font-bold'>Find your payouts</label>
      <p className='mt-2 text-sm text-muted-text'>Enter a wallet address to see payouts across all included Profit HQ projects.</p>
      <div className='mt-4 flex flex-col gap-3 sm:flex-row'><input id='history-wallet' value={input} onChange={event => setInput(event.target.value)} placeholder='60-letter Qubic wallet address' autoCapitalize='characters' spellCheck={false} autoComplete='off' aria-describedby={error ? 'wallet-error' : undefined} aria-invalid={Boolean(error)} className={`${control} min-w-0 font-mono text-sm`} />
        <button type='submit' className='inline-flex items-center justify-center gap-2 rounded-xl bg-cyan-400 px-6 py-3 font-semibold text-slate-950 hover:bg-cyan-300'><Search className='h-4 w-4' />Search</button>
      </div>
      {error && <p id='wallet-error' role='alert' className='mt-3 text-sm text-rose-400'>{error}</p>}
      {loading && <p role='status' className='mt-3 text-sm text-cyan-300'>Loading wallet history…</p>}
    </form>
    {rows && <div className='space-y-6' aria-live='polite'>
      <p className='break-all font-mono text-sm text-muted-text'>{wallet}</p>
      {rows.length === 0 ? <div className={panel}>No payouts found for this wallet in the available history.</div> : <>
        <div className='grid gap-4 sm:grid-cols-2'>
          <StreamSelect streams={data.streams} value={selected} onChange={value => { setSelected(value); setPage(0); }} />
          <label className='block text-sm text-muted-text'>Epoch<div className='relative mt-2'><select className={`${control} appearance-none pr-10`} value={epoch} onChange={event => { setEpoch(event.target.value); setPage(0); }}><option value='all'>All epochs</option>{[...new Set(rows.map(row => row.epoch))].sort((a, b) => b - a).map(value => <option key={value} value={value}>{value || 'Extra'}</option>)}</select><ChevronDown aria-hidden className='pointer-events-none absolute right-3 top-4 h-4 w-4' /></div></label>
        </div>
        <div className='grid gap-4 sm:grid-cols-3'>{perAsset.map(([asset, value]) => <Metric key={asset} label={`Received · ${asset}`}>{amount(value)} <span className='text-sm text-cyan-300'>{asset}</span></Metric>)}<Metric label='Matching records'>{visible.length}</Metric></div>
        <section className={panel}>
          <h2 className='mb-4 text-lg font-mono font-bold'>Your project totals</h2>
          <div className='grid gap-3 sm:grid-cols-2'>{data.streams.map(stream => {
            const matches = visible.filter(row => row.stream === stream.id);
            if (!matches.length) return null;
            return <div key={stream.id} className='rounded-xl border border-border p-4'><p className='text-cyan-300'>{stream.name}</p><p className='mt-2 font-mono'>{amount(sumHistoryAmounts(matches.map(row => row.amount)))} {stream.payoutAsset}</p><p className='mt-2 text-sm text-muted-text'>{matches.length} records</p></div>;
          })}</div>
          {!visible.length && <p className='text-muted-text'>No payouts match these filters.</p>}
        </section>
        <section className={`${panel} overflow-hidden`}>
          <div className='mb-4 flex flex-wrap items-center justify-between gap-3'><h2 className='font-mono text-lg font-bold'>Payout history</h2><button disabled={!visible.length} onClick={() => exportWallet(wallet, visible, data.streams)} className='inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm text-cyan-300 disabled:opacity-40'><Download className='h-4 w-4' />Export filtered CSV</button></div>
          <div className='overflow-x-auto'><table className='w-full text-left text-sm'>
            <thead className='text-muted-text'><tr><th className='p-3'>Epoch</th><th className='p-3'>Project</th><th className='p-3 text-right'>Received</th><th className='p-3 text-right'>Holdings at payout</th><th className='p-3'>Details</th></tr></thead>
            <tbody>{visible.slice(page * 25, (page + 1) * 25).map(row => {
              const stream = data.streams.find(item => item.id === row.stream)!;
              return <tr key={row.id} className='border-t border-border align-top'>
                <td className='p-3 font-mono'>{row.epoch || 'Extra'}</td>
                <td className='p-3 whitespace-nowrap'>{stream.name}</td>
                <td className='p-3 text-right font-mono whitespace-nowrap'>{amount(row.amount)} <span className='text-cyan-300'>{stream.payoutAsset}</span></td>
                <td className='p-3 text-right whitespace-nowrap'><span className='font-mono'>{row.balance !== null ? `${row.balanceMethod === 'minimum-payout' ? '≈ ' : ''}${amount(row.balance)}` : 'Unavailable'}</span><div className='mt-1 text-xs text-muted-text'>{stream.holdingAsset}{row.balanceMethod === 'minimum-payout' ? ' · estimated' : ''}</div></td>
                <td className='p-3 min-w-52'>{row.rarityCounts ? <div className='flex flex-wrap gap-2'>{data.nftRarities.filter(rarity => row.rarityCounts?.[rarity.name]).map(rarity => <span key={rarity.name} className={`rounded-md border border-border px-2 py-1 text-sm ${rarityColors[rarity.name]}`}>{row.rarityCounts![rarity.name]} {rarity.name} · {rarity.boost}×</span>)}</div> : <span className='text-sm text-muted-text'>{payoutDetails(row)}</span>}</td>
              </tr>;
            })}</tbody>
          </table></div>
          {visible.length > 25 && <div className='mt-4 flex items-center justify-between gap-3 text-sm'><button disabled={page === 0} onClick={() => setPage(value => value - 1)} className='rounded-lg border border-border px-4 py-2 disabled:opacity-40'>Previous</button><span>{page + 1} / {Math.ceil(visible.length / 25)}</span><button disabled={(page + 1) * 25 >= visible.length} onClick={() => setPage(value => value + 1)} className='rounded-lg border border-border px-4 py-2 disabled:opacity-40'>Next</button></div>}
        </section>
      </>}
    </div>}
  </div>;
}

export function ProfitHqHistory({ mode, initialWallet }: { mode: 'overview' | 'wallet'; initialWallet?: string }) {
  const [data, setData] = useState<HistorySummary | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/data/profit-hq/summary.json', { signal: controller.signal, cache: 'no-cache' })
      .then(response => { if (!response.ok) throw new Error('Unable to load history'); return response.json(); })
      .then((value: HistorySummary) => { if (!controller.signal.aborted) setData(value); })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [attempt]);
  return <div className='relative min-h-screen bg-background'>
    <div className='pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgba(0,243,255,0.09),transparent_60%)]' />
    <div className='relative mx-auto max-w-7xl px-4 pt-28 pb-16 sm:px-6 lg:px-8 md:pt-32'>
      <DividendsNavigation />
      <div className='mb-8 max-w-3xl'><p className='mb-3 font-mono text-sm uppercase tracking-widest text-cyan-300'>Profit HQ · Historical distributions</p><h1 className='font-mono text-3xl font-bold sm:text-5xl'>{mode === 'wallet' ? 'Your dividend history' : 'Every project. One overview.'}</h1><p className='mt-4 text-base text-muted-text'>Explore recorded payouts across the Profit HQ ecosystem. Each payout currency is tracked separately.</p></div>
      <p className='mb-6 text-sm text-muted-text'>Dividend history through epoch {data?.epochs.at(-1)?.epoch ?? '?'}.</p>
      {error ? <div role='alert' className={panel}>Unable to load historical data. <button className='ml-2 text-cyan-300 underline' onClick={() => { setError(false); setAttempt(value => value + 1); }}>Retry</button></div> : !data ? <p role='status' className='py-12 text-cyan-300'>Loading historical distributions…</p> : mode === 'wallet' ? <WalletHistory data={data} initialWallet={initialWallet} /> : <Overview data={data} />}
    </div>
  </div>;
}
