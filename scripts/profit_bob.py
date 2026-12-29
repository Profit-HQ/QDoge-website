"""Read closed epochs and rebuild balances using the BOB REST API."""
import json
import os
import secrets
import struct
import time
import urllib.request
from functools import partial
from http.client import HTTPException
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor

DEFAULT_NODES = "http://91.210.226.133:40420,http://217.154.168.194:40420,http://23.88.1.189:40420"
NODES = tuple(dict.fromkeys(url.strip().rstrip("/") for url in
                           (os.getenv("BOB_URL") or DEFAULT_NODES).split(",") if url.strip()))
NODE_ERRORS = (OSError, HTTPException, ValueError, KeyError, TypeError, IndexError, struct.error)
QTREAT = "EBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGRAM"
QPAYHUB = "DBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHQAH"
QPUMP = "FBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPAKO"
QRAFFLE = "TAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAXRFC"
QX = "BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAARMID"
WILD = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFXIB"
QPAY_ISSUER = "QPAYNOWSWZMGHFEAEVJXGZAVSHABAZDDBDIHTEBOPCOGHRGBCYCUZOHCVLXG"
# BOB topic3 = K12(issuer public key || asset name padded to 7 bytes).
QPAY_TOPIC = "0xa0956fc5c1afb64b11b447a5b5792b2b9bf0cea55796df760173378b2097aa60"
QDOGE = "QDOGEEESKYPAICECHEAHOXPULEOADTKGEJHAVYPFKHLEWGXXZQUGIGMBUTZE"
QDOGE_TOPIC = "0xbee359819cb6cfa67df0816de137e88a0c9cd974de2b425d28539dbf11f4536d"
QUTIL = "EAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVWRF"


def check(ok, message):
    if not ok:
        raise ValueError(message)


def request(path, payload=None, *, node):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(node + path, data, {"Content-Type": "application/json"})
    for attempt in range(2):
        try:
            with urllib.request.urlopen(req, timeout=8 if path in ("/status", "/querySmartContract") else 45) as response:
                return json.load(response)
        except (OSError, HTTPException, json.JSONDecodeError):
            if attempt or path == "/status":
                raise
            time.sleep(2 ** attempt)


def available_nodes():
    statuses = {}
    for node in NODES:
        try:
            epoch = request("/status", node=node)["currentProcessingEpoch"]
            check(type(epoch) is int and epoch > 0, "Invalid epoch")
            statuses[node] = epoch
            print(f"{node} reports epoch {epoch}", flush=True)
        except NODE_ERRORS as exc:
            print(f"Skipping {node}: {exc}", flush=True)
    check(statuses, "No BOB node available")
    return statuses


def closed_epoch(epoch, node):
    info = request(f"/epochinfo/{epoch}", node=node)
    end = info["endTick"]
    first, last = info["endTickStartLogId"], info["endTickEndLogId"]
    check(info["epoch"] == epoch and end > info["initialTick"] > 0 and info["lastIndexedTick"] >= end - 1
          and 0 <= first <= last, f"Epoch {epoch} still indexing")
    logs = request(f"/getEndEpochLog/{epoch}", node=node)
    check(isinstance(logs, list) and len(logs) == last - first + 1, "Incomplete END_EPOCH")
    logs.sort(key=lambda r: r["logId"])
    for i, row in enumerate(logs):
        check(row["logId"] == first + i and row["epoch"] == epoch and row["tick"] == end
              and row["ok"], f"Invalid END_EPOCH log {first+i}")
    return info, logs


def nft_count(wallet, node):
    key = b"".join(sum((ord(x) - 65) * 26**i for i, x in enumerate(wallet[j:j+14])).to_bytes(8, "little")
                   for j in range(0, 56, 14))
    payload = dict(scIndex=30, nonce=secrets.randbits(32), funcNumber=6, data=key.hex())
    for _ in range(24):
        reply = request("/querySmartContract", payload, node=node)
        if reply.get("error") != "pending":
            count, total = struct.unpack("<QQ", bytes.fromhex(reply["data"]))
            check(total == 200 and count <= total, "Unexpected QTREAT NFT supply")
            return count
        time.sleep(.5)
    raise TimeoutError("GetNftInfo pending")


def nft_snapshot(epoch, wallets, node):
    # GetNftInfo stores the previous END_EPOCH snapshot, not arbitrary history.
    def verify():
        check(request("/status", node=node)["currentProcessingEpoch"] == epoch + 1,
              f"Need archived NFT counts for epoch {epoch}")
    verify()
    with ThreadPoolExecutor(max_workers=4) as pool:
        counts = dict(zip(wallets, pool.map(partial(nft_count, node=node), wallets)))
    verify()
    return counts


def events(info, kind, node, topic2=WILD, topic3=WILD, topic1=WILD):
    epoch = info["epoch"]
    for start in range(info["initialTick"], info["endTick"], 100000):
        stop = min(start + 99999, info["endTick"] - 1)
        ticks = request("/findLog", dict(fromTick=start, toTick=stop, scIndex=0, logType=kind,
                                         topic1=topic1, topic2=topic2, topic3=topic3), node=node)
        check(isinstance(ticks, list), "Invalid tick index")
        def fetch_tick(tick):
            check(start <= tick <= stop, "Tick out of bounds")
            return tick, request("/getlogcustom", dict(epoch=epoch, tick=tick, scIndex=0, logType=kind), node=node)
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(fetch_tick, sorted(set(ticks))))
        for tick, rows in results:
            check(isinstance(rows, list) and rows, f"Missing logs at {tick}")
            for row in rows:
                check(row["tick"] == tick and row["epoch"] == epoch and row["ok"], "Invalid tick log")
                if row["type"] == kind:
                    yield row


def airdrop_transfers(epoch, node, amounts):
    info = request(f"/epochinfo/{epoch}", node=node)
    stop = info["lastIndexedTick"] + 1
    check(info["epoch"] == epoch and 0 < info["initialTick"] < stop, "Missing airdrop index")
    # events uses an exclusive upper bound. Never query unindexed ticks.
    info["endTick"] = min(info["endTick"] or stop, stop)
    transactions = {}
    seen = set()
    for row in events(info, 2, node, topic1=QDOGE, topic3=QDOGE_TOPIC):
        body = row["body"]
        if (body["sourcePublicKey"] != QDOGE or body["issuerPublicKey"] != QDOGE
                or body["assetName"] != "QDOGE" or body["numberOfShares"] not in amounts):
            continue
        txid = row["txHash"]
        if txid.startswith("SC_") or row["logId"] in seen:
            continue
        seen.add(row["logId"])
        if txid not in transactions:
            transactions[txid] = request("/tx/" + txid, node=node)
        tx = transactions[txid]
        check(tx["tick"] == row["tick"], "Inconsistent airdrop transaction")
        if tx["from"] == QDOGE and tx["to"] == QUTIL and tx["inputType"] == 9:
            yield row


def unchanged_qpay_balance(wallet, epoch, node):
    """Recover a missing snapshot only if no subsequent QPAY movement occurred."""
    current = request("/status", node=node)["currentProcessingEpoch"]
    check(current == epoch + 1, "Cannot verify historical QPAY dust against current state")
    now = request(f"/epochinfo/{current}", node=node)
    check(now["epoch"] == current and 0 < now["initialTick"] <= now["lastIndexedTick"]
          and not now["endTick"], "Current epoch not indexed")
    for start in range(now["initialTick"], now["lastIndexedTick"] + 1, 100000):
        for topic in ("topic1", "topic2"):
            query = dict(fromTick=start, toTick=min(start + 99999, now["lastIndexedTick"]),
                         scIndex=0, logType=2, topic1=WILD, topic2=WILD, topic3=QPAY_TOPIC)
            query[topic] = wallet
            check(request("/findLog", query, node=node) == [], "QPAY moved after snapshot")
    balance = request(f"/asset/{wallet}/{QPAY_ISSUER}/QPAY/1", node=node)
    check(balance["ownershipBalance"] == balance["possessionBalance"]
          and balance["ownershipBalance"] >= -1, "Unresolved QPAY balance")
    return max(0, balance["ownershipBalance"])


def check_unpaid_sender(wallet, epoch, node):
    check(unchanged_qpay_balance(wallet, epoch, node) == 0, "Unresolved QPAY balance")


def balances(info, stakes, tokens, node):
    known = set(tokens)
    stakes, tokens = Counter(stakes), Counter(tokens)
    for row in events(info, 2, node, topic3=QPAY_TOPIC):
        b = row["body"]
        if b["assetName"] == "QPAY" and b["issuerPublicKey"] == QPAY_ISSUER:
            tokens[b["sourcePublicKey"]] -= b["numberOfShares"]
            tokens[b["destinationPublicKey"]] += b["numberOfShares"]
    for w in (QPAY_ISSUER, QPAYHUB):
        tokens.pop(w, None)
    for wallet, value in list(tokens.items()):
        if value < 0 and wallet not in known:
            check_unpaid_sender(wallet, info["epoch"], node)
            print(f"Verified previously unpaid QPAY sender {wallet[:8]} ({-value} units)", flush=True)
            del tokens[wallet]

    for row in events(info, 11, node):
        b = row["body"]
        if b["assetName"] == "QDOGE" and b["destinationContractIndex"] == 30 and not row["txHash"].startswith("SC_"):
            tx = request("/tx/" + row["txHash"], node=node)
            if tx["to"] == QX and tx["inputType"] == 9:
                stakes[b["ownershipPublicKey"]] += b["numberOfShares"]

    # RequestUnstake charges 100 QU on success and refunds failed requests.
    groups = defaultdict(list)
    for row in events(info, 0, node, topic2="0x" + (30).to_bytes(32, "little").hex()):
        if not row["txHash"].startswith("SC_"):
            groups[row["txHash"]].append(row["body"])
    for txid, rows in groups.items():
        if not any(b["to"] == QTREAT for b in rows):
            continue
        tx = request("/tx/" + txid, node=node)
        if tx["to"] != QTREAT or tx["inputType"] != 3 or tx["amount"] < 100:
            continue
        w = tx["from"]
        incoming = sum(b["amount"] for b in rows if b["to"] == QTREAT and b["from"] == w)
        refund = sum(b["amount"] for b in rows if b["to"] == w and b["from"] == QTREAT)
        check(incoming == tx["amount"] and incoming - refund in (0, 100), "Invalid unstake fee")
        if incoming != refund:
            stakes[w] -= struct.unpack("<Q", bytes.fromhex(tx["inputData"].removeprefix("0x")))[0]
    check(all(v >= 0 for v in [*stakes.values(), *tokens.values()]), "Negative holdings")
    return +stakes, +tokens
