import { describe, expect, it } from 'vitest';
import {
  cleanTransactionDescription,
  hasRawBankBoilerplate,
} from './transactionDescription';

describe('cleanTransactionDescription', () => {
  it('cleans Brazilian utility Pix pipe descriptors to readable brand names', () => {
    expect(
      cleanTransactionDescription(
        'Transferência enviada pelo Pix|ELETROPAULO METROPOLITANA ELETRICIDADE DE SAO PAULO S A',
      ),
    ).toBe('Enel (Eletropaulo)');

    expect(
      cleanTransactionDescription(
        'Transferência enviada pelo Pix|COMPANHIA DE SANEAMENTO BASICO DO ESTADO DE SAO PAULO SABESP',
      ),
    ).toBe('Sabesp');

    expect(
      cleanTransactionDescription('Transferência enviada pelo Pix|TELEFONICA BRASIL S.A.'),
    ).toBe('Vivo');
  });

  it('prefers structured Pluggy receiver/payer names when raw descriptor is truncated or generic', () => {
    expect(
      cleanTransactionDescription('PIX ENVIADO   COMPANHIA BRASILEIRA DE D', {
        direction: 'outflow',
        paymentData: {
          receiver: {
            name: 'COMPANHIA BRASILEIRA DE DISTRIBUICAO',
          },
        },
      }),
    ).toBe('Pão de Açúcar / Extra');

    expect(
      cleanTransactionDescription('Transferência enviada pelo Pix', {
        direction: 'outflow',
        paymentData: {
          receiver: {
            name: 'ELETROPAULO METROPOLITANA ELETRICIDADE DE SAO PAULO S.A.',
          },
        },
      }),
    ).toBe('Enel (Eletropaulo)');

    expect(
      cleanTransactionDescription('Transferência recebida pelo Pix', {
        direction: 'inflow',
        paymentData: {
          payer: {
            name: 'CARE PLUS MEDICINA ASSISTENCIAL LTDA',
          },
        },
      }),
    ).toBe('Care Plus Medicina Assistencial');
  });

  it('strips MEI CNPJ numeric prefixes and legal suffixes and title-cases ALL-CAPS names', () => {
    expect(
      cleanTransactionDescription('PIX ENVIADO   50 556 330 JOAO PAULO BEL', {
        direction: 'outflow',
        paymentData: {
          receiver: {
            name: '50.556.330 JOAO PAULO BELENTANI DE JESUS',
          },
        },
      }),
    ).toBe('Joao Paulo Belentani de Jesus');

    expect(
      cleanTransactionDescription('PIX ENVIADO   Messalina Hotel SC LTDA'),
    ).toBe('Messalina Hotel SC');

    expect(
      cleanTransactionDescription('Compra no débito|CINEMARK TATUAPE II'),
    ).toBe('Cinemark Tatuape II');
  });

  it('preserves refund and reversal context while extracting counterparty', () => {
    expect(
      cleanTransactionDescription(
        'Reembolso recebido pelo Pix|UBER DO BRASIL TECNOLOGIA LTDA.',
      ),
    ).toBe('Reembolso · Uber');

    expect(
      cleanTransactionDescription('PIX DEVOLVIDO   UBER DO BRASIL TECNOLOGIA'),
    ).toBe('Reembolso · Uber');

    expect(
      cleanTransactionDescription('Estorno - compra no débito'),
    ).toBe('Estorno - compra no débito');
  });

  it('handles bare generic Pix descriptions and canonical card aliases', () => {
    expect(cleanTransactionDescription('Transferência enviada pelo Pix')).toBe('Pix enviado');
    expect(cleanTransactionDescription('Transferência recebida pelo Pix')).toBe('Pix recebido');
    expect(cleanTransactionDescription('AmazonPrimeBR')).toBe('Amazon Prime');
    expect(cleanTransactionDescription('MP*MELIMAIS')).toBe('Meli+');
    expect(cleanTransactionDescription('Uber *One Membership U')).toBe('Uber One');
    expect(
      cleanTransactionDescription('Compra no débito|UBER UBER *TRIP HELP.U'),
    ).toBe('Uber');
  });

  it('is idempotent and leaves clean user-written descriptions untouched', () => {
    const cleanSamples = [
      'Almoço com amigos',
      'Academia Bairro',
      'Google One',
      'Qobuz',
      'Salário',
      'Enel (Eletropaulo)',
      'Sabesp',
      'Vivo',
      'Reembolso · Uber',
    ];
    for (const sample of cleanSamples) {
      expect(cleanTransactionDescription(sample)).toBe(sample);
      expect(hasRawBankBoilerplate(sample)).toBe(false);
    }

    const raw =
      'Transferência enviada pelo Pix|ELETROPAULO METROPOLITANA ELETRICIDADE DE SAO PAULO S A';
    expect(hasRawBankBoilerplate(raw)).toBe(true);
    const once = cleanTransactionDescription(raw);
    expect(cleanTransactionDescription(once)).toBe(once);
    expect(hasRawBankBoilerplate(once)).toBe(false);
  });
});
