/// <reference types="vite/client" />
import { AnchorProvider } from '@anchor-lang/core';
import { PmAmmClient, type MarketAccount } from '@pm-amm/sdk';
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { Connection, Keypair, PublicKey, Transaction, VersionedTransaction } from '@solana/web3.js';
import deployment from './deployment.json';

export const program = new PublicKey(deployment.program);
export const mint = new PublicKey(deployment.mint);
export const rpc = import.meta.env.VITE_DEVNET_RPC || deployment.rpc;
export const unit = 1_000_000;
export const explorer = (id: string, kind = 'tx') => `https://explorer.solana.com/${kind}/${id}?cluster=devnet`;
const demoStorage = 'openquestion.devnet.demo.v1';

type Wallet = AnchorProvider['wallet'];
export type Market = { publicKey: PublicKey; account: MarketAccount };
export type Balances = { sol: number; tokens: Map<string, number> };

export async function verifyDevnet(connection: Connection) {
  if (await connection.getGenesisHash() !== deployment.genesis) {
    throw new Error('This RPC is not Solana devnet. Check VITE_DEVNET_RPC.');
  }
}

export function clientFor(connection: Connection, wallet?: Wallet) {
  if (!wallet) return PmAmmClient.readOnly(connection, program, mint);
  return PmAmmClient.fromProvider(
    new AnchorProvider(connection, wallet, { commitment: 'confirmed', preflightCommitment: 'confirmed' }),
    program,
    mint,
  );
}

export function demoWallet(): Wallet {
  const existing = localStorage.getItem(demoStorage);
  const key = existing ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(existing))) : Keypair.generate();
  if (!existing) localStorage.setItem(demoStorage, JSON.stringify(Array.from(key.secretKey)));

  function sign<T extends Transaction | VersionedTransaction>(tx: T): T {
    if (tx instanceof VersionedTransaction) tx.sign([key]);
    else tx.partialSign(key);
    return tx;
  }

  return {
    publicKey: key.publicKey,
    signTransaction: async tx => sign(tx),
    signAllTransactions: async txs => txs.map(sign),
  };
}

export async function listMarkets(client: PmAmmClient): Promise<Market[]> {
  const coder = client.program.coder.accounts;
  const accounts = await client.connection.getProgramAccounts(program, {
    filters: [
      { memcmp: coder.memcmp('market') },
      { dataSize: 443 },
      // Anchor discriminator (8) + authority (32) + market ID (8).
      { memcmp: { offset: 48, bytes: mint.toBase58() } },
    ],
  });
  return accounts
    .map(({ pubkey, account }) => ({ publicKey: pubkey, account: coder.decode<MarketAccount>('market', account.data) }))
    .filter(m => m.account.group.equals(PublicKey.default))
    .sort((left, right) => right.account.startTs.toNumber() - left.account.startTs.toNumber());
}

export async function balancesFor(connection: Connection, owner: PublicKey): Promise<Balances> {
  const [lamports, accounts] = await Promise.all([
    connection.getBalance(owner),
    connection.getParsedTokenAccountsByOwner(owner, { programId: TOKEN_PROGRAM_ID }),
  ]);
  const tokens = new Map<string, number>();
  for (const { pubkey, account } of accounts.value) {
    const info = account.data.parsed.info;
    if (info.tokenAmount.decimals !== 6) continue;
    const tokenMint = new PublicKey(info.mint);
    if (getAssociatedTokenAddressSync(tokenMint, owner).equals(pubkey)) {
      tokens.set(info.mint, Number(info.tokenAmount.amount));
    }
  }
  return { sol: lamports / 1_000_000_000, tokens };
}

export async function claimTestFunds(connection: Connection, owner: PublicKey) {
  const response = await fetch(deployment.faucet, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ wallet: owner.toBase58() }),
  });
  const body = await response.json();
  if (!response.ok || !body.signature) {
    throw new Error(body.error || `Test faucet returned HTTP ${response.status}.`);
  }
  const status = await connection.confirmTransaction(body.signature, 'confirmed');
  if (status.value.err) throw new Error('The test faucet transaction failed.');
  return body.signature as string;
}

export function rawAmount(value: string) {
  if (!/^\d+(\.\d{1,6})?$/.test(value)) return 0;
  const [whole, fraction = ''] = value.split('.');
  const raw = Number(whole) * unit + Number(fraction.padEnd(6, '0'));
  return Number.isSafeInteger(raw) ? raw : 0;
}

export const amount = (raw: number) => (raw / unit).toLocaleString('en-US', { maximumFractionDigits: 6 });
export const percentage = (price: number) => `${(price * 100).toFixed(1)}%`;
