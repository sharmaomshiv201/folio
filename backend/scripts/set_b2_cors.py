"""One-time setup: let your site's visitors upload to and read from a Backblaze B2 bucket.

A key limited to one bucket can't change bucket settings, so the deploy can't
set this rule itself. Run this once on your own computer with your *master*
application key (Backblaze -> Application Keys -> Generate New Master
Application Key). The key is typed here, sent only to Backblaze, and not saved.

    backend/.venv/bin/python backend/scripts/set_b2_cors.py
"""
import getpass
import sys

import requests

API = "https://api.backblazeb2.com/b2api/v3"


def ask(prompt, default=""):
    value = input(f"{prompt}{f' [{default}]' if default else ''}: ").strip()
    return value or default


def main():
    sites = [s.strip().rstrip("/") for s in ask("Your site address(es), comma separated (https://...)").split(",")]
    sites = [s for s in sites if s]
    if not sites or not all(s.startswith("https://") for s in sites):
        sys.exit("Each site address must start with https://")
    bucket = ask("Bucket name", "folio-books-om")
    key_id = ask("Master keyID")
    key = getpass.getpass("Master applicationKey (hidden as you type): ").strip()

    auth = requests.get(f"{API}/b2_authorize_account", auth=(key_id, key), timeout=30)
    if auth.status_code != 200:
        sys.exit(f"Backblaze didn't accept that key: {auth.json().get('message', auth.text)}")
    info = auth.json()
    account_id = info["accountId"]
    api_url = info["apiInfo"]["storageApi"]["apiUrl"]
    headers = {"Authorization": info["authorizationToken"]}

    found = requests.post(f"{api_url}/b2api/v3/b2_list_buckets", headers=headers,
                          json={"accountId": account_id, "bucketName": bucket}, timeout=30).json()
    if not found.get("buckets"):
        sys.exit(f"No bucket named {bucket!r} in this account.")
    bucket_id = found["buckets"][0]["bucketId"]

    rule = {
        "corsRuleName": "folioBrowserAccess",
        "allowedOrigins": sites,
        "allowedOperations": ["s3_put", "s3_get", "s3_head"],
        "allowedHeaders": ["*"],
        "exposeHeaders": ["ETag", "Content-Range", "Accept-Ranges"],
        "maxAgeSeconds": 3600,
    }
    for attempt in (rule, {k: v for k, v in rule.items() if k != "exposeHeaders"}):
        r = requests.post(f"{api_url}/b2api/v3/b2_update_bucket", headers=headers, timeout=30,
                          json={"accountId": account_id, "bucketId": bucket_id, "corsRules": [attempt]})
        if r.status_code == 200:
            print(f"Done. {bucket} now accepts uploads from: {', '.join(sites)}")
            return
        last = r.json().get("message", r.text)
    sys.exit(f"Backblaze refused the rule: {last}")


if __name__ == "__main__":
    main()
