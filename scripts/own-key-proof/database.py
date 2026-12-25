"""The proof's own look into its database.

  python database.py dump --url URL --db NAME --out FOLDER --word WORD [--plant KEY]
  python database.py drop --url URL --db NAME

``dump`` writes every collection as JSON, one row on a line, and says on its output how many rows each has. First it
puts one row with the word into each: a search that does not find it there is blind. ``--plant`` writes a key where a
fault would: into the error text of the newest manga.
"""

import argparse
import json
from pathlib import Path

import pymongo
from bson import json_util

OURS = "ps_own_key_proof_"  # the only databases this file touches


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("what", choices=["dump", "drop"])
    parser.add_argument("--url", required=True)
    parser.add_argument("--db", required=True)
    parser.add_argument("--out", type=Path)
    parser.add_argument("--word")
    parser.add_argument("--plant")
    args = parser.parse_args()
    if not args.db.startswith(OURS):
        parser.error(f"the name of the database must start with {OURS}")
    client = pymongo.MongoClient(args.url, serverSelectionTimeoutMS=5000)
    if args.what == "drop":
        client.drop_database(args.db)
        return
    db = client[args.db]
    if args.plant:
        text = f"RuntimeError: the provider refused the key {args.plant}"
        newest = db.editions.find_one_and_update({}, {"$set": {"error": text}}, sort=[("created_at", -1)])
        assert newest is not None, "there is no manga to plant the key in"
    rows = {}
    args.out.mkdir()
    for name in sorted(db.list_collection_names()):
        rows[name] = db[name].count_documents({})
        db[name].drop_indexes()  # a unique one could refuse the row with the word. The servers have ended
        db[name].insert_one({"_id": "own-key-proof", "word": args.word})
        with open(args.out / f"{name}.json", "wb") as file:
            for row in db[name].find({}):
                file.write(json_util.dumps(row, ensure_ascii=False).encode() + b"\n")
    print(json.dumps(rows))


if __name__ == "__main__":
    main()
