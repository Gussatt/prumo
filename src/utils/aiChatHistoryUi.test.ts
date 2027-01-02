import { describe, expect, it } from 'vitest';
import {
  buildChatHistoryRowSummary,
  filterChatHistoryRows,
  getChatRecencyBucket,
  groupChatHistoryByRecency,
  maskChatMoneyText,
  type ChatHistoryRowSummary,
} from './aiChatHistoryUi';
import { MASKED_CURRENCY } from './format';

describe('maskChatMoneyText', () => {
  it('returns text unchanged when hideBalances is false', () => {
    const input = 'Gastei R$ 1.250,50 e US$ 42.90 no mes.';
    expect(maskChatMoneyText(input, false)).toBe(input);
  });

  it('masks R$, US$, $, EUR, and GBP monetary values when hideBalances is true', () => {
    const input = 'BRL R$ 1.250,50, neg -R$ 80,00, USD US$ 100.25, dollar $50, euro € 19,90, pound £12';
    expect(maskChatMoneyText(input, true)).toBe(
      `BRL ${MASKED_CURRENCY}, neg ${MASKED_CURRENCY}, USD ${MASKED_CURRENCY}, dollar ${MASKED_CURRENCY}, euro ${MASKED_CURRENCY}, pound ${MASKED_CURRENCY}`,
    );
  });
});

describe('getChatRecencyBucket', () => {
  const now = new Date('2026-06-02T15:00:00.000Z'); // 2026-06-02 12:00 BRT

  it('handles TZ=America/Sao_Paulo late-night UTC boundary as yesterday', () => {
    // 2026-06-02T01:30:00.000Z is 2026-06-01 22:30 in America/Sao_Paulo (UTC-3)
    expect(getChatRecencyBucket('2026-06-02T01:30:00.000Z', now)).toBe('yesterday');
  });

  it('classifies today, future timestamps, yesterday, last7d, older, and invalid dates', () => {
    expect(getChatRecencyBucket('2026-06-02T14:00:00.000Z', now)).toBe('today');
    expect(getChatRecencyBucket('2026-06-03T12:00:00.000Z', now)).toBe('today');
    expect(getChatRecencyBucket('2026-06-01T15:00:00.000Z', now)).toBe('yesterday');
    expect(getChatRecencyBucket('2026-05-31T15:00:00.000Z', now)).toBe('last7d');
    expect(getChatRecencyBucket('2026-05-27T15:00:00.000Z', now)).toBe('last7d');
    expect(getChatRecencyBucket('2026-05-26T15:00:00.000Z', now)).toBe('older');
    expect(getChatRecencyBucket('not-a-date', now)).toBe('older');
    expect(getChatRecencyBucket('', now)).toBe('older');
  });

  it('supports bare YYYY-MM-DD date keys without UTC shift', () => {
    expect(getChatRecencyBucket('2026-06-02', now)).toBe('today');
    expect(getChatRecencyBucket('2026-06-01', now)).toBe('yesterday');
    expect(getChatRecencyBucket('2026-05-27', now)).toBe('last7d');
    expect(getChatRecencyBucket('2026-05-26', now)).toBe('older');
  });
});

describe('buildChatHistoryRowSummary', () => {
  const now = new Date('2026-06-02T15:00:00.000Z');

  it('applies fallback title, clamps messageCount, masks currency, and assigns bucket', () => {
    const row = buildChatHistoryRowSummary(
      {
        id: 'c1',
        title: '   ',
        preview: 'Saldo projetado em R$ 3.450,00',
        updatedAt: '2026-06-02T01:30:00.000Z',
        messageCount: -2,
      },
      { now, hideBalances: true, fallbackTitle: 'Nova conversa' },
    );

    expect(row).toEqual({
      id: 'c1',
      title: 'Nova conversa',
      preview: `Saldo projetado em ${MASKED_CURRENCY}`,
      updatedAt: '2026-06-02T01:30:00.000Z',
      messageCount: 0,
      bucket: 'yesterday',
    });
  });

  it('keeps currency visible when hideBalances is false', () => {
    const row = buildChatHistoryRowSummary(
      {
        id: 'c2',
        title: 'Meta de R$ 10.000',
        preview: 'Faltam R$ 2.000,00',
        updatedAt: '2026-06-02T13:00:00.000Z',
        messageCount: 4,
      },
      { now, hideBalances: false },
    );

    expect(row.title).toBe('Meta de R$ 10.000');
    expect(row.preview).toBe('Faltam R$ 2.000,00');
    expect(row.bucket).toBe('today');
    expect(row.messageCount).toBe(4);
  });
});

describe('filterChatHistoryRows', () => {
  const rows: ChatHistoryRowSummary[] = [
    {
      id: '1',
      title: 'Orçamento de Café',
      preview: 'Total mensal de R$ 420,00 no cartão',
      updatedAt: '2026-06-02T13:00:00.000Z',
      messageCount: 3,
      bucket: 'today',
    },
    {
      id: '2',
      title: 'Viagem para São Paulo',
      preview: 'Passagem por US$ 350.00',
      updatedAt: '2026-06-01T15:00:00.000Z',
      messageCount: 5,
      bucket: 'yesterday',
    },
  ];

  it('matches case- and accent-insensitively across title and preview', () => {
    expect(filterChatHistoryRows(rows, 'orcamento cafe').map((r) => r.id)).toEqual(['1']);
    expect(filterChatHistoryRows(rows, 'sao paulo').map((r) => r.id)).toEqual(['2']);
    expect(filterChatHistoryRows(rows, 'cartao').map((r) => r.id)).toEqual(['1']);
  });

  it('allows searching amounts when Privacy Mode is off', () => {
    expect(filterChatHistoryRows(rows, '420', { hideBalances: false }).map((r) => r.id)).toEqual(['1']);
    expect(filterChatHistoryRows(rows, '350', { hideBalances: false }).map((r) => r.id)).toEqual(['2']);
  });

  it('blocks probing hidden balances via search when Privacy Mode is enabled', () => {
    expect(filterChatHistoryRows(rows, '420', { hideBalances: true })).toEqual([]);
    expect(filterChatHistoryRows(rows, '350', { hideBalances: true })).toEqual([]);
    expect(filterChatHistoryRows(rows, 'orcamento', { hideBalances: true }).map((r) => r.id)).toEqual(['1']);
  });

  it('returns all rows for blank query', () => {
    expect(filterChatHistoryRows(rows, '   ').length).toBe(2);
  });
});

describe('groupChatHistoryByRecency', () => {
  it('groups in fixed order, omits empty buckets, and sorts newest first inside each bucket', () => {
    const rows: ChatHistoryRowSummary[] = [
      {
        id: 'old-1',
        title: 'Old 1',
        preview: '',
        updatedAt: '2026-05-01T10:00:00.000Z',
        messageCount: 1,
        bucket: 'older',
      },
      {
        id: 'today-early',
        title: 'Today early',
        preview: '',
        updatedAt: '2026-06-02T10:00:00.000Z',
        messageCount: 2,
        bucket: 'today',
      },
      {
        id: 'old-2',
        title: 'Old 2',
        preview: '',
        updatedAt: '2026-05-10T10:00:00.000Z',
        messageCount: 1,
        bucket: 'older',
      },
      {
        id: 'today-late',
        title: 'Today late',
        preview: '',
        updatedAt: '2026-06-02T14:30:00.000Z',
        messageCount: 4,
        bucket: 'today',
      },
    ];

    const grouped = groupChatHistoryByRecency(rows);
    expect(grouped.map((g) => g.bucket)).toEqual(['today', 'older']);
    expect(grouped[0].items.map((i) => i.id)).toEqual(['today-late', 'today-early']);
    expect(grouped[1].items.map((i) => i.id)).toEqual(['old-2', 'old-1']);
  });
});
