import { Injectable } from '@nestjs/common';
import { describeError } from '../error.util';
import { isOfficialSourceUrl } from './official-source.util';

export class GeoHazardHttpError extends Error {}

export interface JsonFetchResult {
  /** 帶了 ETag 且上游回 304 */
  isNotModified: boolean;
  body?: unknown;
  etag?: string;
}

const REQUEST_TIMEOUT_MS = 60_000;
/** 目前最大的單一回應約 3MB，超過這個上限視為上游異常 */
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const NOT_MODIFIED_STATUS = 304;

/** 官方圖資主機的 HTTP 存取；測試時整個換成 mock，不會連外 */
@Injectable()
export class GeoHazardHttpService {
  protected readonly maxResponseBytes: number = MAX_RESPONSE_BYTES;

  /** maxBytes 讓已知很小的文件套用更嚴的上限 */
  async getText(url: string, maxBytes: number = this.maxResponseBytes): Promise<string> {
    const host = this.assertAllowed(url);
    return this.withTimeout(host, async (signal) => {
      const response = await this.request(url, host, {}, signal);
      if (!response.ok) throw new GeoHazardHttpError(`unexpected status ${response.status} from ${host}`);
      return this.readBody(response, host, maxBytes, signal);
    });
  }

  /** 有帶 etag 時送出 If-None-Match，上游回 304 就不下載內容 */
  async getJson(url: string, etag?: string): Promise<JsonFetchResult> {
    const host = this.assertAllowed(url);
    return this.withTimeout(host, async (signal) => {
      const response = await this.request(url, host, etag ? { 'If-None-Match': etag } : {}, signal);
      if (etag && response.status === NOT_MODIFIED_STATUS) return { isNotModified: true };
      if (!response.ok) throw new GeoHazardHttpError(`unexpected status ${response.status} from ${host}`);

      const text = await this.readBody(response, host, this.maxResponseBytes, signal);
      try {
        return { isNotModified: false, body: JSON.parse(text) as unknown, etag: response.headers.get('etag') ?? undefined };
      } catch {
        throw new GeoHazardHttpError(`invalid JSON from ${host}`);
      }
    });
  }

  /**
   * 從送出請求到讀完內容的總時限。自己持有 AbortController 與計時器，
   * 不用 AbortSignal.timeout：它的 signal 被 GC 回收後，讀取中的內容就再也不會被中止。
   */
  private async withTimeout<T>(host: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new GeoHazardHttpError(`request to ${host} timed out`)), REQUEST_TIMEOUT_MS);
    try {
      return await work(controller.signal);
    } finally {
      clearTimeout(timer);
      // 沒讀完的內容（非 2xx、超過上限）一併中止，釋放連線；已完成的請求不受影響
      controller.abort();
    }
  }

  private assertAllowed(url: string): string {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new GeoHazardHttpError('invalid geo hazard source url');
    }
    if (!isOfficialSourceUrl(parsed)) throw new GeoHazardHttpError(`geo hazard source host is not allowed: ${parsed.host}`);
    return parsed.hostname;
  }

  private async request(url: string, host: string, headers: Record<string, string>, signal: AbortSignal): Promise<Response> {
    try {
      // 不跟隨轉址：轉址目標不會經過主機白名單
      return await untilAborted(fetch(url, { headers, redirect: 'error', signal }), signal);
    } catch (error) {
      if (error instanceof GeoHazardHttpError) throw error;
      throw new GeoHazardHttpError(`request to ${host} failed: ${describeError(error)}`);
    }
  }

  private async readBody(response: Response, host: string, maxBytes: number, signal: AbortSignal): Promise<string> {
    const declaredBytes = Number(response.headers.get('content-length') ?? 0);
    if (declaredBytes > maxBytes) throw new GeoHazardHttpError(`response from ${host} is too large`);
    if (!response.body) return '';

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      for (;;) {
        const { done, value } = await untilAborted(reader.read(), signal);
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) throw new GeoHazardHttpError(`response from ${host} is too large`);
        chunks.push(value);
      }
    } catch (error) {
      // 停止讀取並關閉連線；停住的上游可能讓 cancel 本身也不結束，所以不等它
      reader.cancel().catch(() => undefined);
      if (error instanceof GeoHazardHttpError) throw error;
      throw new GeoHazardHttpError(`reading response from ${host} failed: ${describeError(error)}`);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
}

/** 等待 promise，但 signal 中止時立刻以中止原因 reject；不依賴底層實作是否理會 signal */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}
