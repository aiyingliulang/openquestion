import type { Connection, PublicKey } from '@solana/web3.js';
import { mint, type Market, type Balances } from './chain';
import { marketState } from './vendor/pm-amm-helpers';

export type Receipt = {
  signature: string;
  market: string;
  deltas?: { collateral: number; yes: number; no: number };
};

const historyKey = (owner: PublicKey) => `openquestion.devnet.receipts.${owner.toBase58()}`;

export function loadReceipts(owner: PublicKey): Receipt[] {
  try {
    return JSON.parse(localStorage.getItem(historyKey(owner)) || '[]');
  } catch {
    return [];
  }
}

export function saveReceipts(owner: PublicKey, receipts: Receipt[]) {
  const merged = new Map(loadReceipts(owner).map(receipt => [receipt.signature, receipt]));
  for (const receipt of receipts) {
    if (receipt.deltas || !merged.has(receipt.signature)) merged.set(receipt.signature, receipt);
  }
  const result = Array.from(merged.values());
  localStorage.setItem(historyKey(owner), JSON.stringify(result));
  return result;
}

export async function reconcile(
  connection: Connection, owner: PublicKey, markets: Market[], receipts: Receipt[],
) {
  const updated: Receipt[] = [];
  for (const receipt of receipts) {
    if (receipt.deltas) continue;
    const market = markets.find(item => item.publicKey.toBase58() === receipt.market);
    if (!market) continue;
    const transaction = await connection.getTransaction(receipt.signature, {
      commitment: 'confirmed', maxSupportedTransactionVersion: 0,
    });
    const meta = transaction?.meta;
    if (!meta || meta.err || !meta.preTokenBalances || !meta.postTokenBalances) continue;
    const delta = (address: PublicKey) => {
      const sum = (rows: NonNullable<typeof meta.preTokenBalances> | null | undefined) => (rows ?? [])
        .filter(row => row.mint === address.toBase58() && row.owner === owner.toBase58())
        .reduce((total, row) => total + Number(row.uiTokenAmount.amount), 0);
      return sum(meta.postTokenBalances) - sum(meta.preTokenBalances);
    };
    updated.push({
      ...receipt,
      deltas: { collateral: delta(mint), yes: delta(market.account.yesMint), no: delta(market.account.noMint) },
    });
  }
  return saveReceipts(owner, updated);
}

export function getPositions(markets: Market[], balances: Balances, receipts: Receipt[]) {
  return markets.flatMap(market => {
    const { account, publicKey } = market;
    const yes = balances.tokens.get(account.yesMint.toBase58()) ?? 0;
    const no = balances.tokens.get(account.noMint.toBase58()) ?? 0;
    const fills = receipts.filter(receipt => receipt.market === publicKey.toBase58());
    if (!yes && !no && !fills.length) return [];
    const state = marketState(account);
    const value = Math.round(yes * state.price + no * (1 - state.price));
    const totals = fills.reduce((sum, fill) => ({
      yes: sum.yes + (fill.deltas?.yes ?? 0),
      no: sum.no + (fill.deltas?.no ?? 0),
      collateral: sum.collateral + (fill.deltas?.collateral ?? 0),
    }), { yes: 0, no: 0, collateral: 0 });

    const canCalculate = fills.length && fills.every(fill => fill.deltas)
      && totals.yes === yes && totals.no === no;
    const pnl = canCalculate ? value + totals.collateral : null;
    return [{ market, yes, no, value, pnl }];
  });
}
