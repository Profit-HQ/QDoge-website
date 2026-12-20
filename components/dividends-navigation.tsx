'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';

const sections = [
  ['/dividends', 'QTREAT & comparison'],
  ['/dividends/history', 'Profit HQ overview'],
  ['/dividends/payouts', 'Epoch payouts'],
  ['/dividends/leaderboard', 'Leaderboard'],
  ['/dividends/wallet', 'Wallet history'],
];

export function DividendsNavigation() {
  const path = usePathname();
  return (
    <nav aria-label='Dividend sections' className='mb-8 flex flex-wrap gap-2 rounded-2xl border border-border bg-surface/70 p-2'>
      {sections.map(([href, label]) => (
        <Link key={href} href={href} aria-current={path === href ? 'page' : undefined}
          className={cn('rounded-xl px-4 py-3 text-sm font-mono transition-colors focus-visible:outline-2 focus-visible:outline-cyan-400',
            path === href ? 'bg-cyan-400/15 text-cyan-300 ring-1 ring-cyan-400/30' : 'text-muted-text hover:text-foreground hover:bg-surface')}>
          {label}
        </Link>
      ))}
    </nav>
  );
}
