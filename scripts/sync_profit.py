"""Append one validated END_EPOCH to all static dividend indexes."""
import argparse
import hashlib
import json
import re
from collections import Counter
from pathlib import Path

import profit_bob as bob
import profit_history as history
from profit_epoch import parse, regular_bonuses

ROOT = history.ROOT / "public/data/profit-hq"


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def holdings(rows, stream):
    return {r["wallet"]: int(r["balance"]) for r in rows if r["stream"] == stream}


def publish(root, summary, epoch, batch, state, *, airdrop=False):
    records = [row for e in summary["epochs"] for row in read(root / "epochs" / f"{e['epoch']}.json")]
    bob.check(batch and all(r["epoch"] == epoch for r in batch), "Invalid payout epoch")
    existing = [r for r in records if r["epoch"] == epoch]
    if airdrop:
        bob.check(existing and not any(r["stream"] == "nft-airdrops" for r in existing)
                  and all(r["stream"] == "nft-airdrops" for r in batch), "Unexpected airdrop batch")
    else:
        bob.check(epoch == max(r["epoch"] for r in records) + 1, "Not the next epoch")
    records.extend(batch)
    bob.check(len({r["id"] for r in records}) == len(records), "Duplicate payout")
    for s in summary["streams"]:
        history.STREAMS[s["id"]] = s["name"], s["holdingAsset"], s["payoutAsset"]
    for row in batch:
        stream = row["stream"]
        if stream not in history.STREAMS:
            _, role, symbol = stream.split("-")
            dao = role == "dao"
            asset = symbol.upper()
            history.STREAMS[stream] = (f"QRAFFLE {'DAO' if dao else 'Shareholders'} · {asset}",
                                       "DAO participation" if dao else "QRAFFLE shares", asset)
    updated, shards = history.indexes(records)
    updated["dataVersion"] = hashlib.sha256(json.dumps(records, sort_keys=True).encode()).hexdigest()[:16]
    rankings = history.leaderboard(shards)
    files = {root / f"wallets-{letter}.json": wallets for letter, wallets in shards.items()}
    files[root / "epochs" / f"{epoch}.json"] = existing + batch
    files[root / "leaderboard.json"] = rankings
    if not airdrop:
        files[root / "balances.json"] = state
    files[root / "summary.json"] = updated
    for target, data in files.items():
        tmp = target.with_suffix(".tmp")
        options = {"indent": 2} if target.name == "summary.json" else {"separators": (",", ":")}
        tmp.write_text(json.dumps(data, **options), encoding="utf-8")
        tmp.replace(target)


def staking_bonuses(epoch, stakes):
    snapshots = []
    paid = Counter()
    for past in range(233, epoch):
        rows = read(ROOT / "epochs" / f"{past}.json")
        if past < 233 + 52:
            snapshots.append(holdings(rows, "qdoge-staking"))
        for row in rows:
            if row["stream"] == "qdoge-staking-qtreat":
                paid[row["wallet"]] += int(row["amount"])
    if epoch < 233 + 52:
        snapshots.append(stakes)
    return regular_bonuses(snapshots, paid)


def collect(epoch, state, statuses, archive):
    def snapshot(wallets):
        if archive:
            saved = read(archive)
            bob.check(saved["epoch"] == epoch, "Wrong NFT snapshot epoch")
            return saved["counts"]
        for endpoint in statuses:
            if statuses[endpoint] != epoch + 1:
                continue
            try:
                counts = bob.nft_snapshot(epoch, wallets, endpoint)
                bob.check(sum(counts.values()) == 200, "Incomplete NFT snapshot")
                return counts
            except bob.NODE_ERRORS as exc:
                print(f"NFT snapshot failed on {endpoint}: {exc}", flush=True)
        raise ValueError(f"No valid NFT snapshot for epoch {epoch}")

    for node, current in statuses.items():
        if current <= epoch:
            continue
        try:
            print(f"Reading END_EPOCH {epoch} from {node}", flush=True)
            info, logs = bob.closed_epoch(epoch, node)
            print(f"Validated {len(logs)} logs. Reading balance changes", flush=True)
            stakes, tokens = bob.balances(info, state["stakes"], state["tokens"], node)
            print("Checking NFT counts and dividend distributions", flush=True)
            batch = parse(epoch, logs, stakes, tokens, snapshot,
                          lambda wallet: bob.unchanged_qpay_balance(wallet, epoch, node),
                          bonuses=staking_bonuses(epoch, stakes))
            return batch, dict(epoch=epoch, stakes=stakes, tokens=tokens)
        except bob.NODE_ERRORS as exc:
            print(f"Skipping {node}: {exc}", flush=True)
    raise RuntimeError(f"No complete BOB data for epoch {epoch}")


def collect_airdrop(epoch, statuses):
    rarities = {int(r["weeklyQdoge"]): r for r in history.NFT_RARITIES}
    expected = Counter({amount: r["supply"] for amount, r in rarities.items()})
    pending = False
    for node, current in statuses.items():
        if current < epoch + 1:
            continue
        try:
            rows = list(bob.airdrop_transfers(epoch + 1, node, rarities))
            counts = Counter(r["body"]["numberOfShares"] for r in rows)
            bob.check(not counts - expected, "Unexpected extra airdrop transfers")
            if counts != expected:
                pending = True
                print(f"{node}: {len(rows)}/200 NFT rewards for epoch {epoch}", flush=True)
                continue
            batch = []
            for row in rows:
                body = row["body"]
                wallet = body["destinationPublicKey"]
                bob.check(re.fullmatch("[A-Z]{60}", wallet), "Invalid airdrop recipient")
                rarity = rarities[body["numberOfShares"]]
                uid = hashlib.sha256(f"nft-airdrops/{epoch}/{row['logId']}".encode()).hexdigest()[:20]
                batch.append(dict(id=uid, stream="nft-airdrops", epoch=epoch, wallet=wallet,
                                  amount=rarity["weeklyQdoge"], balance="1", balanceMethod="nft-reward",
                                  rarity=rarity["name"], boost=rarity["boost"], tick=str(row["tick"])))
            print(f"{node}: verified {len(batch)} NFT rewards in {len({r['txHash'] for r in rows})} transactions")
            return batch
        except bob.NODE_ERRORS as exc:
            print(f"Skipping {node} for airdrops: {exc}", flush=True)
    if pending and max(statuses.values()) == epoch + 1:
        return []
    raise RuntimeError(f"No complete airdrop data for epoch {epoch}")


def sync_airdrops(summary, statuses):
    paid = {e["epoch"] for s in summary["streams"] if s["id"] == "nft-airdrops" for e in s["epochs"]}
    for entry in summary["epochs"]:
        epoch = entry["epoch"]
        if epoch <= 242 or epoch in paid:
            continue
        batch = collect_airdrop(epoch, statuses)
        if batch:
            publish(ROOT, summary, epoch, batch, None, airdrop=True)
            summary = read(ROOT / "summary.json")
            print(f"Added {len(batch)} NFT rewards for epoch {epoch}")


def sync(verify=None, archive=None):
    summary = read(ROOT / "summary.json")
    latest = max(e["epoch"] for e in summary["epochs"])
    epoch = verify or latest + 1
    statuses = bob.available_nodes()
    current = max(statuses.values())
    if current <= epoch:
        bob.check(not verify, "Requested epoch is still open")
        print(f"Up to date through epoch {latest}. Current epoch {current}.")
        sync_airdrops(summary, statuses)
        return
    bob.check(current == epoch + 1 or archive, f"Supply --nfts for archived epoch {epoch}")
    previous = read(ROOT / "epochs" / f"{epoch-1}.json")
    state = read(ROOT / "balances.json") if (ROOT / "balances.json").exists() else {}
    if state.get("epoch") != epoch - 1:
        state = {"stakes": holdings(previous, "qdoge-staking"), "tokens": holdings(previous, "qpay")}
    batch, updated_state = collect(epoch, state, statuses, archive)
    if verify:
        def financial(rows):
            return sorted((r["stream"], r["wallet"], r["amount"], r["balance"])
                          for r in rows if r["stream"] != "nft-airdrops")
        expected = read(ROOT / "epochs" / f"{epoch}.json")
        bob.check(financial(expected) == financial(batch), "Historical replay mismatch")
        print(f"Verified {len(batch)} payouts for epoch {epoch}")
        return
    publish(ROOT, summary, epoch, batch, updated_state)
    print(f"Added {len(batch)} payouts for epoch {epoch}")
    sync_airdrops(read(ROOT / "summary.json"), statuses)


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("--verify", type=int, help="Replay a published epoch without writing files")
    cli.add_argument("--nfts", type=Path, help="Archived NFT counts for a missed epoch")
    args = cli.parse_args()
    sync(args.verify, args.nfts)
