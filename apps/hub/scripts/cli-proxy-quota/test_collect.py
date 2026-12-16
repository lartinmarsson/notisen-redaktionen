"""Synthetic tests. No network, proxy credentials or running app needed."""
import json
import unittest

from collect import collect, windows


class CollectorTest(unittest.TestCase):
    def test_windows(self):
        rate = {"primary_window": {"limit_window_seconds": 604800, "used_percent": 100},
                "secondary_window": {"limit_window_seconds": 18000, "used_percent": 0, "reset_at": 1800000000}}
        short, week = windows("codex", {"rate_limit": rate, "code_review_rate_limit": {"primary_window": {}}})
        self.assertEqual(short["remaining"], 100)
        self.assertTrue(short["resetAt"].endswith("Z"))
        self.assertEqual(week["remaining"], 0)
        self.assertEqual(windows("codex", {"rate_limit": {"primary_window": rate["primary_window"]}})[0], None)
        self.assertEqual(windows("claude", {"five_hour": {"utilization": -1},
                                            "seven_day": {"utilization": True}}), (None, None))

    def test_pool_filters_prior_to_reads(self):
        calls = []

        def request(path, body=None):
            if body is None:
                return {"files": [
                    {"provider": "claude", "auth_index": "privateB"},
                    {"provider": "claude", "auth_index": "privateA", "email": "private@example.test"},
                    {"provider": "claude", "auth_index": "privateA"},
                    {"provider": "codex", "auth_index": "secret", "id_token": {"chatgpt_account_id": "private"}},
                    {"provider": "codex", "auth_index": "skip", "disabled": True},
                    {"provider": "other", "auth_index": "skip"},
                ]}
            self.assertEqual(body["method"], "GET")
            self.assertEqual(body["header"]["Authorization"], "Bearer $TOKEN$")
            calls.append(body["auth_index"])
            if body["auth_index"] != "privateA":
                return {"status_code": 429, "body": "private token"}
            return {"status_code": 200, "body": json.dumps({"five_hour": {"utilization": 97,
                     "resets_at": "2027-01-02T03:04:05+01:00"}, "email": "private@example.test"})}

        result = collect(request)
        self.assertEqual(calls, ["secret", "privateA", "privateB"])
        self.assertNotIn("private", json.dumps(result))
        self.assertNotIn("secret", json.dumps(result))
        self.assertEqual(result["accounts"][1]["fiveHour"], {"remaining": 3, "resetAt": "2027-01-02T02:04:05Z"})
        self.assertIsNone(result["accounts"][2]["fiveHour"])


if __name__ == "__main__":
    unittest.main()
