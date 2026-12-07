// A fresh, in-memory devnet signer. No existing wallet files are read.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { transformSync } = require('esbuild');
const { AnchorProvider, Wallet } = require('@anchor-lang/core');
const { PmAmmClient } = require('@pm-amm/sdk');
const { Connection, Keypair, PublicKey } = require('@solana/web3.js');
const { getAssociatedTokenAddressSync } = require('@solana/spl-token');
const deployment = require('../src/deployment.json');
const helper = { exports: {} };
new Function('require', 'module', 'exports', transformSync(
  fs.readFileSync(require.resolve('../src/vendor/pm-amm-helpers.ts'), 'utf8'),
  { loader: 'ts', format: 'cjs' },
).code)(require, helper, helper.exports);
const { quoteSwap, minOutput } = helper.exports;

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function main() {
  const conn = new Connection(process.env.DEVNET_RPC || deployment.rpc, 'confirmed');
  assert.equal(await conn.getGenesisHash(), deployment.genesis);
  const signer = Keypair.generate();
  const owner = signer.publicKey;
  const program = new PublicKey(deployment.program);
  const mint = new PublicKey(deployment.mint);
  const client = PmAmmClient.fromProvider(
    new AnchorProvider(conn, new Wallet(signer), { commitment: 'confirmed', preflightCommitment: 'confirmed' }),
    program,
    mint,
  );
  assert((await conn.getAccountInfo(program))?.executable);
  const markets = await client.fetchAllMarkets(443);
  assert(markets.length > 0);
  console.log('Discovered markets', markets.length, '· signer', owner.toBase58());

  const response = await fetch(deployment.faucet, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ wallet: owner.toBase58() }),
  });
  const funded = await response.json();
  assert(response.ok, `Faucet HTTP ${response.status} · Retry-After: ${response.headers.get('Retry-After') ?? 'unavailable'} · ${JSON.stringify(funded)}`);
  console.log('Faucet', funded);
  assert.equal((await conn.confirmTransaction(funded.signature, 'confirmed')).value.err, null);
  const minLamports = 45_000_000;
  if (await conn.getBalance(owner) < minLamports) {
    console.log('The wallet needs devnet SOL. Send test SOL to', owner.toBase58(),
      'using https://faucet.solana.com/. Waiting up to five minutes.');
    const fundsDeadline = Date.now() + 300_000;
    while (Date.now() < fundsDeadline && await conn.getBalance(owner) < minLamports) {
      await delay(10_000);
    }
    assert(await conn.getBalance(owner) >= minLamports, 'The test wallet still has insufficient devnet SOL.');
  }
  const tokenBalance = async token => {
    const ata = getAssociatedTokenAddressSync(token, owner);
    const tokenAccount = await conn.getParsedAccountInfo(ata);
    return BigInt(tokenAccount.value?.data.parsed.info.tokenAmount.amount ?? '0');
  };
  const before = await tokenBalance(mint);
  const created = await client.send.createMarket({
    name: 'OpenQuestion devnet check ' + new Date().toISOString().slice(11, 19) + '?',
    durationSecs: 305, depositUsdc: 50, initialPriceBps: 5000,
  });
  console.log('Created', created);
  const market = new PublicKey(created.marketPda);
  const yesMint = client.yesMint(market);
  const noMint = client.noMint(market);
  const swap = async (dir, amount) => {
    const marketAccount = await client.fetchMarket(market);
    const quote = quoteSwap(marketAccount, dir, amount);
    const result = await client.send.swap(market, dir, amount, minOutput(quote));
    console.log(dir, result);
  };
  await swap('usdcToYes', 5_000_000);
  const yes = await tokenBalance(yesMint);
  assert(yes > 1_000_000n);
  await swap('usdcToNo', 3_000_000);
  assert(await tokenBalance(noMint) > 1_000_000n);
  await swap('yesToUsdc', 1_000_000);
  await swap('noToUsdc', 1_000_000);
  assert.equal(await tokenBalance(yesMint), yes - 1_000_000n);
  const pairedBalance = await tokenBalance(mint);
  const pair = await client.send.redeemPair(market, 500_000);
  assert.equal(await tokenBalance(mint), pairedBalance + 500_000n);
  console.log('Redeemed pair', pair);
  const marketAccount = await client.fetchMarket(market);
  console.log('Positions raw', String(await tokenBalance(yesMint)), String(await tokenBalance(noMint)),
    'collateral change', String((await tokenBalance(mint)) - before));
  const remaining = 1000 * (marketAccount.endTs.toNumber() + 3) - Date.now();
  if (remaining > 0) await delay(remaining);
  console.log('Resolved', await client.send.resolveMarket(market, 'yes'));
  const winningBalance = await tokenBalance(yesMint);
  const collateral = await tokenBalance(mint);
  console.log('Claimed', await client.send.claimWinnings(market));
  assert.equal(await tokenBalance(mint), collateral + winningBalance);
  assert.equal(await tokenBalance(yesMint), 0n);
  console.log('Devnet lifecycle passed');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
