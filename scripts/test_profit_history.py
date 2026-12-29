import json
import unittest
from collections import defaultdict
from decimal import Decimal

import profit_history as history


class PublishedHistoryTests(unittest.TestCase):
    def test_published_indexes(self):
        root = history.ROOT / "public/data/profit-hq"
        summary = json.loads((root / "summary.json").read_text())
        wallets = {row["id"]: (wallet, row) for file in root.glob("wallets-*.json")
                   for wallet, rows in json.loads(file.read_text()).items() for row in rows}
        totals = defaultdict(Decimal)
        for epoch in summary["epochs"]:
            rows = json.loads((root / "epochs" / f"{epoch['epoch']}.json").read_text())
            for row in rows:
                address = row.pop("wallet")
                self.assertEqual(wallets.pop(row["id"]), (address, row))
                totals[address, row["stream"]] += Decimal(row["amount"])
        self.assertFalse(wallets)
        for row in json.loads((root / "leaderboard.json").read_text()):
            self.assertEqual(totals.pop((row["wallet"], row["stream"])), Decimal(row["amount"]))
        self.assertFalse(any(totals.values()))
