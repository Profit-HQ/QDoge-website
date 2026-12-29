import type { Metadata } from 'next';
import { Header } from '@/components/header';
import FooterSection from '@/components/footer-section';
import { ProfitHqHistory } from '@/components/profit-hq-history';

export const metadata: Metadata = {
  title: 'Wallet Dividend History | Profit HQ',
  description: 'Find historical Profit HQ payouts for a Qubic wallet, including recorded or estimated holdings at each distribution.',
};

export default async function WalletHistoryPage({ searchParams }: { searchParams: Promise<{ address?: string }> }) {
  const params = await searchParams;
  return <><Header /><main><ProfitHqHistory mode='wallet' initialWallet={typeof params.address === 'string' ? params.address : undefined} /></main><FooterSection /></>;
}
