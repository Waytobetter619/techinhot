import assert from 'node:assert/strict';
import { test } from 'node:test';

test('Miniflux groups by feed ID, acknowledges successful batches and retries unread entries', async (t) => {
  // Configure this test process before the feeder reads its environment.
  delete process.env.TECHINHOT_INGEST_PATH;
  Object.assign(process.env, {
    MINIFLUX_URL: 'http://miniflux.test',
    TECHINHOT_API_URL: 'http://ingest.test',
    FEEDER_BLACKLIST: '促销',
    FEEDER_WHITELIST: '',
    FEEDER_MARK_FILTERED_READ: 'true',
    FEEDER_BATCH_SIZE: '100',
  });
  const { runOnce } = await import('../scripts/feeders/miniflux-feeder.ts');
  const entry = (id: number, feedId: number, title = String(id)) => ({
    id, title, url: `https://example.org/${id}`, content: '', published_at: '2026-11-30', author: '',
    feed: { id: feedId, title: '同名订阅', site_url: 'https://example.org', feed_url: `https://example.org/rss/${feedId}` },
  });
  const firstFeed = Array.from({ length: 51 }, (_, i) => entry(i + 1, 17));
  const entries = [firstFeed[0]!, entry(52, 21), ...firstFeed.slice(1), entry(53, 21, '促销'), entry(54, 99, '促销'), { ...entry(55, 99), url: 'bad' }];
  const read = new Set<number>();
  const posts: Array<{ sourceId: string; sourceName: string; miniflux: { filteredIds: number[] }; items: Array<{ title: string }> }> = [];
  let rejectLastBatch = true;
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.origin === 'http://miniflux.test' && url.pathname === '/v1/entries') {
      if (init?.method === 'PUT') {
        const update = JSON.parse(String(init.body));
        assert.equal(update.status, 'read');
        for (const id of update.entry_ids) read.add(id);
        return new Response(null, { status: 204 });
      }
      return Response.json({ entries: entries.filter(({ id }) => !read.has(id)) });
    }
    assert.equal(url.href, 'http://ingest.test/api/ingest/items');
    assert.equal(init?.method, 'POST');
    const body = JSON.parse(String(init.body));
    posts.push(body);
    if (body.items[0]?.title === '51' && rejectLastBatch) return new Response(null, { status: 503 });
    return Response.json({ ok: true, created: body.items.length });
  });

  await runOnce();
  assert.deepEqual(posts.map(({ sourceId, sourceName, items }) => [sourceId, sourceName, items.map(i => i.title)]), [
    ['miniflux-17', '同名订阅', firstFeed.slice(0, 50).map(i => i.title)],
    ['miniflux-17', '同名订阅', ['51']],
    ['miniflux-21', '同名订阅', ['52']],
    ['miniflux-99', '同名订阅', []],
  ]);
  assert.deepEqual(posts.map(post => post.miniflux.filteredIds), [[], [], [53], [54, 55]]);
  assert.deepEqual(entries.filter(e => !read.has(e.id)).map(e => e.id), [51]);

  rejectLastBatch = false;
  await runOnce();
  assert.equal(posts.length, 5);
  assert.deepEqual(posts[4], posts[1]);
  assert.equal(read.size, entries.length);
});

test('stream delivery waits for the ingest receipt before marking the Miniflux entry read', async t => {
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname === '/api/ingest/miniflux/ack') return Response.json({received: confirmed});
    if (url.hostname === 'broker.test') {
      assert.equal((init?.headers as Record<string,string>).Authorization, undefined);
      const record = JSON.parse(String(init?.body)).records[0];
      assert.equal(record.value.miniflux.passedIds[0],41);
      published++;
      return Response.json({offsets:[{partition:0,offset:0}]});
    }
    if (init?.method==='PUT') { marked++;return new Response(null,{status:204}); }
    return Response.json({entries:[{id:41,title:'stream fixture',content:'',url:'https://example.org/41',published_at:'2026-12-01',
      feed:{id:9,title:'feed',site_url:'https://example.org',feed_url:'https://example.org/rss'}}]});
  });
  let confirmed=false, published=0, marked=0;
  process.env.FEEDER_STREAM_URL='http://broker.test/topics/techinhot.ingest';
  try {
    const moduleUrl=new URL('../scripts/feeders/miniflux-feeder.ts?stream-test',import.meta.url);
    const {runOnce}=await import(moduleUrl.href);
    await runOnce(); assert.equal(published,1);assert.equal(marked,0);
    confirmed=true;
    await runOnce();assert.equal(published,1);assert.equal(marked,1);
  } finally {delete process.env.FEEDER_STREAM_URL;}
});
