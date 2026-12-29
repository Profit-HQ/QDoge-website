"""Build the public Profit HQ dividend indexes from epoch records."""
from collections import defaultdict
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STREAMS = {
    "qtreat": ("QTREAT token", "QTREAT", "QUBIC"),
    "nft": ("QDOGE NFT dividends", "NFT", "QUBIC"),
    "qpump": ("QPUMP shares", "QPUMP shares", "QUBIC"),
    "qpay": ("QPAY token", "QPAY", "QUBIC"),
    "qpayhub": ("QPAYHUB shares", "QPAYHUB shares", "QUBIC"),
    "qtreat-sc": ("QTREAT SC shares", "QTREAT SC shares", "QUBIC"),
    "qdoge-staking": ("QDOGE staking", "staked QDOGE", "QUBIC"),
    "qdoge-staking-qtreat": ("QDOGE staking · QTREAT bonus", "staked QDOGE", "QTREAT"),
    "nft-airdrops": ("QDOGE NFT airdrops", "NFT", "QDOGE"),
}
NFT_RARITIES = [
    {"name": "Legendary", "supply": 2, "boost": 10, "weeklyQdoge": "240380"},
    {"name": "Epic", "supply": 6, "boost": 5, "weeklyQdoge": "120190"},
    {"name": "Rare", "supply": 22, "boost": 3, "weeklyQdoge": "72114"},
    {"name": "Uncommon", "supply": 50, "boost": 2, "weeklyQdoge": "48076"},
    {"name": "Common", "supply": 120, "boost": 1, "weeklyQdoge": "24038"},
]


def number(value):
    result = Decimal(value)
    if not result.is_finite() or result < 0:
        raise ValueError(f"Invalid nonnegative number: {value}")
    return result


def decimal_text(value):
    text = format(value, "f")
    return text.rstrip("0").rstrip(".") if "." in text else text


def indexes(records):
    grouped = defaultdict(list)
    for record in records:
        grouped[record["stream"], record["epoch"]].append(record)

    def aggregate(entries):
        totals = defaultdict(Decimal)
        for entry in entries:
            totals[STREAMS[entry["stream"]][2]] += number(entry["amount"])
        paid = [e for e in entries if number(e["amount"]) > 0]
        return {"totals": {asset: decimal_text(total) for asset, total in sorted(totals.items())},
                "recipients": len({e["wallet"] for e in paid}), "payouts": len(paid)}

    summary = {"schemaVersion": 2, "nftRarities": NFT_RARITIES, "excluded": [],
               **aggregate(records), "streams": [], "epochs": []}
    for stream, (name, holding, asset) in STREAMS.items():
        entries = [e for e in records if e["stream"] == stream]
        epochs = sorted({e["epoch"] for e in entries})
        if not epochs:
            continue
        summary["streams"].append({"id": stream, "name": name, "holdingAsset": holding, "payoutAsset": asset,
                                   **({"supply": 676} if stream.startswith("qraffle-shares-") else {}),
                                   **({"supply": 676} if stream == "qpump" else {"supply": 200} if stream == "nft-airdrops" else {}),
                                   "from": min(filter(bool, epochs), default=0), "to": max(epochs), **aggregate(entries),
                                   "epochs": [{"epoch": epoch, **aggregate(grouped[stream, epoch]),
                                               "rate": grouped[stream, epoch][0].get("rate")} for epoch in epochs]})
    for epoch in sorted({e["epoch"] for e in records}):
        summary["epochs"].append({"epoch": epoch, **aggregate([e for e in records if e["epoch"] == epoch])})

    shards = defaultdict(lambda: defaultdict(list))
    for record in sorted(records, key=lambda e: (-e["epoch"], e["stream"])):
        record = dict(record)
        wallet = record.pop("wallet")
        shards[wallet[0]][wallet].append(record)
    return summary, shards


def leaderboard(shards):
    totals = {}
    for wallets in shards.values():
        for wallet, entries in wallets.items():
            for entry in entries:
                if number(entry["amount"]) <= 0:
                    continue
                key = (wallet, entry["stream"])
                row = totals.setdefault(key, {"wallet": wallet, "stream": entry["stream"],
                                               "amount": Decimal(0), "payouts": 0})
                row["amount"] += number(entry["amount"])
                row["payouts"] += 1
    rankings = [{**row, "amount": decimal_text(row["amount"])} for _, row in sorted(totals.items())]
    return rankings
