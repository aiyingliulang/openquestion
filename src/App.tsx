import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { ConnectionProvider, WalletProvider, useAnchorWallet, useConnection, useWallet } from '@solana/wallet-adapter-react';
import { WalletAdapterNetwork } from '@solana/wallet-adapter-base';
import { PhantomWalletAdapter } from '@solana/wallet-adapter-phantom';
import { SolflareWalletAdapter } from '@solana/wallet-adapter-solflare';
import { decodeName, type PmAmmClient, type SwapDirection } from '@pm-amm/sdk';
import { PublicKey } from '@solana/web3.js';
import { amount, balancesFor, claimTestFunds, clientFor, demoWallet, explorer, listMarkets, mint, percentage, rawAmount, rpc, unit, verifyDevnet, type Balances, type Market } from './chain';
import { getPositions, loadReceipts, reconcile, saveReceipts, type Receipt } from './positions';
import { marketState, minOutput, quoteSwap } from './vendor/pm-amm-helpers';
import './style.css';

type View = 'Markets' | 'Create' | 'Positions';
type Side = 'yes' | 'no';
type ReportAction = (label: string, action: () => Promise<string | undefined>) => Promise<void>;
type SignMarketAction = (market: Market, label: string, send: (client: PmAmmClient) => Promise<string>, record?: boolean) => void;

const titleFor = (market: Market) => decodeName(market.account.name) || 'Untitled question';
const compact = (address: PublicKey) => {
  const key = address.toBase58();
  return `${key.slice(0, 5)}…${key.slice(-4)}`;
};
const deadline = (market: Market) => new Date(1000 * market.account.endTs.toNumber()).toLocaleString();
const msg = (error: unknown) => error instanceof Error ? error.message : 'Request failed.';
const configuration = { commitment: 'confirmed' } as const;

function Root() {
  const wallets = useMemo(() => [new PhantomWalletAdapter(), new SolflareWalletAdapter({ network: WalletAdapterNetwork.Devnet })], []);
  return <ConnectionProvider endpoint={rpc} config={configuration}>
    <WalletProvider wallets={wallets} onError={error => window.dispatchEvent(new CustomEvent('openquestion.wallet-error', { detail: error.message }))}>
      <Application />
    </WalletProvider>
  </ConnectionProvider>;
}

function Application() {
  const { connection } = useConnection();
  const adapter = useWallet();
  const external = useAnchorWallet();
  const [demo, setDemo] = useState<ReturnType<typeof demoWallet>>();
  const wallet = demo ?? external;
  const owner = wallet?.publicKey;
  const reader = useMemo(() => clientFor(connection), [connection]);
  const signer = useMemo(() => wallet ? clientFor(connection, wallet) : null, [connection, wallet]);
  const [view, setView] = useState<View>('Markets');
  const [markets, setMarkets] = useState<Market[]>([]);
  const [selected, setSelected] = useState<string>(() => new URLSearchParams(location.search).get('market') ?? '');
  const [snapshot, setSnapshot] = useState<{ owner: string; balance: Balances }>();
  const balance = snapshot?.owner === owner?.toBase58() ? snapshot?.balance : undefined;
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [readError, setReadError] = useState('');
  const [balanceError, setBalanceError] = useState('');
  const [receiptError, setReceiptError] = useState('');
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState<{ message: string; error?: boolean; signature?: string }>();
  const [showWallets, setShowWallets] = useState(false);
  const activeAction = useRef(false);
  const listInFlight = useRef<Promise<void> | null>(null);

  const refreshMarkets = useCallback(async (afterWrite = false) => {
    if (listInFlight.current) {
      if (!afterWrite) return listInFlight.current;
      await listInFlight.current;
    }
    const request = (async () => {
      try {
        await verifyDevnet(connection);
        setMarkets(await listMarkets(reader));
        setLoaded(true);
        setReadError('');
      } catch (error) {
        setReadError(msg(error));
      }
    })();
    listInFlight.current = request;
    await request;
    if (listInFlight.current === request) listInFlight.current = null;
  }, [connection, reader]);

  const refreshBalance = useCallback(async (address: PublicKey) => {
    try {
      const latest = await balancesFor(connection, address);
      setSnapshot({ owner: address.toBase58(), balance: latest });
      setBalanceError('');
      return latest;
    } catch (error) {
      setBalanceError(msg(error));
    }
  }, [connection]);

  useEffect(() => {
    void refreshMarkets();
    const poll = window.setInterval(() => {
      if (!document.hidden && !activeAction.current) void refreshMarkets();
    }, 30_000);
    return () => clearInterval(poll);
  }, [refreshMarkets]);

  useEffect(() => {
    if (!owner) {
      setSnapshot(undefined);
      setReceipts([]);
      setBalanceError('');
      return;
    }
    setReceipts(loadReceipts(owner));
    if (!activeAction.current) void refreshBalance(owner);
    const poll = window.setInterval(() => {
      if (!document.hidden && !activeAction.current) void refreshBalance(owner);
    }, 30_000);
    return () => clearInterval(poll);
  }, [owner, refreshBalance]);

  useEffect(() => {
    const providerError = (event: Event) => setNotice({ error: true, message: (event as CustomEvent<string>).detail });
    window.addEventListener('openquestion.wallet-error', providerError);
    return () => window.removeEventListener('openquestion.wallet-error', providerError);
  }, []);

  // Selecting a second wallet can update the adapter after React commits.
  const pendingConnection = useRef('');
  useEffect(() => {
    if (adapter.wallet?.adapter.name === pendingConnection.current && !adapter.connected && !adapter.connecting) {
      pendingConnection.current = '';
      void adapter.connect().catch(error => setNotice({ message: msg(error), error: true }));
    }
  }, [adapter]);

  const run: ReportAction = async (label, action) => {
    if (activeAction.current) return;
    activeAction.current = true;
    setBusy(label);
    setNotice(undefined);
    try {
      await verifyDevnet(connection);
      const signature = await action();
      setNotice({ message: label, signature });
    } catch (error) {
      setNotice({ message: msg(error), error: true });
    } finally {
      activeAction.current = false;
      setBusy('');
    }
  };

  function openMarket(address: string) {
    setSelected(address);
    const url = new URL(location.href);
    if (address) url.searchParams.set('market', address);
    else url.searchParams.delete('market');
    history.replaceState(null, '', url);
    setView('Markets');
  }

  function startDemo() {
    void run('Demo wallet ready', async () => {
      const next = demoWallet();
      setDemo(next);
      setShowWallets(false);
      const current = await refreshBalance(next.publicKey);
      if (!current) throw new Error('Demo wallet opened. Refresh balances before requesting funds.');
      if ((current.tokens.get(mint.toBase58()) ?? 0) < unit) {
        try {
          return await claimTestFunds(connection, next.publicKey);
        } finally {
          await refreshBalance(next.publicKey);
        }
      }
    });
  }

  function fund() {
    if (!owner) return;
    void run('Test funds received', async () => {
      try {
        return await claimTestFunds(connection, owner);
      } finally {
        await refreshBalance(owner);
      }
    });
  }

  const signMarket: SignMarketAction = (market, label, send, record = false) => {
    if (!signer || !owner) return;
    void run(label, async () => {
      const signature = await send(signer);
      if (record) {
        try {
          const pending = saveReceipts(owner, [{ market: market.publicKey.toBase58(), signature }]);
          setReceipts(pending);
          setReceipts(await reconcile(connection, owner, markets, pending));
          setReceiptError('');
        } catch {
          setReceiptError('Some confirmed receipts are still syncing. Refresh positions to try again.');
        }
      }
      await Promise.all([refreshBalance(owner), refreshMarkets(true)]);
      return signature;
    });
  };

  const market = markets.find(item => item.publicKey.toBase58() === selected);
  const mockUsdc = balance?.tokens.get(mint.toBase58()) ?? 0;
  return <>
    <header className="site-header">
      <div className="shell header-inner">
        <button className="wordmark" onClick={() => openMarket('')}><span className="mark" aria-hidden="true">?</span>OpenQuestion</button>
        <nav aria-label="Main navigation">
          {(['Markets', 'Create', 'Positions'] as const).map(tab => <button
            key={tab} className={view === tab ? 'active' : ''} aria-current={view === tab ? 'page' : undefined}
            onClick={() => tab === 'Markets' ? openMarket('') : setView(tab)}>{tab}</button>)}
        </nav>
        <div className="network"><i /> Solana devnet</div>
      </div>
    </header>
    <main className="shell">
      <section className="wallet-strip" aria-label="Wallet">
        {owner ? <>
          <span className="wallet-caption"><strong>{demo ? 'Demo wallet' : adapter.wallet?.adapter.name}</strong>
            <a href={explorer(owner.toBase58(), 'address')} target="_blank" rel="noreferrer">{compact(owner)}</a>
          </span>
          <span className="balance" aria-label="Wallet balance">
            {balance ? <>{amount(mockUsdc)} mUSDC <b>·</b> {balance.sol.toFixed(4)} SOL</> : 'Reading balance…'}
          </span>
          <button className="text-action" disabled={!!busy} onClick={fund}>Get test funds</button>
          <button className="text-action" onClick={() => {
            void navigator.clipboard.writeText(owner.toBase58()).then(
              () => setNotice({ message: 'Wallet address copied' }),
              () => setNotice({ error: true, message: 'Open the address on Explorer to copy it.' }),
            );
          }}>Copy address</button>
          <a className="text-action" href="https://faucet.solana.com/" target="_blank" rel="noreferrer">Get devnet SOL ↗</a>
          <button className="text-action" disabled={!!busy} onClick={() => {
            if (demo) setDemo(undefined);
            else void adapter.disconnect();
          }}>{demo ? 'Exit demo' : 'Disconnect'}</button>
        </> : <>
          <span className="wallet-caption"><strong>Test funds only</strong><span>Try it with a browser-generated demo wallet.</span></span>
          <button className="primary small" onClick={startDemo} disabled={!!busy || adapter.connecting}>Try demo</button>
          <button className="secondary small" aria-expanded={showWallets} disabled={!!busy || adapter.connecting}
            onClick={() => setShowWallets(!showWallets)}>Connect wallet</button>
        </>}
      </section>
      {showWallets && !owner && <div className="wallet-options">
        <p>Switch your wallet to Solana devnet before connecting.</p>
        {adapter.wallets.filter(entry => ['Phantom', 'Solflare'].includes(entry.adapter.name)).map(entry => <button className="secondary small"
          key={entry.adapter.name} disabled={adapter.connecting} onClick={() => {
            if (adapter.wallet?.adapter.name === entry.adapter.name) void adapter.connect().catch(error => setNotice({ message: msg(error), error: true }));
            else {
              pendingConnection.current = entry.adapter.name;
              adapter.select(entry.adapter.name);
            }
          }}>{entry.adapter.name}</button>)}
      </div>}
      <div aria-live="polite">
        {busy && <div className="status">Working on devnet…</div>}
        {notice && <div className={`status ${notice.error ? 'error' : 'success'}`}>
          <span>{notice.message}</span>
          {notice.signature && <a href={explorer(notice.signature)} target="_blank" rel="noreferrer">View transaction ↗</a>}
        </div>}
        {balanceError && <div className="status error">Balance refresh failed. {balanceError}</div>}
        {owner && balance?.sol === 0 && <div className="status">
          Copy the wallet address and use the devnet SOL faucet to cover transaction fees and rent.
          <button className="text-action" disabled={!!busy} onClick={() => void refreshBalance(owner)}>Refresh balance</button>
        </div>}
      </div>

      {view === 'Markets' && (market ? <MarketDetail key={selected} market={market} balance={balance}
        owner={owner} busy={!!busy} onRefresh={() => void refreshMarkets()} onBack={() => openMarket('')} sign={signMarket} /> : <>
        {selected && loaded && <div className="status error">That market is unavailable on this devnet deployment.</div>}
        <MarketDirectory markets={markets} loaded={loaded} error={readError} select={openMarket} refresh={refreshMarkets}
          create={() => setView('Create')} />
      </>)}
      {view === 'Create' && <CreateMarket balance={balance} busy={!!busy} run={run} signer={signer}
        onCreated={async address => {
          const created = await reader.fetchMarket(new PublicKey(address)).catch(() => null);
          if (created) setMarkets(previous => [{ publicKey: new PublicKey(address), account: created }, ...previous.filter(item => item.publicKey.toBase58() !== address)]);
          openMarket(address);
          await Promise.all([refreshMarkets(true), owner ? refreshBalance(owner) : undefined]);
        }} />}
      {view === 'Positions' && <Positions markets={markets} balance={balance} receipts={receipts}
        owner={owner} select={openMarket} error={receiptError} busy={!!busy} refresh={() => {
          if (!owner) return;
          void run('Positions refreshed', async () => {
            await Promise.all([refreshMarkets(), refreshBalance(owner)]);
            setReceipts(await reconcile(connection, owner, markets, loadReceipts(owner)));
            setReceiptError('');
            return undefined;
          });
        }} />}
    </main>
    <footer className="shell footer"><span>OpenQuestion · Solana devnet</span><span>Markets powered by Predict pm-AMM</span></footer>
  </>;
}

function MarketDirectory({ markets, loaded, error, select, refresh, create }: {
  markets: Market[]; loaded: boolean; error: string; select: (address: string) => void;
  refresh: () => void; create: () => void;
}) {
  const [filter, setFilter] = useState<'Open' | 'Resolved' | 'All'>('Open');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(12);
  const now = Date.now() / 1000;
  const visible = markets.filter(item => {
    const { account } = item;
    const open = !account.resolved && account.endTs.toNumber() > now;
    return (filter === 'All' || (filter === 'Open' ? open : account.resolved))
      && titleFor(item).toLowerCase().includes(query.trim().toLowerCase());
  });
  return <>
    <section className="hero">
      <div><h1>What happens next?</h1><p>Create a yes-or-no market for a question your group wants to answer.</p></div>
      <button className="primary" onClick={create}><span aria-hidden="true">＋</span> Create market</button>
    </section>
    <section className="directory">
      <div className="directory-tools">
        <div className="segments" aria-label="Filter markets">
          {(['Open', 'Resolved', 'All'] as const).map(item => <button key={item} aria-pressed={item === filter}
            onClick={() => { setFilter(item); setLimit(12); }}>{item}</button>)}
        </div>
        <div className="search-tools">
          <input type="search" aria-label="Search questions" placeholder="Search questions" value={query}
            onChange={event => { setQuery(event.target.value); setLimit(12); }} />
          <button className="secondary small" onClick={refresh}>Refresh</button>
        </div>
      </div>
      {error && <p className="status error">Could not refresh markets. {error}</p>}
      {!loaded && !error && <p className="empty">Loading markets from Solana devnet…</p>}
      {loaded && !visible.length && <p className="empty">No markets match this filter.</p>}
      <div className="market-grid">
        {visible.slice(0, limit).map(item => {
          const state = marketState(item.account);
          const id = item.publicKey.toBase58();
          return <button className="market-card" key={id} onClick={() => select(id)}>
            <span className="market-meta">{state.resolved ? `Resolved · ${state.winner?.toUpperCase()}` : state.expired ? 'Awaiting resolution' : `Closes ${deadline(item)}`}</span>
            <strong>{titleFor(item)}</strong>
            <span className="probability" aria-label={`YES ${percentage(state.price)}`}><i style={{ width: percentage(state.price) }} /></span>
            <span className="odds"><span>Yes {percentage(state.price)}</span><span>No {percentage(1 - state.price)}</span></span>
          </button>;
        })}
      </div>
      {visible.length > limit && <button className="secondary load-more" onClick={() => setLimit(limit + 12)}>Load more</button>}
    </section>
  </>;
}

function CreateMarket({ balance, busy, run, signer, onCreated }: {
  balance?: Balances; busy: boolean; run: ReportAction; signer: PmAmmClient | null; onCreated: (address: string) => Promise<void>;
}) {
  const [question, setQuestion] = useState('');
  const defaultDeadline = new Date(Date.now() + 3_600_000);
  const localDeadline = new Date(defaultDeadline.getTime() - defaultDeadline.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  const [closes, setCloses] = useState(localDeadline);
  const [deposit, setDeposit] = useState('50');
  const bytes = new TextEncoder().encode(question.trim()).length;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!signer) return;
    void run('Market creation confirmed', async () => {
      const durationSecs = Math.floor((new Date(closes).getTime() - Date.now()) / 1000);
      const collateral = rawAmount(deposit);
      if (!bytes || bytes > 64) throw new Error('Enter a question of 1–64 UTF-8 bytes.');
      if (!Number.isFinite(durationSecs) || durationSecs < 300) throw new Error('Choose a deadline at least five minutes from now.');
      if (!collateral || collateral > (balance?.tokens.get(mint.toBase58()) ?? 0)) throw new Error('Enter seed liquidity within your mUSDC balance.');
      const result = await signer.send.createMarket({
        name: question.trim(), durationSecs, initialPriceBps: 5000, depositUsdc: collateral / unit,
      });
      await onCreated(result.marketPda);
      return result.signature;
    });
  }

  return <section className="narrow page-section">
    <h1>Create a market</h1>
    <p>Pick a question with a clear yes-or-no answer. As creator, you select the outcome after the deadline.</p>
    <form className="panel form-grid" onSubmit={submit}>
      <label>Question<input placeholder="Will the team ship on Friday?" value={question} onChange={event => setQuestion(event.target.value)} required />
        <small className={bytes > 64 ? 'negative' : ''}>{bytes} / 64 bytes</small></label>
      <div className="outcomes"><span>YES · 50%</span><span>NO · 50%</span></div>
      <label>Closes at (your local time)<input type="datetime-local" value={closes} required onChange={event => setCloses(event.target.value)} /></label>
      <label>Starting liquidity (mUSDC)<input inputMode="decimal" value={deposit} required onChange={event => setDeposit(event.target.value)} />
        <small>Seed liquidity goes into the pm-AMM pool. Creation also costs test SOL for account rent.</small></label>
      <button className="primary" disabled={!signer || !balance || busy || bytes > 64}>Create market</button>
      {!signer && <small>Start a demo or connect a wallet to create your question.</small>}
    </form>
  </section>;
}

function MarketDetail({ market, balance, owner, busy, sign, onBack, onRefresh }: {
  market: Market; balance?: Balances; owner?: PublicKey; busy: boolean; sign: SignMarketAction; onBack: () => void; onRefresh: () => void;
}) {
  const [side, setSide] = useState<Side>('yes');
  const [trade, setTrade] = useState<'Buy' | 'Sell'>('Buy');
  const [input, setInput] = useState('5');
  const [pairInput, setPairInput] = useState('1');
  const [winner, setWinner] = useState<Side | ''>('');
  const { account, publicKey } = market;
  const state = marketState(account);
  const raw = rawAmount(input);
  const yes = balance?.tokens.get(account.yesMint.toBase58()) ?? 0;
  const no = balance?.tokens.get(account.noMint.toBase58()) ?? 0;
  const volume = trade === 'Buy' ? balance?.tokens.get(mint.toBase58()) ?? 0 : side === 'yes' ? yes : no;
  const direction: SwapDirection = trade === 'Buy' ? side === 'yes' ? 'usdcToYes' : 'usdcToNo' : side === 'yes' ? 'yesToUsdc' : 'noToUsdc';
  const quote = raw && state.lEff > 0 && !state.expired && !state.resolved ? quoteSwap(account, direction, raw) : null;
  const minimum = quote ? minOutput(quote) : 0;
  const canTrade = owner && !busy && minimum > 0 && raw <= volume;
  const pairRaw = rawAmount(pairInput);
  const canResolve = owner?.equals(account.authority) && state.expired && !state.resolved;
  const winningBalance = state.winner === 'yes' ? yes : no;

  return <section className="page-section">
    <div className="detail-nav"><button className="text-action" onClick={onBack}>← All markets</button>
      <button className="secondary small" onClick={onRefresh} disabled={busy}>Refresh market</button></div>
    <div className="detail-grid">
      <div>
        <span className="market-meta">{state.resolved ? `Resolved · ${state.winner?.toUpperCase()}` : state.expired ? 'Awaiting creator resolution' : 'Open for trading'}</span>
        <h1>{titleFor(market)}</h1>
        <p>Closes {deadline(market)}</p>
        <div className="detail-odds"><div><small>YES</small><strong>{percentage(state.price)}</strong></div><div><small>NO</small><strong>{percentage(1 - state.price)}</strong></div></div>
        <div className="market-notes">
          <p>Creator <a href={explorer(account.authority.toBase58(), 'address')} target="_blank" rel="noreferrer">{compact(account.authority)} ↗</a> chooses the winning answer after the deadline.</p>
          <a href={explorer(publicKey.toBase58(), 'address')} target="_blank" rel="noreferrer">Market on Solana Explorer ↗</a>
        </div>
        {owner && <div className="panel payout">
          <h2>Redeem &amp; resolve</h2>
          <p>Your tokens · {amount(yes)} YES / {amount(no)} NO</p>
          {canResolve && <form className="inline-form" onSubmit={event => {
            event.preventDefault();
            if (winner) sign(market, `Resolved ${winner.toUpperCase()}`, client => client.send.resolveMarket(publicKey, winner));
          }}>
            <label>Winning answer<select value={winner} required onChange={event => setWinner(event.target.value as Side | '')}>
              <option value="">Select outcome</option><option value="yes">YES</option><option value="no">NO</option>
            </select></label>
            <button className="primary small" disabled={!winner || busy}>Resolve market</button>
          </form>}
          {state.resolved ? <button className="primary small" disabled={busy || !winningBalance}
            onClick={() => sign(market, 'Winnings claimed', client => client.send.claimWinnings(publicKey), true)}>Claim {amount(winningBalance)} mUSDC</button>
            : <form className="inline-form" onSubmit={event => {
              event.preventDefault();
              sign(market, 'Token pairs redeemed', client => client.send.redeemPair(publicKey, pairRaw), true);
            }}>
              <label>Matched YES + NO pairs<input value={pairInput} inputMode="decimal" onChange={event => setPairInput(event.target.value)} /></label>
              <button className="secondary small" disabled={busy || !pairRaw || pairRaw > Math.min(yes, no)}>Redeem pairs</button>
            </form>}
          <small>One matched pair before resolution, or one winning token after resolution, pays 1 mUSDC.</small>
        </div>}
      </div>
      <section className="panel trade-ticket">
        <h2>Trade</h2>
        {state.expired || state.resolved ? <p>Trading closed at the deadline.</p> : state.lEff <= 0 ? <p>This market has no trading liquidity yet.</p> :
          <form className="form-grid" onSubmit={event => {
            event.preventDefault();
            if (!canTrade) return;
            sign(market, `${trade} ${side.toUpperCase()} confirmed`, async client => {
              const current = await client.fetchMarket(publicKey);
              if (!current) throw new Error('The market is no longer available.');
              if (quoteSwap(current, direction, raw).out < minimum) throw new Error('The price moved past your minimum. Refresh the market and retry.');
              return client.send.swap(publicKey, direction, raw, minimum);
            }, true);
          }}>
            <div className="segments" aria-label="Trade action">
              {(['Buy', 'Sell'] as const).map(item => <button type="button" aria-pressed={trade === item} key={item} onClick={() => setTrade(item)}>{item}</button>)}
            </div>
            <div className="outcomes outcome-buttons" aria-label="Outcome">
              {(['yes', 'no'] as const).map(item => <button type="button" aria-pressed={side === item} key={item} onClick={() => setSide(item)}>{item.toUpperCase()}</button>)}
            </div>
            <label>Amount in ({trade === 'Buy' ? 'mUSDC' : side.toUpperCase()})<input inputMode="decimal" value={input} onChange={event => setInput(event.target.value)} />
              {owner && <small>{amount(volume)} available</small>}</label>
            <dl><div><dt>Estimated out</dt><dd>{quote ? amount(quote.out) : '—'} {trade === 'Buy' ? side.toUpperCase() : 'mUSDC'}</dd></div>
              <div><dt>Minimum out</dt><dd>{minimum ? amount(minimum) : '—'}</dd></div>
              <div><dt>pm-AMM fee</dt><dd>{quote ? amount(quote.fee) : '—'} mUSDC</dd></div></dl>
            <button className="primary" disabled={!canTrade}>{trade} {side.toUpperCase()}</button>
            <small>{owner ? 'Includes 1% quote tolerance. Solana fees are paid in test SOL.' : 'Start a demo or connect a wallet to trade.'}</small>
          </form>}
      </section>
    </div>
  </section>;
}

function Positions({ markets, balance, receipts, owner, busy, error, select, refresh }: {
  markets: Market[]; balance?: Balances; receipts: Receipt[]; owner?: PublicKey; busy: boolean;
  error: string; select: (address: string) => void; refresh: () => void;
}) {
  const positions = balance ? getPositions(markets, balance, receipts) : [];
  return <section className="page-section">
    <div className="listing-heading"><div><h1>Positions</h1><p>Outcome balances and estimated trading P&amp;L in mUSDC.</p></div>
      {owner && <button className="secondary" disabled={busy} onClick={refresh}>Refresh positions</button>}</div>
    {error && <p className="status error">{error}</p>}
    {!owner ? <p className="empty">Start a demo or connect a wallet to view positions.</p>
      : !balance ? <p className="empty">Loading your token balances…</p>
      : !positions.length ? <p className="empty">Your positions will appear after your first trade.</p>
      : <div className="table-wrap"><table>
        <thead><tr><th>Market</th><th>YES</th><th>NO</th><th>Est. value</th><th>Trading P&amp;L</th></tr></thead>
        <tbody>{positions.map(row => <tr key={row.market.publicKey.toBase58()}>
          <td><button className="text-action" onClick={() => select(row.market.publicKey.toBase58())}>{titleFor(row.market)}</button></td>
          <td>{amount(row.yes)}</td><td>{amount(row.no)}</td><td>{amount(row.value)}</td>
          <td className={row.pnl === null ? '' : row.pnl < 0 ? 'negative' : 'positive'}>
            {row.pnl === null ? 'Cost basis unavailable' : `${row.pnl > 0 ? '+' : ''}${amount(row.pnl)}`}
          </td>
        </tr>)}</tbody>
      </table></div>}
    <p className="fine-print">Value uses current marginal prices or the resolved payout. P&amp;L uses confirmed trades and redemptions recorded in this browser, excluding SOL fees and liquidity-provider returns.</p>
  </section>;
}

createRoot(document.getElementById('root')!).render(<Root />);
