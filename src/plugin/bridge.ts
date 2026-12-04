/**
 * 编解码的消息桥：主线程没有 canvas，只能在 UI iframe 里解/编码。
 *
 * 两端各一个函数：
 * - 主线程 `createBridgeCodec(send)` 得到一个 `Codec`，调用方完全看不出它在跨线程；
 * - UI 端 `serveCodec(codec, send)` 用浏览器 canvas 实现真正干活的编解码。
 *
 * 消息里只放 `Uint8Array` 与纯对象——Figma 的 postMessage 不支持 Blob / ArrayBuffer。
 * 协议有单测（test/plugin-bridge.test.ts），不需要打开 Figma 就能验证。
 */

import type { RgbaImage } from '../core/types.ts';
import type { Codec } from './contract.ts';

export type BridgeRequest =
  | { type: 'codec/decode'; id: number; bytes: Uint8Array }
  | { type: 'codec/encode'; id: number; image: RgbaImage };

export type BridgeResponse =
  | { type: 'codec/decoded'; id: number; image: RgbaImage }
  | { type: 'codec/encoded'; id: number; bytes: Uint8Array }
  | { type: 'codec/error'; id: number; message: string };

export type BridgeMessage = BridgeRequest | BridgeResponse;

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type BridgeCodec = {
  codec: Codec;
  /** 把 UI 端发回来的响应交给桥（主线程 onmessage 里调用）。 */
  receive(response: BridgeResponse): void;
  /** 还没等到响应的请求数；用于测试与"是否有请求悬着"的诊断。 */
  pendingCount(): number;
};

/** 主线程端：把异步请求编号、发出去，等 UI 端按 id 回话。 */
export function createBridgeCodec(send: (request: BridgeRequest) => void): BridgeCodec {
  let nextId = 1;
  const pending = new Map<
    number,
    {
      resolve: (value: never) => void;
      reject: (error: Error) => void;
    }
  >();

  function request<T>(build: (id: number) => BridgeRequest): Promise<T> {
    const id = nextId;
    nextId += 1;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: resolve as (value: never) => void, reject });
      try {
        send(build(id));
      } catch (error) {
        pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  return {
    codec: {
      decode(bytes) {
        return request<RgbaImage>((id) => ({ type: 'codec/decode', id, bytes }));
      },
      encodePng(image) {
        return request<Uint8Array>((id) => ({ type: 'codec/encode', id, image }));
      },
    },
    receive(response) {
      const slot = pending.get(response.id);
      // 认不出的 id 可能是上一轮取消掉的请求：丢掉即可，不能把整个插件搞挂。
      if (!slot) return;
      pending.delete(response.id);
      if (response.type === 'codec/error') {
        slot.reject(new Error(response.message));
        return;
      }
      if (response.type === 'codec/decoded') {
        slot.resolve(response.image as never);
        return;
      }
      slot.resolve(response.bytes as never);
    },
    pendingCount() {
      return pending.size;
    },
  };
}

export type CodecServer = {
  /** 把主线程发来的请求交给 server（UI 的 onmessage 里调用）。 */
  receive(request: BridgeRequest): void;
};

/** UI 端：收到请求 → 用注入的 Codec 干活 → 把结果按同一个 id 发回去。 */
export function serveCodec(
  codec: Codec,
  send: (response: BridgeResponse) => void,
): CodecServer {
  return {
    receive(request) {
      if (request.type === 'codec/decode') {
        void codec.decode(request.bytes).then(
          (image) => send({ type: 'codec/decoded', id: request.id, image }),
          (error) => send({ type: 'codec/error', id: request.id, message: message(error) }),
        );
        return;
      }
      void codec.encodePng(request.image).then(
        (bytes) => send({ type: 'codec/encoded', id: request.id, bytes }),
        (error) => send({ type: 'codec/error', id: request.id, message: message(error) }),
      );
    },
  };
}
