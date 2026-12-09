"""Publish recent anonymous public queue snapshots for the wait estimator."""

import argparse
import json
from datetime import datetime, timedelta
from hashlib import sha256
from pathlib import Path

from fetch_queue import TAIPEI, fetch

HISTORY_WINDOW = timedelta(minutes=45)


def read_previous(path):
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data["samples"] if isinstance(data["samples"], list) else []
    except (FileNotFoundError, KeyError, TypeError, ValueError):
        return []


def update_history(previous, queue, now):
    samples = {}
    for sample in previous:
        try:
            stamp = datetime.fromisoformat(sample["at"])
            if now - HISTORY_WINDOW <= stamp <= now + timedelta(minutes=1):
                samples[(sample["room"], sample["period"], sample["at"])] = sample
        except (KeyError, TypeError, ValueError):
            continue
    active_rooms = {room["room"] for room in queue["rooms"]
                    if room["status"] == "available" and room["current_number"] is not None}
    samples = {key: sample for key, sample in samples.items() if key[0] in active_rooms}
    for room in queue["rooms"]:
        if room["status"] != "available" or room["current_number"] is None:
            continue
        if not room["source_updated_at"] or not room["period"]:
            continue
        stamp = datetime.fromisoformat(room["source_updated_at"])
        if not now - HISTORY_WINDOW <= stamp <= now + timedelta(minutes=1):
            continue
        doctor = room.get("doctor", "").strip()
        session = json.dumps([stamp.date().isoformat(), room["room"], room["period"], doctor])
        sample = {
            "room": room["room"],
            "session": sha256(session.encode("utf-8")).hexdigest()[:24] if doctor else None,
            "period": room["period"],
            "at": stamp.isoformat(),
            "current": room["current_number"],
            "waiting": room["waiting_count"],
        }
        samples[(sample["room"], sample["period"], sample["at"])] = sample

    current = sorted(
        (sample for sample in samples.values() if datetime.fromisoformat(sample["at"]).date() == now.date()),
        key=lambda sample: sample["at"],
    )
    return {"samples": current}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--previous", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()

    queue = fetch()
    result = update_history(read_previous(args.previous), queue, datetime.now(TAIPEI))
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f'Collected {len(result["samples"])} recent queue snapshots.')


if __name__ == "__main__":
    main()
