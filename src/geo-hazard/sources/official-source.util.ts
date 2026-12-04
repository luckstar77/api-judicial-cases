/** 只連官方圖資主機；圖資服務網址是從上游文件解析出來的，不能讓它把請求導向其他位置 */
const ALLOWED_HOSTS = ['gis.liquid.net.tw', 'www.geologycloud.tw'];
const ALLOWED_HOST_SUFFIXES = ['.gsmma.gov.tw'];
/** 土壤液化潛勢圖磚實際所在的主機：圖磚網址會交給訪客的瀏覽器，範圍比伺服器同步用的白名單更窄 */
const LIQUEFACTION_TILE_HOSTS = ['gis.liquid.net.tw'];
const HTTPS_PROTOCOL = 'https:';

/** 是否為官方圖資主機的 https 網址（預設 port、不帶帳號密碼） */
export function isOfficialSourceUrl(url: URL): boolean {
  const isAllowedHost = ALLOWED_HOSTS.includes(url.hostname) || ALLOWED_HOST_SUFFIXES.some((suffix) => url.hostname.endsWith(suffix));
  // port 為空字串代表預設的 443
  return url.protocol === HTTPS_PROTOCOL && url.port === '' && url.username === '' && url.password === '' && isAllowedHost;
}

/** 是否為提供土壤液化潛勢圖磚的主機；官方若把圖磚搬到別的主機，要先在這裡加上才會再提供圖磚網址 */
export function isLiquefactionTileHost(url: URL): boolean {
  return LIQUEFACTION_TILE_HOSTS.includes(url.hostname);
}
