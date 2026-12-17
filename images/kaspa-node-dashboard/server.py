"""Backend of the Kaspa node dashboard.

Serves the web page and /api/info/dashboard. The data comes from the node's JSON RPC. While the
node is syncing, the progress details come from its log file, as the RPC does not provide them.
"""
import asyncio
import json
import logging
import os
import re
import time
from datetime import datetime
from pathlib import Path

import aiohttp
from aiohttp import web

RPC_URL = f"ws://{os.getenv('KASPAD_HOST', 'kaspad')}:{os.getenv('KASPAD_RPC_PORT', '18110')}"
LOG_FILE = Path(os.getenv("KASPAD_LOG_FILE", "/node/.rusty-kaspa/kaspa-mainnet/logs/rusty-kaspa.log"))
WEB_ROOT = Path(os.getenv("WEB_ROOT", "/app/web"))
PORT = int(os.getenv("PORT", "4321"))

POLL_INTERVAL = 5
RPC_TIMEOUT = 15
LOG_TAIL_BYTES = 512 * 1024

log = logging.getLogger("dashboard")

# Log message -> (phase shown on the page, start %, end %, description).
# The first group named "pct" is scaled between start and end.
IBD_STEPS = [
    (re.compile(r"IBD started with peer"), "IBD Negotiation", 2, 2, "Negotiating with a peer"),
    (re.compile(r"IBD chain negotiation with peer"), "IBD Negotiation", 5, 5, "Negotiating with a peer"),
    (re.compile(r"Starting IBD with headers proof"), "Headers Proof IBD", 10, 10, "Requesting the headers proof"),
    (re.compile(r"Received headers proof with overall (?P<n>\d+) headers"), "Headers Proof IBD", 15, 15, "Validating {n} proof headers"),
    (re.compile(r"Starting to process (?P<n>\d+) trusted blocks"), "Headers Proof IBD", 20, 20, "Processing {n} trusted blocks"),
    (re.compile(r"Processed \d+ trusted blocks in the last .* \(total (?P<n>\d+)\)"), "Headers Proof IBD", 25, 25, "{n} trusted blocks processed"),
    (re.compile(r"IBD: Processed (?P<n>\d+) block headers \((?P<pct>\d+)%\)"), "Headers Proof IBD", 30, 50, "{n} block headers processed ({pct}%)"),
    (re.compile(r"Received \d+ UTXO set chunks so far, totaling in (?P<n>\d+) UTXOs"), "Headers Proof IBD", 55, 55, "Receiving the UTXO set: {n} so far"),
    (re.compile(r"Finished receiving the UTXO set\. Total UTXOs: (?P<n>\d+)"), "Headers Proof IBD", 60, 60, "UTXO set received: {n}"),
    (re.compile(r"IBD: searching for missing block bodies"), "Block Download", 60, 60, "Searching for missing blocks"),
    (re.compile(r"IBD: Processed (?P<n>\d+) blocks \((?P<pct>\d+)%\)"), "Block Download", 60, 98, "{n} blocks processed ({pct}%)"),
    (re.compile(r"IBD with peer \S+ completed successfully"), "Finalization", 99, 99, "Catching up with the newest blocks"),
    (re.compile(r"IBD with peer \S+ completed with error"), "IBD Negotiation", 2, 2, "A peer failed, retrying with another one"),
]
LOG_TIME = re.compile(r"^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}[+-]\d\d:\d\d) ")
PEER_VERSION = re.compile(r"/kaspad:([0-9A-Za-z.+-]{1,40})")
ADDRESS = re.compile(r"[^0-9A-Za-z.:\[\]-]")


def read_sync_progress(lines):
    """Returns the progress of the latest initial block download found in the log lines."""
    result = {"phase": "IBD Negotiation", "percentage": 0, "message": "Looking for peers to sync from"}
    for line in lines:
        if " IBD" not in line and "trusted" not in line and "UTXO" not in line and "headers proof" not in line:
            continue
        for pattern, phase, start, end, text in IBD_STEPS:
            match = pattern.search(line)
            if match is None:
                continue
            groups = match.groupdict()
            percentage = start + (end - start) * int(groups.get("pct") or 0) / 100
            if "n" in groups:
                groups["n"] = f"{int(groups['n']):,}"
            result = {"phase": phase, "percentage": percentage, "message": text.format(**groups)}
            break
    return result


def tail_log():
    try:
        with LOG_FILE.open("rb") as file:
            size = file.seek(0, os.SEEK_END)
            file.seek(max(0, size - LOG_TAIL_BYTES))
            return file.read().decode("utf-8", "replace").splitlines()
    except OSError:
        return []


def read_start_time():
    """Returns when the node was last started, or None once that line was rotated out of the log."""
    started = None
    try:
        with LOG_FILE.open("rb") as file:
            for line in file:
                if b"] kaspad v" in line:
                    match = LOG_TIME.match(line.decode("utf-8", "replace"))
                    if match:
                        started = datetime.fromisoformat(match[1]).timestamp()
    except OSError:
        pass
    return started


def format_duration(seconds):
    minutes, seconds = divmod(int(seconds), 60)
    hours, minutes = divmod(minutes, 60)
    days, hours = divmod(hours, 24)
    if days:
        return f"{days}d {hours}h {minutes}m"
    if hours:
        return f"{hours}h {minutes}m"
    return f"{minutes}m {seconds}s"


def convert_peer(peer):
    """Converts a peer of getConnectedPeerInfo, whose fields are in snake case unlike other calls.

    Peers choose their own user agent, so only let through the characters of a version.
    """
    address = peer.get("address", "")
    if isinstance(address, dict):
        address = f"{address.get('ip', '')}:{address.get('port', '')}"
    version = PEER_VERSION.search(peer.get("user_agent") or "")
    return {
        "address": ADDRESS.sub("", str(address)),
        "version": version[1] if version else "Unknown",
        "isOutbound": bool(peer.get("is_outbound")),
        "isIbdPeer": bool(peer.get("is_ibd_peer")),
        "pingMs": int(peer.get("last_ping_duration") or 0),
        "connected_time": int(peer.get("time_connected") or 0) // 1000,
    }


class Node:
    """Polls the node and keeps the latest data for the page."""

    def __init__(self):
        self.connected = False
        self.data = None
        self.started = None
        self.request_id = 0

    async def call(self, ws, method):
        self.request_id += 1
        await ws.send_json({"id": self.request_id, "method": method, "params": {}})
        while True:
            message = await ws.receive(timeout=RPC_TIMEOUT)
            if message.type != aiohttp.WSMsgType.TEXT:
                raise ConnectionError(f"the node closed the connection ({message.type.name})")
            response = json.loads(message.data)
            if response.get("id") != self.request_id:
                continue
            if "error" in response:
                raise RuntimeError(f"{method}: {response['error']}")
            return response["params"]

    async def refresh(self, ws):
        info = await self.call(ws, "getInfo")
        server = await self.call(ws, "getServerInfo")
        dag = await self.call(ws, "getBlockDagInfo")
        peers = [convert_peer(peer) for peer in (await self.call(ws, "getConnectedPeerInfo"))["peerInfo"]]

        synced = bool(info["isSynced"])
        if synced:
            progress = {"phase": "Complete", "percentage": 100, "message": f"Node fully synced with {dag['blockCount']:,} blocks"}
        else:
            progress = read_sync_progress(await asyncio.to_thread(tail_log))

        network = server["networkId"]
        self.data = {
            "kaspad": {
                "version": info["serverVersion"],
                "network": network if network.startswith("kaspa") else f"kaspa-{network}",
                "isSynced": synced,
                "isUtxoIndexed": bool(info["isUtxoIndexed"]),
                "p2pId": info["p2pId"],
            },
            "syncProgress": progress,
            "blockdag": {key: dag[key] for key in ("blockCount", "headerCount", "difficulty", "virtualDaaScore")},
            "mempool": {"size": info["mempoolSize"]},
            "peers": peers,
        }

    async def run(self):
        last_error = None
        async with aiohttp.ClientSession() as session:
            while True:
                try:
                    async with session.ws_connect(RPC_URL, max_msg_size=0, timeout=aiohttp.ClientWSTimeout(ws_close=5)) as ws:
                        self.started = await asyncio.to_thread(read_start_time)
                        while True:
                            await self.refresh(ws)
                            if not self.connected:
                                log.info("Connected to the node at %s", RPC_URL)
                            self.connected, last_error = True, None
                            await asyncio.sleep(POLL_INTERVAL)
                except asyncio.CancelledError:
                    raise
                except Exception as error:  # the node may be starting, stopping or busy
                    self.connected = False
                    if repr(error) != last_error:
                        last_error = repr(error)
                        log.warning("Node not available, retrying: %s", last_error)
                await asyncio.sleep(POLL_INTERVAL)

    def dashboard(self):
        connection = {"connected": self.connected, "ready": self.connected and self.data is not None}
        if not connection["ready"]:
            return {"connection": connection}

        peers = self.data["peers"]
        outbound = sum(peer["isOutbound"] for peer in peers)
        pings = [peer["pingMs"] for peer in peers if peer["pingMs"] > 0]
        uptime = format_duration(time.time() - self.started) if self.started else None
        return {
            **self.data,
            "connection": connection,
            "kaspad": {**self.data["kaspad"], "uptime": {"uptime_formatted": uptime}},
            "peers": {
                "total": len(peers),
                "outbound": outbound,
                "inbound": len(peers) - outbound,
                "averagePing": round(sum(pings) / len(pings)) if pings else None,
                "ibdPeerCount": sum(peer["isIbdPeer"] for peer in peers),
                "details": peers,
            },
        }


NODE = web.AppKey("node", Node)


async def get_dashboard(request):
    return web.json_response(request.app[NODE].dashboard())


async def get_index(_request):
    return web.FileResponse(WEB_ROOT / "index.html")


async def no_cache(_request, response):
    response.headers["Cache-Control"] = "no-cache"


async def poll_node(app):
    task = asyncio.create_task(app[NODE].run())
    yield
    task.cancel()


def create_app():
    app = web.Application()
    app[NODE] = Node()
    app.cleanup_ctx.append(poll_node)
    app.on_response_prepare.append(no_cache)
    app.router.add_get("/api/info/dashboard", get_dashboard)
    app.router.add_get("/", get_index)
    app.router.add_static("/", WEB_ROOT)
    return app


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    web.run_app(create_app(), port=PORT, access_log=None)
