import json
import struct
import tempfile
import unittest
from collections import Counter
from pathlib import Path
from unittest.mock import patch

import profit_bob as bob
import profit_epoch as live
import sync_profit as sync

A, B, C = ("Z" * 59 + c for c in "ABC")


def qu(contract, wallet, value):
    return {"type": 0, "body": {"from": contract, "to": wallet, "amount": value}}


def marker(code, fmt, *values):
    return {"type": 6, "body": {"scIndex": 19, "scLogType": code,
                                "content": struct.pack(fmt, *values).hex()}}


def sample():
    logs = [
        qu(bob.QPUMP, live.QSWAP, 300), qu(bob.QPUMP, A, 3), qu(bob.QPUMP, B, 2025),
        qu(bob.QPUMP, bob.QX, 7), qu(bob.QPUMP, bob.QTREAT, 12),
        qu(bob.QPAYHUB, A, 4), qu(bob.QPAYHUB, B, 2700), qu(bob.QPAYHUB, A, 23),
        qu(bob.QTREAT, C, 19999999), qu(bob.QTREAT, A, 7), qu(bob.QTREAT, B, 4725),
        qu(bob.QTREAT, A, 100), qu(bob.QTREAT, B, 20101),
        qu(bob.QRAFFLE, A, 4), qu(bob.QRAFFLE, B, 2700), qu(bob.QRAFFLE, live.RANDOM, 25600),
        marker(23, "<6Q", 500, 100, 676, 500, 100, 8124),
        qu(bob.QRAFFLE, C, 8124), qu(bob.QRAFFLE, C, 100),
        qu(bob.QRAFFLE, A, 1), qu(bob.QRAFFLE, B, 675),
        qu(bob.QRAFFLE, C, 100), qu(bob.QRAFFLE, A, 500),
        marker(23, "<IIQQI", 243, 1, 10000, 8124, 0),
    ]
    for wallet, value in [(C, 8124), (C, 500), (C, 100), (C, 100), (A, 1), (B, 675), (A, 500)]:
        logs.append({"type": 2, "body": {"sourcePublicKey": bob.QRAFFLE,
                     "destinationPublicKey": wallet, "assetName": "TEST", "numberOfShares": value}})
    logs.extend([marker(25, "<6Q", 1, int.from_bytes(b"TEST", "little"), 1, 10000, 0, 8124),
                 marker(23, "")])
    return logs


def parse(logs):
    return live.parse(243, logs, {C: 10000000}, {A: 2300}, lambda wallets: {B: 200})


class LiveTests(unittest.TestCase):
    def setUp(self):
        registry = patch.dict(sync.history.STREAMS)
        registry.start()
        self.addCleanup(registry.stop)

    def test_previously_unpaid_holder_spent_two_units(self):
        transfer = {"body": dict(assetName="QPAY", issuerPublicKey=bob.QPAY_ISSUER,
                                 sourcePublicKey=A, destinationPublicKey=B, numberOfShares=2)}
        status = {"currentProcessingEpoch": 244}
        info = dict(epoch=244, initialTick=10, lastIndexedTick=11, endTick=0)
        with patch.object(bob, "events", side_effect=[[transfer], [], []]), \
                patch.object(bob, "request", side_effect=[status, info, [], [],
                             dict(ownershipBalance=-1, possessionBalance=-1)]):
            _, tokens = bob.balances({"epoch": 243}, {}, {B: 500}, "test")
            self.assertEqual(tokens, {B: 502})
        with patch.object(bob, "request", side_effect=[status, info, [11]]), self.assertRaises(ValueError):
            bob.check_unpaid_sender(A, 243, "test")
        with patch.object(bob, "events", side_effect=[[transfer], [], []]), self.assertRaises(ValueError):
            bob.balances({"epoch": 243}, {}, {A: 1, B: 500}, "test")

    def test_offline_and_stale_nodes(self):
        with patch.object(bob, "NODES", ("offline", "old", "new")), \
                patch.object(bob, "request", side_effect=[TimeoutError(), {"currentProcessingEpoch": 241},
                                                          {"currentProcessingEpoch": 244}]):
            self.assertEqual(bob.available_nodes(), {"old": 241, "new": 244})

    def test_missing_archive_and_separate_nft_fallback(self):
        statuses = {"old": 241, "empty": 244, "full": 244}
        state = {"stakes": {C: 10000000}, "tokens": {A: 2300}}
        with patch.object(bob, "closed_epoch", side_effect=[ValueError("no archive"), ({}, sample())]) as logs, \
                patch.object(bob, "balances", return_value=(state["stakes"], state["tokens"])) as balances, \
                patch.object(bob, "nft_snapshot", side_effect=[TimeoutError(), {B: 200}]) as nfts:
            batch, updated = sync.collect(243, state, statuses, None)
            self.assertEqual([c.args[1] for c in logs.call_args_list], ["empty", "full"])
            self.assertEqual(balances.call_args.args[-1], "full")
            self.assertEqual([c.args[-1] for c in nfts.call_args_list], ["empty", "full"])
            self.assertEqual(batch, parse(sample()))
            self.assertEqual(updated["epoch"], 243)

    def test_all_archives_unavailable(self):
        with patch.object(bob, "closed_epoch", side_effect=TimeoutError()), self.assertRaises(RuntimeError):
            sync.collect(243, {}, {"a": 244, "b": 244}, None)

    def test_split_and_merge(self):
        rows = {(r["stream"], r["wallet"]): r for r in parse(sample())}
        self.assertEqual(rows["qdoge-staking", C]["balance"], "10000000")
        self.assertEqual(rows["qtreat", B]["amount"], "101")
        self.assertEqual(rows["nft", B]["amount"], "20000")
        self.assertEqual(rows["qpay", A]["balance"], "2300")
        self.assertEqual(rows["qraffle-shares-qubic", A]["amount"], "5")
        self.assertEqual(rows["qraffle-shares-qubic", A]["rate"], "1")
        self.assertEqual(rows["qraffle-dao-test", A]["balance"], "1")
        self.assertEqual(rows["qraffle-shares-test", B]["amount"], "675")
        self.assertEqual(len(rows), 17)

    def test_no_pump_dividends(self):
        self.assertFalse(any(r["stream"] == "qpump" for r in parse(sample()[:1] + sample()[3:])))

    def test_mining_does_not_inflate_stake_rewards(self):
        logs = sample()
        logs.insert(9, qu(bob.QTREAT, C, 20000000))
        self.assertEqual(parse(logs), parse(sample()))

    def test_qtreat_bonus_uses_ownership_transfers_only(self):
        body = dict(sourcePublicKey=bob.QTREAT, destinationPublicKey=C,
                    issuerPublicKey=bob.QDOGE, assetName="QTREAT", numberOfShares=1)
        logs = sample() + [
            dict(type=2, body=body), dict(type=3, body=body),
            dict(type=2, body=dict(body, issuerPublicKey=B)),
            dict(type=2, body=dict(body, sourcePublicKey=A)),
            dict(type=2, body=dict(body, assetName="QDOGE")),
        ]
        rows = live.parse(244, logs, {C: 50000000}, {A: 2300}, lambda _: {B: 200}, bonuses={C: 1})
        bonus = [r for r in rows if r["stream"] == "qdoge-staking-qtreat"]
        self.assertEqual([(r["wallet"], r["amount"], r["balance"]) for r in bonus],
                         [(C, "1", "50000000")])
        self.assertEqual(sum(int(r["amount"]) for r in rows if r["stream"] == "qdoge-staking"), 19999999)
        self.assertEqual(len(parse(sample())), len(rows) - 1)

    def test_raffle_prize_excluded_even_when_combined_with_regular_reward(self):
        stake = {C: 50_000_000}
        body = dict(sourcePublicKey=bob.QTREAT, destinationPublicKey=C,
                    issuerPublicKey=bob.QDOGE, assetName="QTREAT", numberOfShares=2)
        def rewards(history, previous=0):
            due = live.regular_bonuses(history, Counter({C: previous}))
            rows = live.parse(244, sample() + [dict(type=2, body=body)], stake, {A: 2300},
                              lambda _: {B: 200}, bonuses=due)
            return [r["amount"] for r in rows if r["stream"] == "qdoge-staking-qtreat"]
        self.assertEqual(rewards([stake] * 8), [])
        self.assertEqual(rewards([stake] * 11 + [{C: 49_999_999}, stake]), [])
        self.assertEqual(rewards([stake] * 12), ["1"])
        self.assertEqual(rewards([stake] * 13, 1), [])
        self.assertEqual(rewards([stake] * 24, 1), ["1"])
        self.assertEqual(rewards([stake] * 60, 4), [])

    def test_pre_staking_qx_fee_and_first_qpay_reward(self):
        logs = sample()
        logs.insert(8, qu(bob.QTREAT, bob.QX, 100))
        logs.insert(8, qu(bob.QPAYHUB, C, 1))
        tokens = {A: 2300}
        batch = live.parse(244, logs, {C: 10000000}, tokens, lambda _: {B: 200}, lambda _: 100)
        self.assertEqual(tokens[C], 100)
        self.assertEqual([r["wallet"] for r in batch if r["stream"] == "qdoge-staking"], [C])
        with self.assertRaisesRegex(ValueError, "QPAY balances"):
            live.parse(244, logs, {C: 10000000}, {A: 2300}, lambda _: {B: 200}, lambda _: 10)

    def test_open_epoch_does_not_write(self):
        with patch.object(bob, "request", return_value={"currentProcessingEpoch": 243}), \
                patch.object(sync, "read", return_value={"epochs": [{"epoch": 242}], "streams": []}), \
                patch.object(sync, "publish") as publish:
            sync.sync()
            publish.assert_not_called()

    def test_missing_dao_rejected(self):
        with self.assertRaises(ValueError):
            parse(sample()[:-3] + sample()[-2:])

    def test_only_issuer_qutil_transfers(self):
        body = dict(sourcePublicKey=bob.QDOGE, issuerPublicKey=bob.QDOGE, assetName="QDOGE",
                    numberOfShares=24038, destinationPublicKey=A)
        row = dict(body=body, txHash="valid", tick=11, logId=1)
        tx = dict(tick=11, to=bob.QUTIL, inputType=9, **{"from": bob.QDOGE})
        rows = [row, row, dict(row, logId=2, body=dict(body, issuerPublicKey=B)),
                dict(row, logId=3, txHash="direct"), dict(row, logId=4, txHash="other"),
                dict(row, logId=5, body=dict(body, numberOfShares=10))]
        info = dict(epoch=244, initialTick=10, lastIndexedTick=11, endTick=0)
        with patch.object(bob, "events", return_value=rows), patch.object(bob, "request",
                side_effect=[info, tx, dict(tx, to=B), dict(tx, inputType=1)]):
            self.assertEqual(list(bob.airdrop_transfers(244, "test", {24038})), [row])

    def test_delayed_airdrop(self):
        amounts = [int(r["weeklyQdoge"]) for r in sync.history.NFT_RARITIES for _ in range(r["supply"])]
        rows = [dict(logId=i, tick=100, txHash="tx", body=dict(destinationPublicKey=A, numberOfShares=v))
                for i, v in enumerate(amounts)]
        with patch.object(bob, "airdrop_transfers", side_effect=[rows[:-1], rows]) as fetch:
            self.assertEqual(sync.collect_airdrop(243, {"node": 244}), [])
            batch = sync.collect_airdrop(243, {"node": 244})
            self.assertEqual(fetch.call_args.args[0], 244)
        self.assertEqual(len({r["id"] for r in batch}), 200)
        self.assertEqual(sum(int(r["amount"]) for r in batch), 8076768)
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            (root / "epochs").mkdir()
            (root / "epochs/242.json").write_text(json.dumps([dict(id="old", stream="qpump",
                  amount="9", wallet=A, epoch=242, balance="1", balanceMethod="verified-shares")]))
            sync.publish(root, dict(epochs=[dict(epoch=242)], streams=[]), 243, parse(sample()), {"epoch": 243})
            summary = sync.read(root / "summary.json")
            sync.publish(root, summary, 243, batch, None, airdrop=True)
            updated = sync.read(root / "summary.json")
            self.assertEqual(sync.read(root / "balances.json"), {"epoch": 243})
            self.assertEqual(len(sync.read(root / "epochs/243.json")), 217)
            with patch.object(sync, "collect_airdrop") as collect:
                sync.sync_airdrops(updated, {"node": 244})
                collect.assert_not_called()
            with self.assertRaises(ValueError):
                sync.publish(root, updated, 243, batch, None, airdrop=True)

    def test_incomplete_epoch_rejected(self):
        info = dict(epoch=243, initialTick=2, endTick=6, lastIndexedTick=5,
                    endTickStartLogId=20, endTickEndLogId=22)
        with patch.object(bob, "request", side_effect=[info, []]), self.assertRaises(ValueError):
            bob.closed_epoch(243, "test")

    def test_publish_once(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            (root / "epochs").mkdir()
            (root / "epochs/242.json").write_text(json.dumps([dict(id="old", stream="qpump",
                  amount="9", wallet=A, epoch=242, balance="1", balanceMethod="verified-shares")]))
            summary = dict(epochs=[dict(epoch=242)], streams=[])
            sync.publish(root, summary, 243, parse(sample()), {})
            updated = sync.read(root / "summary.json")
            self.assertEqual(updated["totals"]["TEST"], "1176")
            streams = {r["id"]: r for r in updated["streams"] if r["payoutAsset"] == "TEST"}
            self.assertEqual(set(streams), {"qraffle-shares-test", "qraffle-dao-test"})
            self.assertEqual(streams["qraffle-shares-test"]["epochs"][0]["totals"], {"TEST": "676"})
            self.assertEqual(streams["qraffle-dao-test"]["epochs"][0]["totals"], {"TEST": "500"})
            rankings = sync.read(root / "leaderboard.json")
            self.assertEqual(sum(int(r["amount"]) for r in rankings if r["stream"] in streams), 1176)
            self.assertEqual({r["stream"] for r in sync.read(root / "wallets-Z.json")[A]
                              if r["stream"] in streams}, set(streams))
            self.assertEqual(sync.read(root / "wallets-Z.json")[A][-1]["id"], "old")
            with self.assertRaises(ValueError):
                sync.publish(root, updated, 243, parse(sample()), {})
