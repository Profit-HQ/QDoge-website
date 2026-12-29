import type { Metadata } from 'next';
import { Header } from '@/components/header';
import FooterSection from '@/components/footer-section';
import { DividendExplorer } from '@/components/dividend-explorer';

export const metadata: Metadata = { title: 'Epoch Payouts | Profit HQ', description: 'Explore Profit HQ dividend payments to every wallet by epoch and project.' };
export default async function EpochPayoutsPage({ searchParams }: { searchParams: Promise<{ epoch?: string; project?: string }> }) {
  const params = await searchParams;
  return <><Header /><main><DividendExplorer mode='epoch' initialEpoch={Number(params.epoch)} initialProject={params.project} /></main><FooterSection /></>;
}
