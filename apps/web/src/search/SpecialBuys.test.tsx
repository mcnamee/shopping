// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import type { SpecialBuyView } from '@trolley/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { onSaleLabel, SpecialBuysSection } from './SpecialBuys';

const getSpecialBuys = vi.hoisted(() => vi.fn());
vi.mock('../api', () => ({ getSpecialBuys }));

const campaign = (onSaleDate: string, onSale: boolean, title: string): SpecialBuyView => ({
  onSaleDate,
  onSale,
  title,
  imageUrl: `https://dm.apac.cms.aldi.cx/is/image/aldiprodapac/${onSaleDate}?wid=720`,
  url: `https://www.aldi.com.au/special-buys/${onSaleDate}`,
});

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SpecialBuysSection />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  getSpecialBuys.mockReset();
});

describe('SpecialBuysSection', () => {
  it('shows each campaign with ALDI title, on-sale label and a new-tab link to ALDI', async () => {
    getSpecialBuys.mockResolvedValue({
      campaigns: [
        campaign('2026-12-12', true, 'Saturday 12th December'),
        campaign('2026-12-17', false, 'Wednesday 17th December'),
      ],
    });
    renderSection();
    expect(await screen.findByRole('heading', { name: 'Special Buys' })).toBeInTheDocument();
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAttribute('href', 'https://www.aldi.com.au/special-buys/2026-12-12');
    expect(links[0]).toHaveAttribute('target', '_blank');
    expect(links[0]).toHaveAttribute('rel', expect.stringContaining('noopener'));
    expect(links[0]).toHaveTextContent('Saturday 12th December');
    expect(links[0]).toHaveTextContent('On sale now');
    expect(links[1]).toHaveTextContent('On sale Thu 17 Dec');
    expect(links[0]!.querySelector('img')).toHaveAttribute(
      'src',
      'https://dm.apac.cms.aldi.cx/is/image/aldiprodapac/2026-12-12?wid=720',
    );
  });

  it('renders nothing when there are no campaigns', async () => {
    getSpecialBuys.mockResolvedValue({ campaigns: [] });
    const { container } = renderSection();
    await vi.waitFor(() => expect(getSpecialBuys).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing when the request fails', async () => {
    getSpecialBuys.mockRejectedValue(new Error('network'));
    const { container } = renderSection();
    await new Promise((r) => setTimeout(r, 50));
    expect(container.innerHTML).toBe('');
  });
});

describe('onSaleLabel', () => {
  it('formats upcoming dates as weekday, day and short month', () => {
    expect(onSaleLabel({ onSale: false, onSaleDate: '2026-12-17' })).toBe('On sale Thu 17 Dec');
    expect(onSaleLabel({ onSale: false, onSaleDate: '2027-01-02' })).toBe('On sale Sat 2 Jan');
    expect(onSaleLabel({ onSale: true, onSaleDate: '2026-12-12' })).toBe('On sale now');
  });
});
