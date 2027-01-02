import { describe, expect, it } from 'vitest';
import {
  buildChatHistoryRowSummary,
  filterChatHistoryRows,
  getChatRecencyBucket,
  groupChatHistoryByRecency,
  maskChatMoneyText,
  resolveChatHistoryRename,
  type ChatHistoryRowSummary,
} from './aiChatHistoryUi';
import { MASKED_CURRENCY } from './format';

describe('maskChatMoneyText', () => {
  it('returns text unchanged when hideBalances is false', () => {
    const input = 'Gastei R$ 1.250,50 e US$ 42.90 no mes.';
    expect(maskChatMoneyText(input, false)).toBe(input);
  });

  it('returns empty string unchanged even when hideBalances is true', () => {
    expect(maskChatMoneyText('', true)).toBe('');
  });

  it('masks R$, US$, $, EUR, and GBP monetary values when hideBalances is true', () => {
    const input = 'BRL R$ 1.250,50, neg -R$ 80,00, USD US$ 100.25, dollar $50, euro € 19,90, pound £12';
    expect(maskChatMoneyText(input, true)).toBe(
      `BRL ${MASKED_CURRENCY}, neg ${MASKED_CURRENCY}, USD ${MASKED_CURRENCY}, dollar ${MASKED_CURRENCY}, euro ${MASKED_CURRENCY}, pound ${MASKED_CURRENCY}`,
    );
  });

  it('masks lowercase r$/us$, Unicode minus, 3+ decimal amounts, and stays idempotent', () => {
    const input = 'gastei r$ 50,00, us$ 19.99, −R$ 120,00 e R$ 1.234,567 hoje';
    const masked = maskChatMoneyText(input, true);
    expect(masked).toBe(
      `gastei ${MASKED_CURRENCY}, ${MASKED_CURRENCY}, ${MASKED_CURRENCY} e ${MASKED_CURRENCY} hoje`,
    );
    expect(maskChatMoneyText(masked, true)).toBe(masked);
  });

  it('preserves trailing punctuation and non-currency numbers', () => {
    const input = 'Dia 15 paguei R$ 1.200,50. Parcela 2/10.';
    expect(maskChatMoneyText(input, true)).toBe(`Dia 15 paguei ${MASKED_CURRENCY}. Parcela 2/10.`);
  });
});

describe('resolveChatHistoryRename', () => {
  it('ignores blank or whitespace-only drafts', () => {
    expect(
      resolveChatHistoryRename({
        draft: '   ',
        originalTitle: 'Meta',
        fallbackTitle: 'Nova conversa',
        hideBalances: false,
        startedMasked: false,
      }),
    ).toEqual({ kind: 'ignore' });
  });

  it('cancels no-op rename when title is unchanged', () => {
    expect(
      resolveChatHistoryRename({
        draft: '  Meta mensal  ',
        originalTitle: 'Meta mensal',
        fallbackTitle: 'Nova conversa',
        hideBalances: false,
        startedMasked: false,
      }),
    ).toEqual({ kind: 'cancel' });
  });

  it('blocks overwriting real currency with unchanged or partially edited masked placeholder', () => {
    expect(
      resolveChatHistoryRename({
        draft: `Meta ${MASKED_CURRENCY}`,
        originalTitle: 'Meta R$ 10.000,00',
        fallbackTitle: 'Nova conversa',
        hideBalances: true,
        startedMasked: true,
      }),
    ).toEqual({ kind: 'cancel' });

    expect(
      resolveChatHistoryRename({
        draft: `Minha Meta ${MASKED_CURRENCY} 2027`,
        originalTitle: 'Meta R$ 10.000,00',
        fallbackTitle: 'Nova conversa',
        hideBalances: true,
        startedMasked: true,
      }),
    ).toEqual({ kind: 'cancel' });
  });

  it('blocks saving a masked draft even if hideBalances flipped false mid-edit', () => {
    expect(
      resolveChatHistoryRename({
        draft: `Meta atualizada ${MASKED_CURRENCY}`,
        originalTitle: 'Meta R$ 10.000,00',
        fallbackTitle: 'Nova conversa',
        hideBalances: false,
        startedMasked: true,
      }),
    ).toEqual({ kind: 'cancel' });
  });

  it('allows full replacement without masked currency bullets while Privacy Mode is on', () => {
    expect(
      resolveChatHistoryRename({
        draft: '  Reserva de emergencia  ',
        originalTitle: 'Meta R$ 10.000,00',
        fallbackTitle: 'Nova conversa',
        hideBalances: true,
        startedMasked: true,
      }),
    ).toEqual({ kind: 'save', title: 'Reserva de emergencia' });
  });

  it('preserves edits when original title legitimately contained masked bullets', () => {
    expect(
      resolveChatHistoryRename({
        draft: `Novo ${MASKED_CURRENCY} 2`,
        originalTitle: `Nota ${MASKED_CURRENCY} 1`,
        fallbackTitle: 'Nova conversa',
        hideBalances: false,
        startedMasked: false,
      }),
    ).toEqual({ kind: 'save', title: `Novo ${MASKED_CURRENCY} 2` });
  });

  it('uses fallbackTitle for no-op check when original title is blank', () => {
    expect(
      resolveChatHistoryRename({
        draft: 'Nova conversa',
        originalTitle: '   ',
        fallbackTitle: 'Nova conversa',
        hideBalances: false,
        startedMasked: false,
      }),
    ).toEqual({ kind: 'cancel' });
  });
});

describe('getChatRecencyBucket', () => {
  const now = new Date('2026-06-02T15:00:00.000Z'); // 2026-06-02 12:00 BRT

  it('handles late-night UTC boundary using the local calendar day', () => {
    // 2026-06-02T01:30:00.000Z is 2026-06-01 22:30 in America/Sao_Paulo (UTC-3),
    // and 2026-06-02 01:30 in UTC.
    const item = new Date('2026-06-02T01:30:00.000Z');
    const sameLocalDay =
      item.getFullYear() === now.getFullYear() &&
      item.getMonth() === now.getMonth() &&
      item.getDate() === now.getDate();
    expect(getChatRecencyBucket('2026-06-02T01:30:00.000Z', now)).toBe(
      sameLocalDay ? 'today' : 'yesterday',
    );
  });

  it('handles exact local midnight boundary in America/Sao_Paulo', () => {
    // 2026-06-02T02:59:59.999Z is 2026-06-01 23:59:59.999 BRT; 03:00:00.000Z is 2026-06-02 00:00:00.000 BRT
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz === 'America/Sao_Paulo') {
      expect(getChatRecencyBucket('2026-06-02T02:59:59.999Z', now)).toBe('yesterday');
      expect(getChatRecencyBucket('2026-06-02T03:00:00.000Z', now)).toBe('today');
    } else {
      expect(getChatRecencyBucket('2026-06-02T02:59:59.999Z', now)).toBe('today');
      expect(getChatRecencyBucket('2026-06-01T23:59:59.999Z', now)).toBe('yesterday');
    }
  });

  it('handles historical America/Sao_Paulo DST transitions accurately', () => {
    // Spring forward: 2018-11-04 (23h day in BRT/BRST)
    const afterSpring = new Date('2018-11-05T15:00:00.000Z');
    expect(getChatRecencyBucket('2018-11-04', afterSpring)).toBe('yesterday');
    expect(getChatRecencyBucket('2018-11-03', afterSpring)).toBe('last7d');

    // Fall back: 2019-02-17 (25h day in BRST/BRT)
    const afterFall = new Date('2019-02-18T15:00:00.000Z');
    expect(getChatRecencyBucket('2019-02-17', afterFall)).toBe('yesterday');
    expect(getChatRecencyBucket('2019-02-12', afterFall)).toBe('last7d');
    expect(getChatRecencyBucket('2019-02-11', afterFall)).toBe('older');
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
    expect(getChatRecencyBucket('2026-02-30', now)).toBe('older');
    expect(getChatRecencyBucket('2026-06-02', new Date('invalid'))).toBe('older');
  });

  it('supports bare YYYY-MM-DD date keys and whitespace trimming without UTC shift', () => {
    expect(getChatRecencyBucket('2026-06-02', now)).toBe('today');
    expect(getChatRecencyBucket('  2026-06-01  ', now)).toBe('yesterday');
    expect(getChatRecencyBucket('2026-05-27', now)).toBe('last7d');
    expect(getChatRecencyBucket('2026-05-26', now)).toBe('older');
  });
});

describe('buildChatHistoryRowSummary', () => {
  const now = new Date('2026-06-02T15:00:00.000Z');

  it('applies fallback title, clamps messageCount, masks currency, and assigns bucket', () => {
    const updatedAt = '2026-06-01T18:00:00.000Z';
    const row = buildChatHistoryRowSummary(
      {
        id: 'c1',
        title: '   ',
        preview: 'Saldo projetado em R$ 3.450,00',
        updatedAt,
        messageCount: -2,
      },
      { now, hideBalances: true, fallbackTitle: 'Nova conversa' },
    );

    expect(row).toEqual({
      id: 'c1',
      title: 'Nova conversa',
      preview: `Saldo projetado em ${MASKED_CURRENCY}`,
      updatedAt,
      messageCount: 0,
      bucket: 'yesterday',
    });
  });

  it('clamps NaN, Infinity, and fractional messageCount safely', () => {
    expect(
      buildChatHistoryRowSummary(
        { id: 'nan', title: 'A', preview: '', updatedAt: '2026-06-02', messageCount: Number.NaN },
        { now },
      ).messageCount,
    ).toBe(0);
    expect(
      buildChatHistoryRowSummary(
        {
          id: 'inf',
          title: 'A',
          preview: '',
          updatedAt: '2026-06-02',
          messageCount: Number.POSITIVE_INFINITY,
        },
        { now },
      ).messageCount,
    ).toBe(0);
    expect(
      buildChatHistoryRowSummary(
        { id: 'frac', title: 'A', preview: '', updatedAt: '2026-06-02', messageCount: 3.9 },
        { now },
      ).messageCount,
    ).toBe(3);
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
      preview: 'Passagem por us$ 350.00 e taxa r$ 89,50',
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

  it('blocks probing hidden balances including lowercase r$/us$ via search when Privacy Mode is enabled', () => {
    expect(filterChatHistoryRows(rows, '420', { hideBalances: true })).toEqual([]);
    expect(filterChatHistoryRows(rows, '350', { hideBalances: true })).toEqual([]);
    expect(filterChatHistoryRows(rows, '89,50', { hideBalances: true })).toEqual([]);
    expect(filterChatHistoryRows(rows, 'orcamento', { hideBalances: true }).map((r) => r.id)).toEqual(['1']);
  });

  it('returns all rows for blank query and empty array for empty input', () => {
    expect(filterChatHistoryRows(rows, '   ').length).toBe(2);
    expect(filterChatHistoryRows([], 'cafe')).toEqual([]);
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
      {
        id: 'yesterday-1',
        title: 'Yesterday',
        preview: '',
        updatedAt: '2026-06-01T14:30:00.000Z',
        messageCount: 1,
        bucket: 'yesterday',
      },
      {
        id: 'last7d-1',
        title: 'Last 7d',
        preview: '',
        updatedAt: '2026-05-29T14:30:00.000Z',
        messageCount: 1,
        bucket: 'last7d',
      },
    ];

    const grouped = groupChatHistoryByRecency(rows);
    expect(grouped.map((g) => g.bucket)).toEqual(['today', 'yesterday', 'last7d', 'older']);
    expect(grouped[0].items.map((i) => i.id)).toEqual(['today-late', 'today-early']);
    expect(grouped[3].items.map((i) => i.id)).toEqual(['old-2', 'old-1']);
  });

  it('sorts valid timestamps ahead of invalid ones without NaN comparator instability', () => {
    const rows: ChatHistoryRowSummary[] = [
      {
        id: 'inv-a',
        title: 'Invalid A',
        preview: '',
        updatedAt: 'alpha-bad',
        messageCount: 0,
        bucket: 'older',
      },
      {
        id: 'valid',
        title: 'Valid',
        preview: '',
        updatedAt: '2026-05-01T10:00:00.000Z',
        messageCount: 1,
        bucket: 'older',
      },
      {
        id: 'inv-b',
        title: 'Invalid B',
        preview: '',
        updatedAt: 'zeta-bad',
        messageCount: 0,
        bucket: 'older',
      },
    ];

    const grouped = groupChatHistoryByRecency(rows);
    expect(grouped[0].items.map((i) => i.id)).toEqual(['valid', 'inv-b', 'inv-a']);
  });
});
