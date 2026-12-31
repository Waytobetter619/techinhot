"""Private origin. The overseas endpoint can only reach the loopback TechinHOT web service."""
import asyncio
import hmac
import os
import ssl
import sys

KEY = os.environ["ORIGIN_TOKEN"].encode()
if len(KEY) != 64:
    raise ValueError("origin credentials")
UPGRADE = b"techinhot-origin"
OK = b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: techinhot-origin\r\nConnection: Upgrade\r\n\r\n"


async def pump(reader, writer):
    while True:
        data = await reader.read(65536)
        if not data:
            return
        writer.write(data)
        await writer.drain()


async def join(a, b):
    jobs = [asyncio.create_task(pump(a[0], b[1])), asyncio.create_task(pump(b[0], a[1]))]
    try:
        await asyncio.wait(jobs, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for job in jobs:
            job.cancel()
        await asyncio.gather(*jobs, return_exceptions=True)
        for _, writer in (a, b):
            writer.close()


async def edge():
    pool = asyncio.LifoQueue(maxsize=48)

    async def register(r, w):
        try:
            header = await asyncio.wait_for(r.readuntil(b"\r\n\r\n"), 6)
            fields = {k.lower(): v.strip() for k, v in (line.split(b":", 1) for line in header.split(b"\r\n")[1:] if b":" in line)}
            if not hmac.compare_digest(fields.get(b"authorization", b""), b"Bearer " + KEY) or fields.get(b"upgrade") != UPGRADE:
                w.write(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")
                await w.drain()
            else:
                w.write(OK)
                await w.drain()
                # Idle TLS streams expire even when there are no visitors.
                retained = []
                for _ in range(pool.qsize()):
                    pair = pool.get_nowait()
                    pool.task_done()
                    if pair[0].at_eof() or pair[1].is_closing():
                        pair[1].close()
                    else:
                        retained.append(pair)
                for pair in reversed(retained):
                    pool.put_nowait(pair)
                pool.put_nowait((r,w))
                return
        except (OSError, asyncio.TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError, asyncio.QueueFull):
            pass
        w.close()

    async def forward(r, w):
        try:
            deadline = asyncio.get_running_loop().time() + 12
            while True:
                remaining = deadline - asyncio.get_running_loop().time()
                if remaining <= 0:
                    raise asyncio.TimeoutError()
                peer = await asyncio.wait_for(pool.get(), remaining)
                pool.task_done()
                if peer[0].at_eof() or peer[1].is_closing():
                    peer[1].close()
                    continue
                # Probe the origin before forwarding any HTTP bytes. Retry only the
                # handshake, never a request that may already have performed a write.
                try:
                    peer[1].write(b"WEB2")
                    await peer[1].drain()
                    if await asyncio.wait_for(peer[0].readexactly(4), 3) != b"RDY2":
                        raise ConnectionError("not ready")
                except (OSError, asyncio.TimeoutError, asyncio.IncompleteReadError):
                    peer[1].close()
                    continue
                await join((r, w), peer)
                return
        except (asyncio.TimeoutError,OSError):
            w.write(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nRetry-After: 5\r\n\r\n")
        finally:
            w.close()

    reg = await asyncio.start_server(register, "127.0.0.1", 13102, limit=8192)
    public = await asyncio.start_server(forward, "127.0.0.1", 13101)
    await asyncio.gather(reg.serve_forever(), public.serve_forever())


async def origin():
    host = os.environ["ORIGIN_HOST"]
    context = ssl.create_default_context()
    header = ("GET /internal/techinhot/origin HTTP/1.1\r\nHost: "+host+
              "\r\nConnection: Upgrade\r\nUpgrade: techinhot-origin\r\nAuthorization: Bearer ").encode()+KEY+b"\r\n\r\n"

    async def slot(i):
        await asyncio.sleep(i/15)
        delay = 1
        while True:
            w = None
            try:
                r,w = await asyncio.wait_for(asyncio.open_connection(os.environ.get("ORIGIN_IP",host),443,
                                            ssl=context,server_hostname=host),18)
                w.write(header)
                await w.drain()
                response = await asyncio.wait_for(r.readuntil(b"\r\n\r\n"),12)
                if not response.startswith(b"HTTP/1.1 101 "):
                    raise ConnectionError("upgrade")
                delay = 1
                call = await asyncio.wait_for(r.readexactly(4), 28+i)
                if call not in (b"WEB2", b"WEB\n"):
                    raise ConnectionError("invalid request")
                backend = await asyncio.open_connection("127.0.0.1",13100)
                if call == b"WEB2":
                    w.write(b"RDY2")
                await join((r,w),backend)
            except (OSError, asyncio.IncompleteReadError, asyncio.TimeoutError, asyncio.LimitOverrunError):
                await asyncio.sleep(delay)
                delay = min(delay*2,12)
            finally:
                if w:
                    w.close()

    await asyncio.gather(*(slot(i) for i in range(20)))


if __name__ == "__main__":
    asyncio.run({"edge":edge,"origin":origin}[sys.argv[1]]())
