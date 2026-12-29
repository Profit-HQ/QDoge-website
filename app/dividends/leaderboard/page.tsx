import type { Metadata } from 'next';
import { Header } from '@/components/header';
import FooterSection from '@/components/footer-section';
import { DividendExplorer } from '@/components/dividend-explorer';

export const metadata: Metadata = { title: 'Dividend Leaderboard | Profit HQ', description: 'All-time dividend rankings by wallet and project across Profit HQ.' };
export default async function LeaderboardPage({ searchParams }: { searchParams: Promise<{ project?: string }> }) {
  const params = await searchParams;
  return <><Header /><main><DividendExplorer mode='leaderboard' initialProject={params.project} /></main><FooterSection /></>;
}
