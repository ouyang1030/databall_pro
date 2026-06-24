"""Download the full SoccerNet camera-calibration data (train + valid + test).

More stadiums = more cross-venue robustness, so we pull every split and use
train + test together for training (valid stays held-out for evaluation).

    pip install SoccerNet
    python download_soccernet.py --out soccernet_data

Then build manifests per split (see README step 3):
    python prepare_soccernet.py --root soccernet_data/calibration/train --out data/train.jsonl
    python prepare_soccernet.py --root soccernet_data/calibration/test  --out data/test.jsonl
    python prepare_soccernet.py --root soccernet_data/calibration/valid --out data/val.jsonl
"""

from __future__ import annotations

import argparse


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="soccernet_data")
    ap.add_argument("--splits", nargs="+", default=["train", "valid", "test"])
    args = ap.parse_args()

    try:
        from SoccerNet.Downloader import SoccerNetDownloader
    except ImportError:
        raise SystemExit("pip install SoccerNet first")

    d = SoccerNetDownloader(LocalDirectory=args.out)
    # Calibration data is public for train/valid/test (no password needed for
    # the labels task). If a split prompts for the NDA password, follow the
    # SoccerNet instructions to set it via d.password.
    for split in args.splits:
        print(f"downloading calibration/{split} …")
        d.downloadDataTask("calibration", split)
    print(f"done → {args.out}/calibration/<split>/")


if __name__ == "__main__":
    main()
