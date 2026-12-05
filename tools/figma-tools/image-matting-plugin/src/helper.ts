/**
 * 本机智能抠图助手客户端（#50）。
 *
 * 只与 http://localhost:38474 通信：Bearer 令牌、超时 + Abort、明确的错误分类。
 * 不在这里访问 Figma API；字节解码与 PNG 尺寸读取都在 UI 内完成，避免把图片
 * 交给主线程做额外处理。错误分类用于区分「助手离线」「模型缺失」与「处理失败」，
 * 让面板给出不同的可操作提示。
 */

export const HELPER_ADDRESS = 'http://localhost:38474';
export const HELPER_TOKEN_LENGTH = 64;
export const DEFAULT_HEALTH_TIMEOUT_MS = 5_000;
export const DEFAULT_MATTING_TIMEOUT_MS = 120_000;
export const DEFAULT_CLAIM_TIMEOUT_MS = 5_000;

const ADDRESS_PATTERN = /^http:\/\/(?:localhost|127\.0\.0\.1):\d{1,5}$/;
const TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

export type HelperEngineState = 'ready' | 'missing-model' | 'unavailable';

export interface HelperEngineStatus {
  state: HelperEngineState;
  model: string;
  modelPath: string;
  message: string;
}

export interface HelperHealth {
  protocol: 1;
  version: string;
  engine: HelperEngineStatus;
}

export interface Pairing {
  schemaVersion: 1;
  address: string;
  token: string;
}

/**
 * 错误码的唯一来源：消息、是否属于已知协议码、对应的 HTTP 状态都在这里。
 * 新增错误码只需加一条表项（需要时再补 `status`），不用同步多个映射。
 */
const ERROR_TABLE = {
  'invalid-pairing': {
    message: '配对信息无效：地址只能是 http://localhost:<端口>，令牌是 token 文件中的 64 位小写十六进制。'
  },
  offline: {
    message: '智能抠图助手未连接：请在 tools/figma-tools/matting-helper 启动本机助手（start-matting-helper.bat，或 python -m myfigma_matting），看到 LISTEN 后重试。'
  },
  timeout: {
    message: '智能抠图助手响应超时：请确认助手窗口仍在运行；首次推理要加载模型，稍等后重试。'
  },
  aborted: { message: '已取消本次智能抠图请求。' },
  unauthorized: {
    message: '配对失败：请重新从 %LOCALAPPDATA%\\MyFigmaMatting\\token 复制令牌并配对。',
    status: 401
  },
  forbidden: {
    message: '助手拒绝了连接来源：请使用 http://localhost:38474，并从 Figma 桌面端重试。',
    status: 403
  },
  'bad-request': { message: '请求无效：请重新选择图片后再试。', status: 400 },
  'too-large': { message: '图片超过助手允许的大小（32 MiB）：请换更小的源图。', status: 413 },
  'unsupported-type': { message: '助手只接受 PNG 或 JPEG 图片。', status: 415 },
  'model-missing': {
    message: '模型缺失：请把 isnet-general-use.onnx 放到助手提示的模型路径（助手不会自动下载）。',
    status: 409
  },
  'processing-failed': {
    message: '智能抠图处理失败：请查看助手窗口的输出后重试。',
    status: 500
  },
  protocol: { message: '助手协议版本不兼容：请更新工具箱中的智能抠图助手后重试。' },
  'bad-response': { message: '助手返回了无法识别的内容：请更新助手或重试。' }
} as const;

export type HelperErrorCode = keyof typeof ERROR_TABLE;

const KNOWN_CODES = Object.keys(ERROR_TABLE) as HelperErrorCode[];

/** HTTP 状态到错误码：同样从唯一错误表派生，避免两处配置漂移。 */
const STATUS_CODES: Record<number, HelperErrorCode> = {};
for (const [code, entry] of Object.entries(ERROR_TABLE)) {
  const status = (entry as { status?: number }).status;
  if (status !== undefined) STATUS_CODES[status] = code as HelperErrorCode;
}

function errorText(code: HelperErrorCode): string {
  return ERROR_TABLE[code].message;
}

export class HelperError extends Error {
  readonly code: HelperErrorCode;
  readonly status: number | undefined;

  constructor(code: HelperErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'HelperError';
    this.code = code;
    this.status = status;
  }
}

export interface ResponseLike {
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface RequestInitLike {
  method: string;
  headers: Record<string, string>;
  body?: Uint8Array;
  signal: AbortSignal;
  cache: 'no-store';
  credentials: 'omit';
  redirect: 'error';
}

export type FetchLike = (url: string, init: RequestInitLike) => Promise<ResponseLike>;

export interface HelperClientOptions {
  fetch?: FetchLike;
  healthTimeoutMs?: number;
  mattingTimeoutMs?: number;
}

export type MattingResult =
  | { status: 'ok'; png: Uint8Array; width: number; height: number }
  | { status: 'skipped'; reason: string; message: string };

export function isPairing(value: unknown): value is Pairing {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<Pairing>;
  return candidate.schemaVersion === 1
    && typeof candidate.address === 'string' && ADDRESS_PATTERN.test(candidate.address)
    && typeof candidate.token === 'string' && TOKEN_PATTERN.test(candidate.token);
}

export function normalizePairing(address: string, token: string): Pairing {
  const trimmedAddress = String(address ?? '').trim().replace(/\/+$/, '');
  const trimmedToken = String(token ?? '').trim();
  if (!ADDRESS_PATTERN.test(trimmedAddress)) {
    throw new HelperError('invalid-pairing',
      '地址无效：只允许 http://localhost 或 127.0.0.1 的本机助手地址。');
  }
  if (!TOKEN_PATTERN.test(trimmedToken)) {
    throw new HelperError('invalid-pairing',
      '令牌无效：请输入 token 文件中的 64 位小写十六进制令牌。');
  }
  return { schemaVersion: 1, address: trimmedAddress, token: trimmedToken };
}

export function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (!bytes || bytes.length < 24) return null;
  for (let index = 0; index < PNG_SIGNATURE.length; index += 1) {
    if (bytes[index] !== PNG_SIGNATURE[index]) return null;
  }
  const readUint32 = (offset: number): number =>
    ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
  const width = readUint32(16);
  const height = readUint32(20);
  if (!width || !height || width > 1_000_000 || height > 1_000_000) return null;
  return { width, height };
}

export function describeHelperError(error: unknown): string {
  if (error instanceof HelperError) return error.message;
  return error instanceof Error ? error.message : '智能抠图失败，请重试。';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object';
}

const defaultFetch: FetchLike = (url, init) =>
  (fetch(url, init as unknown as RequestInit) as unknown as Promise<ResponseLike>);

interface RawRequest {
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: Uint8Array;
}

/**
 * 统一的本机请求管道：超时、外部取消、失败分类（offline / timeout / aborted）。
 * 健康检查、智能抠图与免配对认领共用它，错误码因此保持一致。
 */
async function sendRequest(fetchImpl: FetchLike, url: string, raw: RawRequest, timeoutMs: number,
  external?: AbortSignal): Promise<ResponseLike> {
  if (external?.aborted) throw new HelperError('aborted', errorText('aborted'));
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  external?.addEventListener('abort', onExternalAbort, { once: true });
  let rejectTimeout: ((error: HelperError) => void) | undefined;
  const timeout = new Promise<never>((_resolve, reject) => { rejectTimeout = reject; });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
    rejectTimeout?.(new HelperError('timeout', errorText('timeout')));
  }, timeoutMs);
  try {
    const request = fetchImpl(url, {
      method: raw.method,
      headers: raw.headers,
      ...(raw.body === undefined ? {} : { body: raw.body }),
      signal: controller.signal,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error'
    });
    return await Promise.race([request, timeout]);
  } catch (error) {
    if (error instanceof HelperError) throw error;
    if (timedOut) throw new HelperError('timeout', errorText('timeout'));
    if (external?.aborted) throw new HelperError('aborted', errorText('aborted'));
    throw new HelperError('offline', errorText('offline'));
  } finally {
    clearTimeout(timer);
    external?.removeEventListener('abort', onExternalAbort);
  }
}

async function errorFromResponse(response: ResponseLike): Promise<HelperError> {
  let code = STATUS_CODES[response.status] ?? 'bad-response';
  let message = errorText(code);
  let value: unknown;
  try {
    value = await parseJson(response);
  } catch {
    value = undefined;
  }
  const raw = isRecord(value) && isRecord(value.error) ? value.error : undefined;
  if (raw) {
    if (typeof raw.message === 'string' && raw.message.trim()) message = raw.message;
    const rawCode = raw.code;
    if (typeof rawCode === 'string' && (KNOWN_CODES as string[]).includes(rawCode)) {
      code = rawCode as HelperErrorCode;
    }
  }
  return new HelperError(code, message || errorText(code), response.status);
}

export interface ClaimOptions {
  fetch?: FetchLike;
  timeoutMs?: number;
}

/**
 * 免配对认领：`POST /v1/claim`。请求不带 Authorization，由助手按回环地址、
 * Host、Origin 与 User-Agent 判断是否为本机 Figma 桌面客户端；普通网页会得到 403。
 */
export async function claimPairing(options: ClaimOptions = {}): Promise<Pairing> {
  const response = await sendRequest(
    options.fetch ?? defaultFetch,
    HELPER_ADDRESS + '/v1/claim',
    { method: 'POST', headers: {} },
    options.timeoutMs ?? DEFAULT_CLAIM_TIMEOUT_MS
  );
  if (!response.ok) throw await errorFromResponse(response);
  const value = await parseJson(response);
  const token = isRecord(value) ? value.token : undefined;
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) {
    throw new HelperError('bad-response', errorText('bad-response'));
  }
  return { schemaVersion: 1, address: HELPER_ADDRESS, token };
}

export interface PairingStartupDeps {
  /** 读取已保存的配对（主线程 clientStorage）；异常表示读取失败，此时不认领以免覆盖。 */
  load(): Promise<unknown>;
  claim(): Promise<Pairing>;
  save(pairing: Pairing): Promise<unknown>;
  onClaim?(): void;
}

export type PairingStartupResult =
  | { status: 'stored'; pairing: Pairing }
  | { status: 'claimed'; pairing: Pairing }
  | { status: 'unpaired'; error: unknown };

/**
 * 面板启动时的配对顺序：已保存的配对优先；没有才自动认领并保存。
 * 认领或保存失败只返回 `unpaired`，由面板回退到手动配对。
 */
export async function startupPairing(deps: PairingStartupDeps): Promise<PairingStartupResult> {
  let stored: unknown;
  try {
    stored = await deps.load();
  } catch (error) {
    return { status: 'unpaired', error };
  }
  if (isPairing(stored)) return { status: 'stored', pairing: stored };
  deps.onClaim?.();
  try {
    const pairing = await deps.claim();
    if (!isPairing(pairing)) throw new HelperError('bad-response', errorText('bad-response'));
    await deps.save(pairing);
    return { status: 'claimed', pairing };
  } catch (error) {
    return { status: 'unpaired', error };
  }
}

export class HelperClient {
  private readonly base: string;
  private readonly token: string;
  private readonly fetchImpl: FetchLike;
  private readonly healthTimeoutMs: number;
  private readonly mattingTimeoutMs: number;

  constructor(pairing: Pairing, options: HelperClientOptions = {}) {
    if (!isPairing(pairing)) throw new HelperError('invalid-pairing', errorText('invalid-pairing'));
    this.base = pairing.address.replace(/\/+$/, '');
    this.token = pairing.token;
    this.fetchImpl = options.fetch ?? defaultFetch;
    this.healthTimeoutMs = options.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
    this.mattingTimeoutMs = options.mattingTimeoutMs ?? DEFAULT_MATTING_TIMEOUT_MS;
  }

  async health(signal?: AbortSignal): Promise<HelperHealth> {
    const response = await this.request('/v1/health', 'GET', undefined, this.healthTimeoutMs, signal);
    if (!response.ok) throw await errorFromResponse(response);
    const value = await parseJson(response);
    if (!isRecord(value) || value.protocol !== 1) throw new HelperError('protocol', errorText('protocol'));
    const engine = isRecord(value.engine) ? value.engine : null;
    const state = engine?.state;
    if (!engine || (state !== 'ready' && state !== 'missing-model' && state !== 'unavailable')) {
      throw new HelperError('bad-response', errorText('bad-response'));
    }
    return {
      protocol: 1,
      version: typeof value.version === 'string' ? value.version : '',
      engine: {
        state,
        model: typeof engine.model === 'string' ? engine.model : 'isnet',
        modelPath: typeof engine.modelPath === 'string' ? engine.modelPath : '',
        message: typeof engine.message === 'string' ? engine.message : ''
      }
    };
  }

  async matting(png: Uint8Array, signal?: AbortSignal): Promise<MattingResult> {
    const response = await this.request('/v1/matting', 'POST', png, this.mattingTimeoutMs, signal);
    if (!response.ok) throw await errorFromResponse(response);
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    if (contentType.includes('application/json')) {
      const value = await parseJson(response);
      if (isRecord(value) && value.status === 'skipped' && typeof value.reason === 'string') {
        return {
          status: 'skipped',
          reason: value.reason,
          message: typeof value.message === 'string' ? value.message : '源图已满足跳过条件。'
        };
      }
      throw new HelperError('bad-response', errorText('bad-response'));
    }
    if (!contentType.includes('image/png')) {
      throw new HelperError('bad-response', errorText('bad-response'));
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    const size = pngSize(bytes);
    if (!size) throw new HelperError('bad-response', errorText('bad-response'));
    return { status: 'ok', png: bytes, width: size.width, height: size.height };
  }

  private async request(path: string, method: 'GET' | 'POST', body: Uint8Array | undefined,
    timeoutMs: number, external?: AbortSignal): Promise<ResponseLike> {
    const headers: Record<string, string> = { Authorization: 'Bearer ' + this.token };
    if (body !== undefined) headers['Content-Type'] = 'image/png';
    return sendRequest(this.fetchImpl, this.base + path, {
      method,
      headers,
      ...(body === undefined ? {} : { body })
    }, timeoutMs, external);
  }
}

async function parseJson(response: ResponseLike): Promise<unknown> {
  try {
    return JSON.parse(new TextDecoder().decode(await response.arrayBuffer()));
  } catch {
    throw new HelperError('bad-response', errorText('bad-response'));
  }
}
