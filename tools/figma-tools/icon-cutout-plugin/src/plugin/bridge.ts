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
import { asError, message } from '../errors.ts';
import type { Codec } from './contract.ts';

export type BridgeRequest =
  | { type: 'codec/decode'; id: number; bytes: Uint8Array }
  | { type: 'codec/encode'; id: number; image: RgbaImage };

export type BridgeResponse =
  | { type: 'codec/decoded'; id: number; image: RgbaImage }
  | { type: 'codec/encoded'; id: number; bytes: Uint8Array }
  | { type: 'codec/error'; id: number; message: string };

export type BridgeMessage = BridgeRequest | BridgeResponse;

export type BridgeCodec = {
  codec: Codec;
  /** 把 UI 端发回来的响应交给桥（主线程 onmessage 里调用）。 */
  receive(response: BridgeResponse): void;
  /** 还没等到响应的请求数；用于测试与"是否有请求悬着"的诊断。 */
  pendingCount(): number;
};

/**
 * 未决请求的槽位。
 *
 * 用"请求种类 + 各自类型的 resolve"而不是 `resolve(value: never)`：后者要靠
 * `as never` 把 RGBA 和字节塞进同一个签名，类型系统完全帮不上忙。
 * 现在 decode 的 Promise 只能被 `codec/decoded` 兑现、encode 的只能被 `codec/encoded` 兑现，
 * 响应错位会在编译期与运行期都被挡住。
 */
type PendingRequest =
  | { kind: 'decode'; resolve: (image: RgbaImage) => void; reject: (error: Error) => void }
  | { kind: 'encode'; resolve: (bytes: Uint8Array) => void; reject: (error: Error) => void };

/** 主线程端：把异步请求编号、发出去，等 UI 端按 id 回话。 */
export function createBridgeCodec(send: (request: BridgeRequest) => void): BridgeCodec {
  let nextId = 1;
  const pending = new Map<number, PendingRequest>();

  function decode(bytes: Uint8Array): Promise<RgbaImage> {
    const id = nextId;
    nextId += 1;
    return new Promise<RgbaImage>((resolve, reject) => {
      pending.set(id, { kind: 'decode', resolve, reject });
      try {
        send({ type: 'codec/decode', id, bytes });
      } catch (error) {
        pending.delete(id);
        reject(asError(error));
      }
    });
  }

  function encodePng(image: RgbaImage): Promise<Uint8Array> {
    const id = nextId;
    nextId += 1;
    return new Promise<Uint8Array>((resolve, reject) => {
      pending.set(id, { kind: 'encode', resolve, reject });
      try {
        send({ type: 'codec/encode', id, image });
      } catch (error) {
        pending.delete(id);
        reject(asError(error));
      }
    });
  }

  return {
    codec: { decode, encodePng },
    receive(response) {
      const slot = pending.get(response.id);
      // 认不出的 id 可能是上一轮取消掉的请求：丢掉即可，不能把整个插件搞挂。
      if (!slot) return;
      pending.delete(response.id);

      if (response.type === 'codec/error') {
        slot.reject(new Error(response.message));
        return;
      }
      if (slot.kind === 'decode' && response.type === 'codec/decoded') {
        slot.resolve(response.image);
        return;
      }
      if (slot.kind === 'encode' && response.type === 'codec/encoded') {
        slot.resolve(response.bytes);
        return;
      }
      // 走到这里说明两端协议错位：把 Promise reject 掉，别让它永远悬着。
      slot.reject(new Error(`编解码响应类型不匹配：请求 ${slot.kind}，收到 ${response.type}`));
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
