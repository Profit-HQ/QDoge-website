# QDogE — Official Website
This is the official website for **QDogE**, built with **Next.js**, **Tailwind CSS**, and a clean, modern UI.  
The site provides token information, documentation, roadmap details, and links to community resources.

<img src="https://media.discordapp.net/attachments/1400930570061742122/1440893985949351948/qdoge_fetch_sign.png?ex=691fd098&is=691e7f18&hm=09ebb246e70b76f06f080bb1f420c6441323ef6141fd19720825e1d11a4f8a13&=&format=webp&quality=lossless&width=847&height=847" width="800" />

## 📖 Documentation

Official QDogE docs:  
https://docs.google.com/document/d/1UpdxkUZIOlwcaCi3QlRyy2OKLt6D_u-UcK909V6oGIw


## Profit HQ historical dividends

The original `/dividends` comparison is preserved. `/dividends/history` adds
project and epoch statistics; `/dividends/wallet` provides address search,
historical holdings, per-project totals, filters, and CSV export.
`/dividends/payouts?epoch=240&project=qpump` opens an epoch's recipients,
sorted by descending payout within each currency. Epoch table links and chart
bars preserve the selected project. `/dividends/leaderboard` ranks wallets by
all-time dividends with project and payout-currency filters, project breakdowns,
wallet search, pagination, and CSV export. Wallet links open address history
directly. QUBIC and QDOGE are never added together for rankings.

The site reads static JSON from `public/data/profit-hq/`. Keep the epoch records,
wallet files, leaderboard, summary and balance snapshot together. Wallet search
loads only the file for the first letter of an address. Run `npm run dividends:test`
to check the public indexes and payout rules with Python 3.12.

QRAFFLE separates shareholder and DAO rewards by currency. Epoch 0 covers
undated historical extras. Wallets with multiple NFTs have one transfer per NFT.
The UI groups them by epoch and displays their rarity counts. QDOGE staking
shows the active balance at payout. Unstake requests reduce that balance
immediately. Reward multipliers affect the payout only.

### Automatic dividend updates

`npm run dividends:sync` checks the BOB node and appends the next closed epoch
to the published history. It exits without writing while that epoch is open.
Run `npm run dividends:test` after a local sync. The default BOB nodes are
`91.210.226.133`, `217.154.168.194` and `23.88.1.189` on port 40420 over HTTP.
Set `BOB_URL` to a comma-separated list of trusted URLs to override the list.
The sync skips offline and lagging nodes. It retries the complete epoch on
another node if logs or balances fail validation. NFT queries can use another
node in the matching epoch. An open epoch such as 244 supplies the snapshot
for the preceding closed epoch 243.

After merge, `.github/workflows/dividends.yml` runs on the default branch
on Wednesdays at :17 and :47 from 12 to 18 UTC, and daily at 03:17 UTC.
Additional checks run at 00:37, 06:37, 12:37 and 18:37 UTC on Thursdays and Fridays.
It can also run via workflow_dispatch. Configure the repository variable
`BOB_URL` to override the endpoint. The workflow needs Actions enabled and
permission to push generated data to the default branch. The site's deployment
must pick up the resulting commit. GitHub does not trigger other push workflows
for commits made with the built-in Actions token.

The sync checks the END_EPOCH log range, groups outgoing QU and asset transfers
(types 0 and 2), and uses QRAFFLE events (type 6) to separate prizes, fees and
distributions. QPAY ownership changes and QDOGE deposits and unstake requests
are replayed from the previous snapshot. Keep `balances.json` with the indexes
to preserve balances that earned no payout.

QTREAT combines token and NFT rewards. The sync reads GetNftInfo for the
last closed epoch, assigns whole units at the minimum payment to NFTs on
mixed wallets and credits the remainder to QTREAT. NFT-only wallets retain
their entire payment.

Starting with reward epoch 243, the sync also checks the following epoch
for QDOGE transfers from the issuer via QUTIL TransferSharesToManyV1.
Only a complete set matching all five rarity counts is added. Repeated
payments to one wallet count individually. The sync checks for missing
airdrops even when there is no new END_EPOCH and leaves completed sets intact.
Run `npm run dividends:sync -- --verify 242` to replay epoch 242 during epoch
243 without writing. For an older epoch, supply `--nfts path.json` with
`{"epoch":242,"counts":{"WALLET":9}}` including all 200 NFTs for that epoch.
If several epochs were missed, sync them in order with the matching snapshots.
An incomplete or unsupported distribution fails the workflow before commit.

## Getting Started

Run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

