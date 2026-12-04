import { GeoHazardHttpError, GeoHazardHttpService } from './geo-hazard-http.service';

describe('GeoHazardHttpService', () => {
  const service = new GeoHazardHttpService();
  let fetchMock: jest.SpiedFunction<typeof fetch>;

  beforeEach(() => {
    fetchMock = jest.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    fetchMock.mockRestore();
  });

  describe('getText', () => {
    it('should return the response body', async () => {
      fetchMock.mockResolvedValue(new Response('<Capabilities />'));

      await expect(service.getText('https://liquefaction.gsmma.gov.tw/wmts/')).resolves.toBe('<Capabilities />');
      expect(fetchMock).toHaveBeenCalledWith('https://liquefaction.gsmma.gov.tw/wmts/', expect.objectContaining({ redirect: 'error', headers: {} }));
    });

    it('should reject a non-2xx status', async () => {
      fetchMock.mockResolvedValue(new Response('nope', { status: 404 }));

      await expect(service.getText('https://liquefaction.gsmma.gov.tw/wmts/')).rejects.toThrow('unexpected status 404 from liquefaction.gsmma.gov.tw');
    });

    it('should wrap network failures without leaking the query string', async () => {
      fetchMock.mockRejectedValue(new Error('connect ETIMEDOUT'));

      const promise = service.getText('https://gis.liquid.net.tw/arcgis/rest/services/x/MapServer?f=json');

      await expect(promise).rejects.toBeInstanceOf(GeoHazardHttpError);
      await expect(promise).rejects.toThrow('request to gis.liquid.net.tw failed: connect ETIMEDOUT');
    });
  });

  describe('allowed hosts', () => {
    it.each([
      ['http://liquefaction.gsmma.gov.tw/wmts/', 'plain http'],
      ['https://169.254.169.254/latest/meta-data/', 'a host outside the allow list'],
      ['https://evilgsmma.gov.tw/x', 'a look-alike suffix'],
      ['https://gis.liquid.net.tw.evil.example/x', 'an allowed host used as a prefix'],
      ['https://www.geologycloud.tw:8443/x', 'a non-default port'],
      ['https://www.geologycloud.tw@evil.example/x', 'an allowed host used as credentials'],
      ['https://user:secret@www.geologycloud.tw/x', 'credentials embedded in the url'],
      ['not a url', 'an invalid url'],
    ])('should refuse %s (%s)', async (url) => {
      await expect(service.getText(url)).rejects.toBeInstanceOf(GeoHazardHttpError);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('should allow other hosts under gsmma.gov.tw', async () => {
      fetchMock.mockResolvedValue(new Response('ok'));

      await expect(service.getText('https://geomap.gsmma.gov.tw/x')).resolves.toBe('ok');
    });
  });

  describe('getJson', () => {
    it('should parse the body and expose the etag', async () => {
      fetchMock.mockResolvedValue(new Response('{"type":"FeatureCollection"}', { headers: { etag: 'W/"abc"' } }));

      await expect(service.getJson('https://www.geologycloud.tw/api/v1/zh-tw/ActiveFault?all=true')).resolves.toEqual({
        isNotModified: false,
        body: { type: 'FeatureCollection' },
        etag: 'W/"abc"',
      });
    });

    it('should send If-None-Match and report 304 as not modified', async () => {
      fetchMock.mockResolvedValue(new Response(null, { status: 304 }));

      await expect(service.getJson('https://www.geologycloud.tw/api/v1/zh-tw/ActiveFault?all=true', 'W/"abc"')).resolves.toEqual({ isNotModified: true });
      expect(fetchMock).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ headers: { 'If-None-Match': 'W/"abc"' } }));
    });

    it('should treat 304 as an error when no etag was sent', async () => {
      fetchMock.mockResolvedValue(new Response(null, { status: 304 }));

      await expect(service.getJson('https://www.geologycloud.tw/api/v1/zh-tw/ActiveFault?all=true')).rejects.toThrow('unexpected status 304');
    });

    it('should reject a body that is not JSON', async () => {
      fetchMock.mockResolvedValue(new Response('<html>maintenance</html>'));

      await expect(service.getJson('https://www.geologycloud.tw/api/v1/zh-tw/ActiveFault?all=true')).rejects.toThrow('invalid JSON from www.geologycloud.tw');
    });
  });

  describe('response size limit', () => {
    class LimitedGeoHazardHttpService extends GeoHazardHttpService {
      protected override readonly maxResponseBytes = 10;
    }
    const limitedService = new LimitedGeoHazardHttpService();

    it('should reject a declared content-length over the limit', async () => {
      fetchMock.mockResolvedValue(new Response('tiny', { headers: { 'content-length': '11' } }));

      await expect(limitedService.getText('https://www.geologycloud.tw/x')).rejects.toThrow('response from www.geologycloud.tw is too large');
    });

    it('should stop reading a body that grows past the limit', async () => {
      fetchMock.mockResolvedValue(new Response('12345678901'));

      await expect(limitedService.getText('https://www.geologycloud.tw/x')).rejects.toThrow('response from www.geologycloud.tw is too large');
    });

    it('should accept a body exactly at the limit and an empty body', async () => {
      fetchMock.mockResolvedValueOnce(new Response('1234567890')).mockResolvedValueOnce(new Response(null));

      await expect(limitedService.getText('https://www.geologycloud.tw/x')).resolves.toBe('1234567890');
      await expect(limitedService.getText('https://www.geologycloud.tw/x')).resolves.toBe('');
    });

    it('should apply a smaller limit requested by the caller', async () => {
      fetchMock.mockResolvedValueOnce(new Response('123456')).mockResolvedValueOnce(new Response('12345'));

      await expect(service.getText('https://www.geologycloud.tw/x', 5)).rejects.toThrow('response from www.geologycloud.tw is too large');
      await expect(service.getText('https://www.geologycloud.tw/x', 5)).resolves.toBe('12345');
    });
  });

  describe('request timeout', () => {
    const REQUEST_TIMEOUT_MS = 60_000;
    const URL_WITH_QUERY = 'https://gis.liquid.net.tw/arcgis/rest/services/x/MapServer?f=json';
    const TIMEOUT_MESSAGE = 'request to gis.liquid.net.tw timed out';

    /** 送出一個位元組後就停住、永遠不結束的回應內容 */
    function stalledResponse(onCancel: jest.Mock): Response {
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => controller.enqueue(new TextEncoder().encode('[')),
        pull: () => new Promise<void>(() => undefined),
        cancel: onCancel,
      });
      return new Response(body);
    }

    function settle(promise: Promise<unknown>): Promise<unknown> {
      return promise.then(
        () => undefined,
        (error: unknown) => error,
      );
    }

    beforeEach(() => {
      // 只換掉計時器；串流內部用的 microtask 維持真的
      jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it.each([
      ['getText', (url: string) => service.getText(url)],
      ['getJson', (url: string) => service.getJson(url)],
    ])('should abort %s when the body stalls past the timeout', async (_name, request) => {
      const onCancel = jest.fn();
      fetchMock.mockResolvedValue(stalledResponse(onCancel));
      let isSettled = false;
      const settled = settle(request(URL_WITH_QUERY)).finally(() => {
        isSettled = true;
      });

      await jest.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1);
      expect(isSettled).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      const error = await settled;

      expect(error).toBeInstanceOf(GeoHazardHttpError);
      expect(error).toEqual(new GeoHazardHttpError(TIMEOUT_MESSAGE));
      expect(onCancel).toHaveBeenCalled();
    });

    it('should time out when the connection never answers', async () => {
      fetchMock.mockReturnValue(new Promise<Response>(() => undefined));
      const settled = settle(service.getText(URL_WITH_QUERY));

      await jest.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
      const error = await settled;

      expect(error).toBeInstanceOf(GeoHazardHttpError);
      expect(error).toEqual(new GeoHazardHttpError(TIMEOUT_MESSAGE));
      expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    });

    it.each([
      ['a completed request', () => new Response('ok')],
      ['a non-2xx status', () => new Response('nope', { status: 500 })],
    ])('should clear the timer after %s', async (_name, response) => {
      fetchMock.mockResolvedValue(response());

      await settle(service.getText(URL_WITH_QUERY));

      expect(jest.getTimerCount()).toBe(0);
    });
  });
});
