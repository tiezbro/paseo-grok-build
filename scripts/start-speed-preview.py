#!/usr/bin/env python3
"""Start a private three-model preview with the installed Grok CLI and MAACS web bundle."""

import argparse
import copy
import json
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import subprocess
import tempfile
import threading
import tomllib

MODELS = {"grok-4.6": 256000, "grok-4.7": 500000, "composer-2.5": 200000}


def preview_config(source, endpoint):
    expected = copy.deepcopy(tomllib.loads(source))
    section = None
    result = []
    for line in source.splitlines(keepends=True):
        if line.lstrip().startswith("["):
            match = re.fullmatch(r'\s*\[model\."([^"]+)"\]\s*(?:#.*)?', line.strip())
            section = match[1] if match else None
        if section in MODELS and re.match(r"^\s*base_url\s*=", line):
            line = "base_url = " + json.dumps(endpoint) + "\n"
        result.append(line)
    for model in MODELS:
        expected["model"][model]["base_url"] = endpoint
    text = "".join(result)
    if tomllib.loads(text) != expected:
        raise ValueError("Could not replace only the three preview endpoint URLs")
    return text


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--web-dist", type=Path, required=True)
    ap.add_argument(
        "--receipt",
        type=Path,
        required=True,
        help="Append filtered request and response identifiers here",
    )
    ap.add_argument("--port", type=int, default=0)
    args = ap.parse_args()
    dist = args.web_dist.resolve()
    if not (dist / "index.html").is_file():
        ap.error("No MAACS index.html in --web-dist")
    os.umask(0o077)
    source_home = Path(os.environ.get("GROK_HOME", Path.home() / ".grok"))
    source = (source_home / "config.toml").read_text()
    config = tomllib.loads(source)
    models = config["model"]
    if set(models) != MODELS.keys() or any(
        models[m].get("api_backend") != "responses"
        or models[m].get("context_window") != w
        for m, w in MODELS.items()
    ):
        ap.error(
            "Expected the three supported Responses models with their configured windows"
        )
    urls = set(m["base_url"].rstrip("/") for m in models.values())
    if len(urls) != 1:
        ap.error("The preview requires a common upstream URL")
    args.receipt.parent.mkdir(parents=True, exist_ok=True)
    plugin = Path(__file__).resolve().parents[1]
    cli = shutil.which("paseo")
    if not cli or not shutil.which("grok"):
        ap.error("paseo and grok are required on PATH")
    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    with tempfile.TemporaryDirectory(prefix="grok-speed-preview-") as tmp:
        root = Path(tmp)
        grok, paseo, workspace, home = [
            root / d for d in ("grok", "paseo", "workspace", "home")
        ]
        for d in (grok, paseo, workspace, home):
            d.mkdir()
        state = root / "speed"
        env = {
            k: v for k, v in os.environ.items() if not k.startswith(("PASEO_", "GROK_"))
        }
        env.update(
            HOME=str(home),
            GROK_HOME=str(grok),
            PASEO_HOME=str(paseo),
            GROK_BUILD_SPEED_DIR=str(state),
            GROK_DISABLE_AUTOUPDATER="1",
            XDG_CONFIG_HOME=str(home / "config"),
            XDG_DATA_HOME=str(home / "data"),
            XDG_CACHE_HOME=str(home / "cache"),
        )
        if not args.port:
            with socket.socket() as free:
                free.bind(("127.0.0.1", 0))
                port = free.getsockname()[1]
        else:
            port = args.port
        addr = f"127.0.0.1:{port}"
        relay = subprocess.Popen(
            [
                "node",
                str(plugin / "server/responses-speed.mjs"),
                str(state),
                urls.pop(),
                "0",
                str(args.receipt.resolve()),
            ],
            env=env,
            stdout=subprocess.PIPE,
            text=True,
        )
        attempted = False
        try:
            line = relay.stdout.readline().strip()
            if not line.startswith("Listening on http://127.0.0.1:"):
                raise RuntimeError("Speed adapter did not start")
            (grok / "config.toml").write_text(preview_config(source, line.split()[-1]))
            for name in (
                "requirements.toml",
                "managed_config.toml",
                "managed_config.sig.json",
                "managed_identity.sig.json",
                "settings.json",
                "AGENTS.md",
                "GROK.md",
            ):
                if (source_home / name).is_file():
                    shutil.copyfile(source_home / name, grok / name)
            (paseo / "config.json").write_text(
                json.dumps(
                    {
                        "version": 1,
                        "daemon": {"listen": addr, "relay": {"enabled": False}},
                        "features": {"webUi": {"enabled": True, "distDir": str(dist)}},
                        "pluginsEnabled": True,
                        "plugins": {
                            "paseo-grok-build": {
                                "source": "directory",
                                "path": str(plugin),
                                "enabled": True,
                            }
                        },
                    }
                )
            )
            attempted = True
            subprocess.run(
                [cli, "start", "--home", str(paseo), "--timeout", "35"],
                env=env,
                check=True,
                timeout=50,
                stdout=subprocess.DEVNULL,
            )
            subprocess.run(
                [
                    cli,
                    "workspace",
                    "create",
                    "--host",
                    addr,
                    "--path",
                    str(workspace),
                    "--title",
                    "Grok speed preview",
                    "--isolation",
                    "local",
                    "--json",
                ],
                env=env,
                check=True,
                timeout=30,
                stdout=subprocess.DEVNULL,
            )
            print(
                f"MAACS preview http://{addr}  |  workspace: Grok speed preview",
                flush=True,
            )
            print(
                "Stop this preview with Ctrl-C. The isolated profiles are temporary.",
                flush=True,
            )
            while not stop.wait(1):
                if relay.poll() is not None:
                    raise RuntimeError("Speed adapter exited")
        finally:
            try:
                if attempted:
                    subprocess.run(
                        [
                            cli,
                            "daemon",
                            "stop",
                            "--home",
                            str(paseo),
                            "--timeout",
                            "15",
                        ],
                        env=env,
                        timeout=25,
                        stdout=subprocess.DEVNULL,
                    )
            finally:
                relay.terminate()
                relay.wait(timeout=10)


if __name__ == "__main__":
    main()
