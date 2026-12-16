"""Read the two subscription windows through CLIProxy on the VPS.

No third-party code inside the production proxy. No account IDs, error bodies,
URLs, emails or credentials go into Stringer. Only fixed provider reads.
"""
import datetime as dt
import http.client
import ipaddress
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile


def iso(value):
    return value.astimezone(dt.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def window(fields, utilization, reset):
    if not isinstance(fields, dict):
        return None
    used = fields.get(utilization)
    if type(used) not in (int, float) or not 0 <= used <= 100:
        return None
    until = None
    value = fields.get(reset)
    try:
        if type(value) in (float, int):
            until = iso(dt.datetime.fromtimestamp(value, dt.timezone.utc))
        elif isinstance(value, str):
            parsed = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
            if parsed.tzinfo:
                until = iso(parsed)
    except (ValueError, OverflowError, OSError):
        pass
    return {"remaining": round(100 - used, 1), "resetAt": until}


def windows(provider, data):
    if provider == "claude":
        return tuple(window(data.get(k), "utilization", "resets_at") for k in ("five_hour", "seven_day"))
    # Some plans have only a weekly primary window. Code review has its own limits.
    by_seconds = {}
    rate = data.get("rate_limit") or {}
    for key in ("primary_window", "secondary_window"):
        item = rate.get(key)
        if isinstance(item, dict):
            by_seconds[item.get("limit_window_seconds")] = window(item, "used_percent", "reset_at")
    return by_seconds.get(18000), by_seconds.get(604800)


def fetch_account(call, account):
    headers = {"Authorization": "Bearer $TOKEN$", "Accept": "application/json"}
    if account["provider"] == "codex":
        url = "https://chatgpt.com/backend-api/wham/usage"
        ident = (account.get("id_token") or {}).get("chatgpt_account_id")
        if not isinstance(ident, str) or not ident or not all(c.isalnum() or c in "-_" for c in ident):
            raise ValueError()
        headers["Chatgpt-Account-Id"] = ident
    elif account["provider"] == "claude":
        url = "https://api.anthropic.com/api/oauth/usage"
        headers["anthropic-beta"] = "oauth-2025-04-20"
    else:
        raise ValueError()
    response = call("/v8/management/requests/api-call", {
        "auth_index": account["auth_index"], "method": "GET", "url": url, "header": headers,
    })
    if response.get("status_code") != 200:
        return None, None
    return windows(account["provider"], json.loads(response["body"]))


def collect(call):
    accounts = []
    identities = call("/v0/management/auth-files")["files"]
    for provider in ("codex", "claude"):
        eligible = {x["auth_index"]: x for x in identities
                    if x.get("provider") == provider and x.get("auth_index") and not x.get("disabled")}
        for slot, key in enumerate(sorted(eligible), 1):
            try:
                short, week = fetch_account(call, eligible[key])
            except (OSError, ValueError, TypeError, KeyError, AttributeError, http.client.HTTPException):
                short = week = None
            accounts.append({"provider": provider, "slot": slot, "fiveHour": short, "week": week})
    return {"measuredAt": iso(dt.datetime.now(dt.timezone.utc)), "accounts": accounts}


def read_proxy():
    ip, password = json.load(sys.stdin)
    address = ipaddress.IPv4Address(ip)
    if not address.is_private or not password:
        raise ValueError()

    def call(path, body=None):
        # Direct Docker bridge. No redirects, env proxies, shell arguments or key files.
        conn = http.client.HTTPConnection(str(address), 8317, timeout=16)
        try:
            conn.request("GET" if body is None else "POST", path,
                         None if body is None else json.dumps(body),
                         {"Authorization": "Bearer " + password, "Content-Type": "application/json"})
            res = conn.getresponse()
            if res.status != 200:
                raise ValueError()
            return json.loads(res.read(2 * 1024 * 1024))
        finally:
            conn.close()

    print(json.dumps(collect(call), allow_nan=False))


def run(target):
    raw = subprocess.check_output(["/usr/bin/docker", "inspect", "--type=container", "cliproxy"])
    info = json.loads(raw)[0]
    ip = info["NetworkSettings"]["Networks"]["web"]["IPAddress"]
    password = next(v.split("=", 1)[1] for v in info["Config"]["Env"] if v.startswith("MANAGEMENT_PASSWORD="))
    # Drop privileges before opening a socket. Only the local parent writes the snapshot.
    result = subprocess.run([sys.executable, "-IB", os.path.abspath(__file__), "--read"],
                            input=json.dumps([ip, password]), text=True, capture_output=True,
                            timeout=100, check=True, user="nobody", group="nogroup", extra_groups=[])
    if not 0 < len(result.stdout) <= 32768:
        raise ValueError()
    snapshot = json.loads(result.stdout)
    rows = snapshot["accounts"]
    if rows and not any(a["fiveHour"] or a["week"] for a in rows):
        raise ValueError()
    if target:
        directory = Path(target)
        if directory.resolve(strict=True) != directory:
            raise ValueError()
        with tempfile.NamedTemporaryFile(dir=directory, mode="w", delete=False) as out:
            json.dump(snapshot, out, allow_nan=False)
        try:
            os.replace(out.name, directory / "cli-proxy-quota.json")
        finally:
            Path(out.name).unlink(missing_ok=True)
    print("quota windows", [(a["provider"], a["slot"], bool(a["fiveHour"]), bool(a["week"])) for a in rows])


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["--read"]:
            read_proxy()
        elif sys.argv[1:] == ["--check"]:
            run(None)
        elif len(sys.argv) == 3 and sys.argv[1] == "--publish":
            run(sys.argv[2])
        else:
            raise ValueError()
    except Exception:
        sys.exit("Quota read unavailable. No credentials or external responses logged.")
