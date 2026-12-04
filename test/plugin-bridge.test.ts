import test from 'node:test';
import assert from 'node:assert/strict';

import { createBridgeCodec, serveCodec } from '../src/plugin/bridge.ts';
import type { BridgeMessage } from '../src/plugin/bridge.ts';
import type { Codec } from '../src/plugin/contract.ts';
import type { RgbaImage } from '../src/core/types.ts';

const IMAGE: RgbaImage = { data: new Uint8Array([255, 0, 0, 255]), width: 1, height: 1 };

/** 把主线程端与 UI 端用微任务接起来，模拟 postMessage 的异步投递。 */
function connect(codec: Codec) {
  let server: ReturnType<typeof serveCodec>;
  const client = createBridgeCodec((message: BridgeMessage) => {
    queueMicrotask(() => server.receive(message as never));
  });
  server = serveCodec(codec, (message) => {
    queueMicrotask(() => client.receive(message));
  });
  return { client, server, codec };
}

const echoCodec: Codec = {
  async decode(bytes) {
    assert.deepEqual(bytes, new Uint8Array([1, 2, 3]));
    return IMAGE;
  },
  async encodePng(image) {
    assert.equal(image, IMAGE);
    return new Uint8Array([9, 8, 7]);
  },
};

test('桥：解码请求经消息往返后拿到 RGBA 与宽高', async () => {
  const { client } = connect(echoCodec);

  const image = await client.codec.decode(new Uint8Array([1, 2, 3]));

  assert.equal(image.width, 1);
  assert.equal(image.height, 1);
  assert.deepEqual(image.data, new Uint8Array([255, 0, 0, 255]));
  assert.equal(client.pendingCount(), 0);
});

test('桥：编码请求经消息往返后拿到 PNG 字节', async () => {
  const { client } = connect(echoCodec);

  const bytes = await client.codec.encodePng(IMAGE);

  assert.deepEqual(bytes, new Uint8Array([9, 8, 7]));
});

test('桥：UI 端解码失败 → 主线程的 Promise 以同一条错误信息 reject', async () => {
  const { client } = connect({
    async decode() {
      throw new Error('这不是图片');
    },
    async encodePng() {
      throw new Error('不该调用');
    },
  });

  await assert.rejects(client.codec.decode(new Uint8Array([0])), /这不是图片/);
  assert.equal(client.pendingCount(), 0);
});

test('桥：并发的两个请求按 id 各归各，响应乱序也不串', async () => {
  const order: number[] = [];
  const slowCodec: Codec = {
    async decode(bytes) {
      const id = bytes[0];
      order.push(id);
      // 第一个请求故意比第二个慢。
      await new Promise((resolve) => setTimeout(resolve, id === 1 ? 20 : 1));
      return { data: new Uint8Array([id]), width: id, height: id };
    },
    async encodePng() {
      throw new Error('不该调用');
    },
  };
  const { client } = connect(slowCodec);

  const [first, second] = await Promise.all([
    client.codec.decode(new Uint8Array([1])),
    client.codec.decode(new Uint8Array([2])),
  ]);

  assert.deepEqual(order, [1, 2]);
  assert.equal(first.width, 1);
  assert.equal(second.width, 2);
  assert.equal(first.data[0], 1);
  assert.equal(second.data[0], 2);
});

test('桥：收到不认识的响应 id 直接忽略，不抛错也不影响未决请求', async () => {
  const { client } = connect(echoCodec);

  assert.doesNotThrow(() =>
    client.receive({ type: 'codec/decoded', id: 999, image: IMAGE }),
  );

  const image = await client.codec.decode(new Uint8Array([1, 2, 3]));
  assert.equal(image.width, 1);
});

test('桥：响应类型与请求错位时 reject，不让 Promise 永远悬着', async () => {
  const sent: BridgeMessage[] = [];
  const client = createBridgeCodec((message) => sent.push(message));

  const pending = client.codec.decode(new Uint8Array([1]));
  assert.equal(client.pendingCount(), 1);

  // 解码请求收到了编码响应：这是两端协议 bug，必须变成可捕获的错误。
  client.receive({ type: 'codec/encoded', id: 1, bytes: new Uint8Array([9]) });

  await assert.rejects(pending, /类型不匹配/);
  assert.equal(client.pendingCount(), 0);
});
