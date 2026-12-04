# 租屋通 API（api-judicial-cases）

租屋通後端：查詢法院租賃判決、高風險名單、網友回報的惡房客／惡房東案例、留言與按讚、手機簡訊登入。

- 正式環境：`https://api.rental.imallenlai.com`
- API 文件：[`docs/api-v1.md`](docs/api-v1.md)；Swagger UI：`/apidocs`
- 前端：[web-judicial-cases](https://github.com/luckstar77/web-judicial-cases)

## 技術

| 項目 | 版本 / 套件 |
|------|-------------|
| Runtime | Node.js 22 LTS（`.nvmrc`） |
| 框架 | NestJS 11（Express） |
| 資料庫 | MySQL 8.0 + TypeORM 0.3（migration 管理 schema，`synchronize: false`） |
| 驗證 | Firebase 手機簡訊 ID token → 自簽 JWT（30 天） |
| 檔案 | AWS S3（案例證據照片） |
| 測試 | Jest + Supertest（E2E 連真實 MySQL） |

## 架構

```
Controller ──► Service ──► DatabaseService ──► Repository ──► Entity (TypeORM)
    │             └──► FirebaseService / StorageService / TokenService
    └── Guard（JwtAuthGuard / OptionalJwtAuthGuard）、ValidationPipe、AllExceptionsFilter、ThrottlerGuard
```

```
src/
├── auth/            手機簡訊驗證、註冊、密碼登入（/v1/auth/*）
├── user/            個人資料（/v1/users/me）
├── judgment/        判決搜尋、詳情、高風險名單、縣市統計、判決留言 / 按讚
├── cases/           網友回報案例、圖片上傳、案例留言 / 按讚
├── stats/           首頁統計
├── geo-hazard/      土壤液化潛勢、活動斷層：座標查詢、地圖用的斷層跡與圖磚網址、官方圖資自動同步（/v1/geo_hazards/*）
├── health/          /v1/health、/health
├── legacy/          舊前端使用的未加版號路徑（deprecated，回應格式維持原樣）
├── common/          回應格式、錯誤碼、例外 filter、guard、decorator、工具函式
├── config/          環境變數驗證（啟動時缺少必要設定會直接失敗）
├── database/        entities、repositories、migrations、DatabaseService、測試 factory
├── firebase/ storage/ token/   外部服務包裝
├── scripts/         手動維運指令（sync-geo-hazards）
├── app.module.ts / app.setup.ts / main.ts
```

### 回應格式

`/v1/*` 一律回傳 `{ status, code, data }`；錯誤為 `{ status: 'error', code, error: { message } }`。
業務錯誤（查無資料、驗證失敗、帳密錯誤…）HTTP 200，未登入 401、限流 429、伺服器錯誤 500。完整代碼見 `docs/api-v1.md`。

### 安全性

- 密碼使用 scrypt（含 salt）；舊版 SHA-256 密碼在登入成功時自動升級。查無帳號時仍會跑一次 scrypt，回應時間不洩漏手機是否已註冊。
- JWT 只含 `uid` 與 `tv`（token 版本）。改密碼需要目前密碼，改完 `users.tokenVersion + 1`，舊 token 全部失效；guard 每次都會確認帳號存在且版本相同。
- 搜尋一律完全比對（不再使用 `LIKE`，`%` 不會被當成萬用字元）。
- 公開 API 不回傳 email、完整 IP、uid；對象姓名 / 電話 / 身分證中間遮罩，留言 IP 只顯示前兩段。
- 只信任 loopback（nginx）帶來的 `X-Forwarded-For`；只監聽 `127.0.0.1`。
- helmet、CORS 白名單（正式環境未設定 `CORS_ORIGINS` 時只允許 `https://rental.imallenlai.com`）、全域限流 300 次/分鐘、登入相關 10 次/分鐘。
  舊前端的讀取路徑（legacy `GET`）不限流：舊版每張卡片各自打 3 個請求，舊伺服器原本也沒有限流；寫入與登入仍限流。
- 上傳最多 10 張、每張 5MB、限 jpeg/png/webp/gif，並以檔案開頭的 magic bytes 確認內容格式，通過驗證後才上傳 S3；寫入資料庫失敗時刪除剛上傳的圖片。

### 資料庫

沿用既有正式資料表（`users`、`cases`、`caseComments`、`caseLikes`、`judicialFileset`、`comments`、`likes`），
欄位命名維持 camelCase、`users` 以 Firebase uid 為主鍵，與 Cedars 新表規範（snake_case、UUID、`is_deleted`）不同，
是為了不搬動正式資料；新表請依規範建立。

| Migration | 內容 |
|-----------|------|
| `1764100000000-baseline-schema` | 以正式機 DDL 建表（`IF NOT EXISTS`，正式機不會變動） |
| `1764100000001-fix-case-engagement-keys` | `caseComments` / `caseLikes` 補上 AUTO_INCREMENT 主鍵（原本在 STRICT 模式下無法新增）、同一人重複按讚的唯一索引 |
| `1764100000002-add-search-indexes` | 判決原告 / 被告 / 縣市租金 / 日期、案例對象欄位、手機索引 |
| `1764100000003-widen-user-ip` | `users.ip` 加寬到 45 字元（IPv6） |
| `1764100000004-add-user-token-version` | `users.tokenVersion`（改密碼時遞增，讓舊 token 失效） |
| `1764100000005-create-geo-hazard-tables` | 土壤液化潛勢 / 活動斷層圖資：`geo_hazard_dataset`、`liquefaction_zone`、`active_fault`（依 Cedars 新表規範） |

### 土壤液化潛勢與活動斷層（`src/geo-hazard/`）

以座標查詢「土壤液化潛勢等級」與「最近的活動斷層與距離」，圖資是官方開放資料的副本，由 API 行程自動向官方同步。

| 圖資 | 官方來源 | 確認頻率 | 判斷有無更新的方式 |
|------|----------|----------|--------------------|
| 土壤液化潛勢圖 | 經濟部地質調查及礦業管理中心「土壤液化潛勢查詢系統」公告的介接網址 `https://liquefaction.gsmma.gov.tw/wmts/`，從中解析出目前生效的 ArcGIS 圖資服務 | 每 30 天 | 下載後比對內容雜湊（SHA-256），有變才整批換新 |
| 臺灣活動斷層分布圖 | 地質雲 `https://www.geologycloud.tw/api/v1/zh-tw/ActiveFault?all=true` | 每 365 天 | 帶 ETag 詢問，官方回 304 就不下載 |

- **頻率的依據**：這兩份圖資都很少變動，以月、年為單位確認就夠。土壤液化潛勢圖正在分階段改版（115 年 9 月北部六縣市，
  其餘縣市預定 116～118 年分兩階段），每月確認一次，改版後最慢一個月內跟上，一次約 4MB。活動斷層分布圖數年才改版一次
  （2010、2012、2021），每年確認一次，沒變動時只是一個 304 回應。官方公告改版時想立刻更新，執行下面的手動同步即可。
  要調整頻率，改 `src/geo-hazard/geo-hazard.constants.ts` 的 `checkIntervalMs`。
- **排程**：`GeoHazardSchedulerService` 每小時檢查哪些圖資到期（啟動後 30 秒先檢查一次），到期與否看資料庫記錄的上次確認時間，
  所以重新部署、重啟都不會打亂週期，也不需要設定 crontab。第一次部署後會自動完成首次匯入。同步失敗時 6 小時後重試。
- **不會用壞資料蓋掉好資料**：上游回傳空資料、筆數少於原本一半、出現不認得的分級、座標不在臺灣範圍時，同步視為失敗並保留原有圖資；
  換新時刪除與寫入在同一個交易內（圖資隨時可由官方重建，舊版直接刪除，不以 `is_deleted` 保留歷史版本）。只連 `*.gsmma.gov.tw`、`gis.liquid.net.tw`、`www.geologycloud.tw`，不跟隨轉址。
- **查詢**：圖資載入記憶體後以座標比對（點在多邊形內、點到折線距離），每分鐘向資料庫確認一次版本，換版後自動重新載入。
- **地圖**：`GET /v1/geo_hazards/active_fault_traces` 提供全部斷層跡給前端畫線；土壤液化潛勢的著色圖層直接使用官方圖磚，
  網址樣板由 `GET /v1/geo_hazards/datasets` 的 `tileUrlTemplate` 提供（取自同步時解析到的圖資服務網址，官方改版後自動跟著換）。
  這個網址會交給訪客的瀏覽器，所以只在主機是 `gis.liquid.net.tw` 時提供；官方若把圖磚搬到別台主機，要先更新
  `official-source.util.ts` 的 `LIQUEFACTION_TILE_HOSTS`，在那之前地圖不顯示液化圖層，查詢不受影響。
- **手動同步**：`npm run geo-hazard:sync`（立即確認一次，不必等到期）、`npm run geo-hazard:sync -- --force`（強制重寫）。同步狀態見 `GET /v1/geo_hazards/datasets`。
- `GEO_HAZARD_SYNC_ENABLED=false` 可關閉自動同步（E2E 測試即如此）。目前以單一行程（pm2 單一 instance）為前提；
  多個行程同時執行時資料不會寫壞（換新時有資料庫列鎖），只是各行程會各自向官方確認一次。
- **限制**：官方的未調查區不落地，查不到即視為未調查區；座標四捨五入到小數 5 位（約 1 公尺）後縮成一個點、在地圖上畫不出來的斷層碎段不列入距離計算；「是否在斷層帶內」以斷層跡兩側各 150 公尺估算，
  不是主管機關公告的活動斷層地質敏感區範圍；兩份圖資的精度都是二萬五千分之一，結果僅供參考。

## 本機開發

```bash
nvm use                 # Node.js 22
npm ci
cp .env.example .env    # 填入 JWT_SECRET、FIREBASE_PROJECT_ID、S3_BUCKET_NAME 等
npm run migration:run   # 需先 npm run build
npm run start:dev       # http://localhost:3010，Swagger：/apidocs
```

## 測試

```bash
npm run db:test:up      # 啟動 E2E 用 MySQL 8.0（docker，port 3307，資料在 tmpfs）
npm test                # unit tests（全部 mock，不連資料庫）
npm run test:e2e        # E2E（真實 MySQL，每個測試前清空）
npm run test:cov        # unit + E2E 合併覆蓋率
npm run lint && npm run typecheck
```

E2E 測試會先跑全部 migration，Firebase、S3 與官方圖資主機以 mock 取代（token 格式 `valid:<uid>:<phone>`），不會連外。

## CI / CD（GitHub Actions：`.github/workflows/ci.yml`）

- **每個 push / PR**：lint → typecheck → unit + E2E（MySQL 8.0 service）→ build。
- **push 到 `main`**：測試通過後打包 `dist`，以 `production` environment 的部署金鑰 SSH 到 EC2，執行 `deploy/remote-deploy.sh`：
  1. 解壓到 `~/rental-housing/api/releases/<sha>`，連結 `shared/.env`，`npm ci --omit=dev`
  2. 有待執行的 migration 時先 `mysqldump` 備份到 `~/rental-housing/api/backups/`（保留 5 份）再 migrate
  3. 切換 `~/rental-housing/api/current` → 新版本，重啟 pm2 `rental`
  4. 30 秒內 `/v1/health` 必須回 `db: up`，否則自動切回上一版；第一個 release 就失敗時，改用 `shared/legacy-ecosystem.config.js` 恢復舊版服務
  5. 保留最近 5 個 release
- 重跑已經在線上的同一個 commit 不會重新部署（避免覆寫執行中的檔案）。讀不到 migration 狀態時直接中止部署。
- `shared/legacy-ecosystem.config.js`：舊版 Express 的 pm2 設定（絕對路徑 `cwd`），只在第一個 release 就失敗時使用；切換成功後可刪除。
- 部署金鑰在主機上以 forced command（`deploy/ssh-gate.sh`）限制，只能執行 `deploy-api <sha>`，無法取得 shell 或轉發 port。

GitHub `production` environment secrets：`EC2_HOST`、`EC2_USER`、`EC2_SSH_KEY`、`EC2_KNOWN_HOSTS`。

### 主機配置（EC2 Ubuntu 20.04）

| 項目 | 位置 |
|------|------|
| 正式設定 | `~/rental-housing/api/shared/.env`（權限 600，不進版控） |
| 目前版本 | `~/rental-housing/api/current` → `releases/<sha>` |
| pm2 | `~/ecosystem.config.js` 的 `rental`（Node 22，與 `stock` 各自固定 Node 版本） |
| nginx | `/etc/nginx/sites-enabled/api.rental.imallenlai.com`（參考 `deploy/nginx/`） |
| 舊版（Express） | `~/rental-housing/api-judicial-cases`（保留以備緊急回退） |

### 手動回滾

```bash
cd ~/rental-housing/api
ls -1dt releases/*/                         # 找到要回去的版本
ln -sfn ~/rental-housing/api/releases/<sha> current.next && mv -Tf current.next current
pm2 restart rental && curl -s http://127.0.0.1:3010/v1/health
```

資料庫還原：`gunzip -c backups/<file>.sql.gz | mysql -uroot rental`（migration 皆為加欄位 / 加索引，舊版程式可直接在新 schema 上執行）。
