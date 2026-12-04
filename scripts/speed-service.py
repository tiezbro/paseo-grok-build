#!/usr/bin/env python3
"""Print a systemd user unit for a dedicated loopback Responses adapter."""

import argparse
import os
from pathlib import Path
import shutil
from urllib.parse import urlsplit


def unit_arg(value):
    text = str(value)
    if any(ord(c) < 32 for c in text):
        raise ValueError("Control character in a service argument")
    return (
        '"'
        + text.replace("\\", "\\\\")
        .replace('"', '\\"')
        .replace("%", "%%")
        .replace("$", "$$")
        + '"'
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--upstream",
        required=True,
        help="Original common model base URL, including the API prefix",
    )
    parser.add_argument("--port", required=True, type=int)
    parser.add_argument(
        "--adapter",
        type=Path,
        default=Path(__file__).resolve().parents[1] / "server/responses-speed.mjs",
    )
    state = Path(os.environ.get("XDG_STATE_HOME", Path.home() / ".local/state"))
    parser.add_argument(
        "--state-dir", type=Path, default=state / "grok-build-speed/daily"
    )
    args = parser.parse_args()
    endpoint = urlsplit(args.upstream)
    if (
        endpoint.scheme not in ("http", "https")
        or not endpoint.hostname
        or endpoint.username is not None
        or endpoint.password is not None
        or endpoint.query
        or endpoint.fragment
    ):
        parser.error(
            "Expected an HTTP(S) API base without credentials, query or fragment"
        )
    if not 1024 <= args.port <= 65535:
        parser.error("Choose an unused unprivileged loopback port")
    node = shutil.which("node")
    if not node or not args.adapter.is_file() or not args.state_dir.is_absolute():
        parser.error(
            "Expected Node on PATH, an installed adapter, and an absolute state directory"
        )
    command = [node, args.adapter.resolve(), args.state_dir, args.upstream, args.port]
    print(
        "\n".join(
            [
                "[Unit]",
                "Description=Grok Build session speed adapter",
                "",
                "[Service]",
                "Type=exec",
                "UMask=0077",
                "Restart=on-failure",
                "RestartSec=2",
                "ExecStart=" + " ".join(unit_arg(arg) for arg in command),
                "",
                "[Install]",
                "WantedBy=default.target",
            ]
        )
    )


if __name__ == "__main__":
    main()
