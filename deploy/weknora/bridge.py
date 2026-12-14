"""Bind fixed loopback sockets in one namespace and serve them from the other."""
import asyncio
import ctypes
import os
import socket
import sys

libc = ctypes.CDLL(None, use_errno=True)


def enter(fd):
    if libc.setns(fd, 0x40000000) != 0:
        raise OSError(ctypes.get_errno(), "network namespace")


def listener(port):
    return socket.create_server(("127.0.0.1", port))


async def copy(reader, writer):
    while True:
        chunk = await asyncio.wait_for(reader.read(65536), 300)
        if not chunk:
            writer.write_eof()
            return
        writer.write(chunk)
        await writer.drain()


async def forward(reader, writer, port):
    peer = None
    try:
        r, peer = await asyncio.wait_for(asyncio.open_connection("127.0.0.1", port), 8)
        await asyncio.gather(copy(reader, peer), copy(r, writer))
    except (OSError, asyncio.TimeoutError, ConnectionError):
        pass
    finally:
        writer.close()
        if peer:
            peer.close()


async def serve(routes):
    servers = []
    for sock, port in routes:
        servers.append(await asyncio.start_server(
            lambda r, w, p=port: forward(r, w, p), sock=sock))
    await asyncio.gather(*(s.serve_forever() for s in servers))


def main():
    with open("/proc/self/ns/net", "rb") as host, open("/proc/%d/ns/net" % int(sys.argv[1]), "rb") as isolated:
        if os.fstat(host.fileno()).st_ino == os.fstat(isolated.fileno()).st_ino:
            raise RuntimeError("expected isolated namespace")
        routes = [] if sys.argv[2] == "out" else [(listener(18780), 8080), (listener(18781), 80)]
        enter(isolated.fileno())
        if sys.argv[2] == "out":
            routes = [(listener(11440), 18792)]
            enter(host.fileno())
    os.setgroups([])
    os.setgid(65534)
    os.setuid(65534)
    asyncio.run(serve(routes))


if __name__ == "__main__":
    main()
