"""Partition ordered END_EPOCH transfers using Qubic contract payout rules."""
import hashlib
import math
import re
import struct
from collections import Counter
from fractions import Fraction

from profit_bob import QDOGE, QPUMP, QPAYHUB, QTREAT, QRAFFLE, QX, check

RANDOM = "DAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAANMIG"
QSWAP = "NAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAMAML"


def transfer(row):
    body = row["body"]
    if row["type"] == 0:
        return body["to"], body["amount"]
    return body["destinationPublicKey"], body["numberOfShares"]


def outgoing(logs, contract):
    return [transfer(r) for r in logs if r["type"] == 0 and r["body"]["from"] == contract
            and r["body"]["amount"] > 0]


def share_block(rows, prefix=False, expected=None):
    """Find a contiguous distribution with an integer price and exactly 676 shares."""
    matches = []
    for start in range(1 if prefix else len(rows)):
        total = divisor = 0
        for end in range(start, len(rows)):
            amount = rows[end][1]
            total += amount
            divisor = math.gcd(divisor, amount)
            if total > 676 * divisor:
                break
            if expected and total > expected:
                break
            if total and (not expected or total == expected) and total % 676 == 0 and divisor % (total // 676) == 0:
                matches.append((start, end + 1, total // 676))
    # A shorter prefix can also divide 676. Verify the surrounding payouts separately.
    candidates = [m for m in matches if m[1] - m[0] >= 2]
    check(candidates, "Missing 676-share distribution")
    start, end, rate = max(candidates, key=lambda m: m[1] - m[0])
    check(sum(b-a == end-start for a,b,_ in candidates) == 1, "Ambiguous share distribution")
    return start, end, rate


def unique(rows):
    result = dict(rows)
    check(len(result) == len(rows), "Repeated beneficiary within a payout block")
    return result


def raffle(logs, add):
    # Contract messages delimit payouts. Only types 0 and 2 move funds.
    qu, assets = [], []
    shares, dao = {}, set()
    revenue = None

    def pay_shares(rows, asset, rate=None):
        nonlocal shares
        if not rows:
            return
        total = sum(v for _, v in rows)
        unit = total // 676
        check(unit and total == 676 * unit and all(v % unit == 0 for _, v in rows),
              f"Invalid {asset} shareholder distribution")
        snapshot = {w: v // unit for w, v in unique(rows).items()}
        check(not shares or snapshot == shares, "QRAFFLE share counts disagree")
        shares = snapshot
        for w, v in rows:
            add("qraffle-shares-" + asset.lower(), w, v, shares[w], "verified-shares", rate)

    def pay_dao(rows, asset, total):
        nonlocal dao
        check(sum(v for _, v in rows) == total and len({v for _, v in rows}) <= 1,
              f"Invalid {asset} DAO distribution")
        if not rows:
            return
        members = set(unique(rows))
        check(not dao or dao == members, "DAO members disagree")
        dao = members
        for w, v in rows:
            add("qraffle-dao-" + asset.lower(), w, v, 1, "participation", v)

    def fees():
        if qu and qu[-1][0] == RANDOM:
            qu.pop()
        pay_shares(qu, "QUBIC")
        qu.clear()

    for row in logs:
        b = row["body"]
        if row["type"] == 0 and b["from"] == QRAFFLE and b["amount"]:
            qu.append(transfer(row))
        elif row["type"] == 2 and b["sourcePublicKey"] == QRAFFLE:
            assets.append((b["assetName"], transfer(row)))
        elif row["type"] == 6 and b.get("scIndex") == 19:
            code, raw = b["scLogType"], bytes.fromhex(b["content"])
            if code == 23 and len(raw) == 48:
                fees()
                revenue = struct.unpack("<6Q", raw)
            elif code == 23 and len(raw) == 28:
                check(revenue is not None, "Missing QRAFFLE revenue")
                _, charity, sh, participants, fee, winner = revenue
                check([v for _, v in qu[:2]] == [winner, charity], "Unexpected raffle prizes")
                _, end, rate = share_block(qu[2:], prefix=True, expected=sh)
                check(rate * 676 == sh and qu[2+end][1] == fee, "Invalid QRAFFLE base rate")
                pay_shares(qu[2:2+end], "QUBIC", rate)
                pay_dao(qu[3+end:], "QUBIC", participants)
                qu.clear()
                revenue = None
            elif code == 25 and len(raw) == 48:
                _, name, members, entry, _, winner = struct.unpack("<6Q", raw)
                asset = name.to_bytes(8, "little").rstrip(b"\0").decode("ascii")
                check(re.fullmatch("[A-Z0-9]{1,7}", asset) and asset != "QUBIC", "Invalid asset")
                pool = members * entry
                rate = pool * 8 // 100 // 676
                costs = [v for v in (winner, pool // 20, pool // 100, pool // 100) if v]
                dao_total = pool - sum(costs) - 676 * rate
                n = len(costs) + (len(shares) if rate else 0) + (len(dao) if dao_total else 0)
                check(len(assets) >= n and all(k == asset for k,_ in assets[-n:]), "Missing token payouts")
                if len(assets) > n:
                    check(all(k == "QXMR" for k,_ in assets[:-n]), "Unexpected extra asset")
                    pay_shares([r for _,r in assets[:-n]], "QXMR")
                batch = [r for _,r in assets[-n:]]
                check([v for _,v in batch[:len(costs)]] == costs, "Unexpected token prizes")
                start = len(costs)
                end = start + (len(shares) if rate else 0)
                pay_shares(batch[start:end], asset, rate)
                pay_dao(batch[end:], asset, dao_total)
                assets.clear()
            elif code in (36, 37):
                # Asset raffle bundles belong to winners or creators. Only the
                # successful QU settlement includes a share distribution.
                gross, creator = struct.unpack_from("<QQ", raw, 72)
                if code == 36:
                    check(qu[0][1] == creator and qu[1][1] == qu[-1][1] == gross // 100,
                          "Unexpected asset raffle settlement")
                    check(sum(v for _, v in qu[2:-1]) == gross * 8 // 100 // 676 * 676,
                          "Invalid asset raffle shareholder total")
                    pay_shares(qu[2:-1], "QUBIC")
                else:
                    check(sum(v for _, v in qu) == gross, "Invalid asset raffle refunds")
                qu.clear()
                assets.clear()
            elif code == 23 and not raw:
                if dao:
                    # The register and DAO buckets may both pay the same members.
                    for start in range(0, len(qu), len(dao)):
                        block = qu[start:start+len(dao)]
                        pay_dao(block, "QUBIC", sum(v for _,v in block))
                    qu.clear()
                else:
                    fees()
                if assets:
                    check(all(k == "QXMR" for k,_ in assets), "Unclassified token payouts")
                    pay_shares([r for _,r in assets], "QXMR")
                    assets.clear()
    check(not qu and not assets and not revenue and shares, "Unclassified QRAFFLE activity")


def regular_bonuses(snapshots, previous):
    """Reproduce QTREAT's qualifying streak, including unpaid regular awards."""
    streak, earned = Counter(), Counter()
    for balances in snapshots:
        eligible = {wallet for wallet, value in balances.items() if value >= 50_000_000}
        streak = Counter({wallet: streak[wallet] + 1 for wallet in eligible})
        for wallet, count in streak.items():
            if count % 12 == 0 and earned[wallet] < 4:
                earned[wallet] += 1
    return earned - previous


def parse(epoch, logs, stakes, tokens, get_nfts, recover_qpay=None, *, bonuses=None):
    payouts = {}

    def add(stream, wallet, value, balance, method="recorded", rate=None):
        check(re.fullmatch("[A-Z]{60}", wallet) and type(value) is int and value > 0
              and (balance > 0 or (stream == "qdoge-staking-qtreat" and balance == 0)),
              f"Invalid {stream} payout")
        key = stream, wallet
        if key not in payouts:
            uid = hashlib.sha256(f"{epoch}/{stream}/{wallet}".encode()).hexdigest()[:20]
            payouts[key] = dict(id=uid, stream=stream, epoch=epoch, wallet=wallet,
                                balance=str(balance), balanceMethod=method, amount="0", transfers=0)
        row = payouts[key]
        check(row["balance"] == str(balance), "Conflicting balances")
        row["amount"] = str(int(row["amount"]) + value)
        row["transfers"] += 1
        if rate and "rate" not in row:
            row["rate"] = str(rate)

    def distribute(stream, rows, rate):
        for w, v in unique(rows).items():
            add(stream, w, v, v // rate, "verified-shares")

    pump = outgoing(logs, QPUMP)
    if pump and pump[0][0] == QSWAP:
        pump.pop(0)
    for contract in (QTREAT, QX):
        if pump and pump[-1][0] == contract:
            pump.pop()
    if pump:
        _, end, rate = share_block(pump, prefix=True, expected=sum(v for _, v in pump))
        check(end == len(pump), "Unexpected QPUMP transfers")
        distribute("qpump", pump, rate)

    pay = outgoing(logs, QPAYHUB)
    if pay:
        _, end, rate = share_block(pay, prefix=True)
        distribute("qpayhub", pay[:end], rate)
        rewards = unique(pay[end:])
        # A higher rate can bring a previously unpaid holder above 1 QU.
        if recover_qpay:
            for wallet in rewards.keys() - tokens.keys():
                balance = recover_qpay(wallet)
                check(balance > 0, "Missing QPAY balance")
                tokens[wallet] = balance
        # floor(rate * balance) must explain every payment, including unpaid dust.
        check(rewards and rewards.keys() <= tokens.keys(), "Unknown QPAY holder")
        low = max(Fraction(v, tokens[w]) for w, v in rewards.items())
        high = min(Fraction(rewards.get(w, 0) + 1, n) for w, n in tokens.items())
        check(low < high, "QPAY balances do not reconcile")
        for w, v in rewards.items():
            add("qpay", w, v, tokens[w])

    treat = outgoing(logs, QTREAT)
    start, end, rate = share_block(treat)
    distribute("qtreat-sc", treat[start:end], rate)
    # QTREAT pays one reward per active staker first, before raffle and mining.
    # Later mining payments can go to the very same wallets.
    count = len(stakes) if epoch < 233 + 52 else 0
    # Automatic unstake finalizations pay QX before stakers receive rewards.
    before_shares = [row for row in treat[:start] if row != (QX, 100)]
    staking = unique(before_shares[:count])
    check(count <= len(before_shares) and (not count or staking.keys() == stakes.keys()),
          "Staker set does not match the active stake snapshot")
    check(sum(staking.values()) <= 20000000, "Staking cap exceeded")
    for w, v in staking.items():
        add("qdoge-staking", w, v, stakes[w])

    # A single transfer may include both a regular award and a raffle prize.
    # Only book transferred units up to the outstanding regular entitlement.
    remaining = Counter(bonuses)
    for row in logs:
        body = row["body"]
        if (row["type"] == 2 and body.get("sourcePublicKey") == QTREAT
                and body.get("issuerPublicKey") == QDOGE and body.get("assetName") == "QTREAT"):
            wallet = body["destinationPublicKey"]
            amount = min(remaining[wallet], body["numberOfShares"])
            if amount > 0:
                add("qdoge-staking-qtreat", wallet, amount, stakes.get(wallet, 0))
                remaining[wallet] -= amount

    combined = unique(treat[end:])
    counts = get_nfts(list(combined))
    check(all(type(n) is int and n >= 0 and w in combined for w,n in counts.items())
          and sum(counts.values()) == 200, "Incomplete NFT snapshot")
    unit = min(combined.values())
    units = {w: v // unit for w, v in combined.items()}
    check(max(Fraction(v, units[w]) for w,v in combined.items()) <
          min(Fraction(v+1, units[w]) for w,v in combined.items()), "Inconsistent QTREAT unit rate")
    for w, v in combined.items():
        nft = counts.get(w, 0)
        check(0 <= nft <= units[w], "Inconsistent NFT count")
        # Match the historical split: assign rounding remainder to QTREAT on mixed wallets.
        part = v if nft == units[w] else nft * unit
        if nft:
            add("nft", w, part, nft)
        if v > part:
            add("qtreat", w, v - part, units[w] - nft)
    raffle(logs, add)
    return list(payouts.values())
