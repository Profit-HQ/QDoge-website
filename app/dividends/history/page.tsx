import type { Metadata } from 'next';
import { Header } from '@/components/header';
import FooterSection from '@/components/footer-section';
import { ProfitHqHistory } from '@/components/profit-hq-history';

export const metadata: Metadata = {
  title: 'Profit HQ Dividend History | QDOGE',
  description: 'Historical Profit HQ distributions by project and epoch, with QUBIC payouts and token rewards tracked separately.',
};

export default function HistoryPage() {
  return <><Header /><main><ProfitHqHistory mode='overview' /></main><FooterSection /></>;
}
