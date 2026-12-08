# Backend

NestJS 12, ESM và TypeScript trong pnpm workspace hiện tại. Backend sở hữu dữ liệu và quyết định nghiệp vụ; AI chỉ cung cấp bằng chứng kỹ thuật. Backend có health, tài khoản Admin/Worker, API quản lý cấu hình và ingestion MF05/MF06. Quyền theo từng Site/Zone và workflow nghiệp vụ hoàn chỉnh vẫn là bước sau.

## Chạy local

Chạy từ repository root với Node.js 24.x, pnpm 12.4.2 và Docker Compose như [README gốc](../../README.md). Các lệnh sau dùng được trên PowerShell và Linux; lệnh copy giữ nguyên file cấu hình đã có:

```sh
pnpm install --frozen-lockfile
node -e "const fs=require('node:fs'); if (!fs.existsSync('apps/backend/.env')) fs.copyFileSync('apps/backend/.env.example','apps/backend/.env')"
docker compose -f infra/compose.yaml up -d postgres --wait --wait-timeout 60
pnpm --filter @smartsite/backend db:migrate:run
pnpm dev:api
```

API: `http://localhost:3000/api/v1`; Swagger chỉ trong development tại `http://localhost:3000/api/docs`. `pnpm dev` chạy cả Web và Backend. Dùng `pnpm --filter @smartsite/backend build` rồi `pnpm --filter @smartsite/backend start` để chạy bản đã build.

## Worker document validation

The Backend validates protected images and PDFs before storage. Put Poppler's `pdfinfo` and
`pdftoppm` on PATH for local PDF uploads. The Backend container includes them. Representatives
can explicitly request AI analysis for draft certificates. See
[Worker documents](../../contracts/worker-documents.md) for permissions and testing.

## Ranh giới module

Workforce được chia thành các module nghiệp vụ `directory`, `teams`, `scheduling`, `attendance`, `identity`, `access` và `notifications`; `workforce.module.ts` chỉ ghép các module và giữ các export đang được Safety sử dụng. Controller/service/DTO được đặt cạnh nhau theo luồng. Xem [bản đồ Workforce](src/modules/workforce/README.md) để tìm điểm bắt đầu của MF03/MF07, Face/QR và quan hệ giữa các module.

```text
AppModule
  ├── ConfigModule       → cấu hình Zod đã kiểm tra
  ├── LoggerModule       → log Pino đã làm sạch
  ├── HealthModule       → DatabaseModule
  ├── AuthModule         → phiên người dùng và token dịch vụ AI
  ├── UsersModule        → tài khoản Admin/Worker
  ├── SitesModule        → DatabaseModule, AuthModule
  ├── CamerasModule      → DatabaseModule, SitesModule, ZonesModule, AuthModule
  └── AiIntegrationModule
        ├── DatabaseModule
        ├── AuthModule
        ├── ZonesModule
        └── SafetyModule → ZonesModule
```

| Vị trí                              | Trách nhiệm                                                                               |
| ----------------------------------- | ----------------------------------------------------------------------------------------- |
| `app.module.ts`, `configure-app.ts` | Ghép module; bootstrap HTTP dùng chung cho runtime và test.                               |
| `config/`                           | Schema môi trường và kiểu suy ra; cấu hình CLI độc lập với HTTP.                          |
| `database/`                         | TypeORM Data Mapper, entities, migration, kết nối và readiness.                           |
| `common/http/`, `observability/`    | Request ID, lỗi công khai, giới hạn request và log an toàn.                               |
| `modules/health`                    | Liveness và readiness qua DatabaseModule.                                                 |
| `modules/auth`                      | Đăng nhập người dùng, phiên, guard Admin và token dịch vụ AI.                             |
| `modules/users`                     | Cấp, xem, khóa/mở tài khoản và đặt lại mật khẩu.                                          |
| `modules/sites`                     | Tạo/đọc/đổi tên Site qua API Admin.                                                       |
| `modules/cameras`                   | Quản lý Camera/Region, phiên bản cấu hình và tạo snapshot theo contract AI.               |
| `modules/zones`                     | Quản lý Zone, khóa chính sách sau khi gắn Region, resolve context và kiểm tra quyền Zone. |
| `modules/safety/alerts`             | Đánh giá ứng viên và nhóm cảnh báo; dùng dịch vụ được ZonesModule export.                 |
| `integrations/ai`                   | Ingest observation và cấp snapshot theo danh sách camera cho AI.                          |

Controller chỉ xử lý HTTP. Module gọi provider được export của module khác, không đọc persistence nội bộ. Chỉ thêm module khi có hành vi thật; không thêm repository tổng quát, base service hay folder chờ tính năng. Quy tắc chi tiết ở [AGENTS.md](AGENTS.md).

## Review danh tính trong một quan sát

`SafetyModule` đăng ký API review thủ công tại
`GET /api/v1/sites/:siteId/safety-alerts/:alertId/detections/:eventId/identity-subjects`,
picker `/workers`, và history/command `/:personObservationIndex/decisions`.
Mọi route yêu cầu tài khoản active đã đổi mật khẩu tạm và vai trò Safety Officer đúng Site;
Admin đơn thuần không có quyền review danh tính.

Reader dùng `WorkforceConfigurationService` được export hiện có, đọc Worker theo UUID + Site.
RESOLVE khóa Worker trong chính transaction lưu quyết định; picker phân trang chỉ trả
`id`, `siteId`, `externalId`, `displayName`, `isActive`. Không tạo danh bạ thứ hai hoặc gọi face model.
Review chỉ thuộc một PERSON trong một event; correction/CLEAR giữ audit và không cấp quyền
Zone, sửa quyết định vào vùng gốc, hay truyền danh tính sang Track/event/camera khác.

Trước khi triển khai source này, chạy migration theo quy trình triển khai đã duyệt và xác nhận
hai bảng observation identity tồn tại; ứng dụng không tự migrate lúc startup.
Không revert migration chứa audit nếu chưa có backup và kế hoạch khôi phục được duyệt.
Triển khai với dữ liệu thật còn cần chốt retention/access policy; kiểm chứng local sử dụng
dữ liệu synthetic và database riêng, không tự apply migration lên Neon.

## Cấu hình môi trường

Zod kiểm tra cấu hình trước khi khởi động; `BackendEnvironment` được suy ra từ schema. Service dùng `ConfigService<BackendEnvironment, true>`, không tự đọc `process.env` hay đặt fallback chưa kiểm tra. Khi thêm biến, cập nhật schema, `.env.example`, tài liệu và regression test cùng nhau.

Runtime development đọc `apps/backend/.env`; biến đã có trong process có ưu tiên cao hơn. Runtime production và test bỏ qua file này. Phải đặt `NODE_ENV` **trước khi import ứng dụng**; không dùng giá trị trong `.env` để chuyển sang production/test. Test runner tự đặt `NODE_ENV=test` trước import và loại cấu hình runtime thừa hưởng.

Ví dụ chạy production sau build (các biến bắt buộc phải được cấp qua môi trường hoặc secret manager):

```powershell
# PowerShell
$env:NODE_ENV = 'production'
pnpm --filter @smartsite/backend start
```

```sh
# Linux/macOS
NODE_ENV=production pnpm --filter @smartsite/backend start
```

| Biến                                              | Mặc định local / ý nghĩa                                                                                                                                          |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                                        | `development`; nhận `development`, `test`, `production`.                                                                                                          |
| `PORT`                                            | `3000`.                                                                                                                                                           |
| `DATABASE_URL`                                    | PostgreSQL local của Compose; production bắt buộc cấp rõ ràng.                                                                                                    |
| `DATABASE_TIMEOUT_MS`                             | `2000`; timeout kết nối/readiness.                                                                                                                                |
| `CORS_ORIGINS`                                    | `http://localhost:5173`; danh sách origin HTTP(S) chính xác, phân cách dấu phẩy. Production bắt buộc cấp; chuỗi rỗng tắt quyền đọc từ browser khác origin.        |
| `AUTH_JWT_SECRET`                                 | Secret ký JWT HS256; production bắt buộc giá trị riêng dài ít nhất 32 ký tự, không whitespace và không dùng secret local.                                         |
| `SMARTSITE_AI_SERVICE_TOKEN`                      | Token giả local trong `.env.example`; production bắt buộc secret riêng dài ít nhất 32 ký tự, không whitespace và không dùng token mặc định.                       |
| `AI_CONFIGURATION_CAMERA_IDS`                     | Danh sách UUID camera mà AI được tải cấu hình; mặc định rỗng và từ chối mọi camera.                                                                               |
| `EVIDENCE_LOCAL_ROOT`                             | Thư mục tuyệt đối tùy chọn cho JPEG evidence local khi development/demo; phải là thư mục thật, không phải symlink/junction. Production dùng object storage riêng. |
| `LOG_LEVEL`                                       | `info`; nhận `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent`.                                                                                        |
| `LOG_FORMAT`                                      | `pretty` chỉ hợp lệ ở development; test/production dùng `json`. Image runtime không chứa `pino-pretty`.                                                           |
| `HTTP_RATE_LIMIT_TTL_MS`, `HTTP_RATE_LIMIT_LIMIT` | `60000`, `120`: cửa sổ và quota HTTP thông thường.                                                                                                                |
| `AI_RATE_LIMIT_TTL_MS`, `AI_RATE_LIMIT_LIMIT`     | `60000`, `600`: quota riêng cho AI ingestion.                                                                                                                     |
| `ALERT_COOLDOWN_SECONDS`                          | `60`; cooldown nhóm cảnh báo hiện có.                                                                                                                             |
| `MAX_PAST_EVENT_AGE_SECONDS`                      | `300`; giới hạn tuổi event.                                                                                                                                       |
| `MAX_FUTURE_CLOCK_SKEW_SECONDS`                   | `30`; sai lệch thời gian tương lai cho phép.                                                                                                                      |

TTL/quota rate limit phải là chuỗi số nguyên dương an toàn; TTL tối đa `2147483647` ms để không tràn bộ đếm thời gian của Node. `DIRECT_URL` và `DATABASE_URL_UNPOOLED` chỉ chọn kết nối migration; `TEST_DATABASE_URL` chỉ dành cho integration test. Không dùng URL test làm fallback runtime. Không commit `.env`, `.env.test`, connection string thật hay service token.

Tạo service token production từ ít nhất 32 byte ngẫu nhiên, ví dụ `openssl rand -base64 32`, rồi cấp qua secret manager; không ghi kết quả vào Git.

## HTTP, lỗi và log

- Giữ prefix `/api/v1`; Swagger UI/schema chỉ mở trong development. JSON và urlencoded có giới hạn 1 MB.
- Global `ValidationPipe` whitelist DTO và từ chối field lạ; không bật chuyển kiểu ngầm. Field cần chuyển kiểu phải khai báo rõ. Body AI vẫn là `unknown`, giữ nguyên đến Ajv/canonical contract validation và hashing; không dùng DTO transformation để thay raw payload.
- Helmet bật security headers. CORS chỉ cho origin được cấu hình, cho phép credentials và gửi/đọc `X-Request-Id`; không dùng wildcard origin. Không bật `trust proxy`; cần cấu hình proxy được tin cậy trước khi triển khai sau ingress.
- Response header, error body và log dùng cùng `X-Request-Id`. Chấp nhận đúng một header khớp `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` (1–64 ký tự); header thiếu, không hợp lệ hoặc lặp lại được thay bằng UUID do server tạo.
- Lỗi công khai có envelope dưới đây. `message` luôn là chuỗi; lỗi validation đặt chi tiết ổn định trong `issues` với JSON Pointer `path`. Chỉ `PublicHttpException` có kiểu mới được đưa message/code/chi tiết ra client; các `HttpException` khác dùng thông báo an toàn theo status. `timestamp` là UTC RFC 3339, `path` không chứa query string. Chỉ AI `issues` và readiness `status`, `service`, `database` được giữ lại; không trả lỗi SQL/driver, stack hay credentials.

```json
{
  "success": false,
  "statusCode": 400,
  "code": "BAD_REQUEST",
  "message": "Bad Request",
  "requestId": "27f0949c-b08d-49c8-a22b-8f788c665b71",
  "timestamp": "2026-09-21T00:00:00.000Z",
  "path": "/api/v1/example"
}
```

Pino ghi log có request ID và ngữ cảnh vận hành đã làm sạch đệ quy; không ghi request body, raw evidence, query string, Authorization/cookie, token hoặc database URL dù nằm trong object/array lồng nhau. Thông báo lỗi và cause cũng được làm sạch. `pino-pretty` chỉ phục vụ development ngoài container.

Rate limit dùng bộ nhớ **của từng instance**, không chia sẻ giữa replica. Health live/ready được miễn; AI dùng quota riêng, không bị áp đồng thời quota HTTP mặc định. Khi vượt quota trả `429` và `Retry-After`. Các mức 120/600 mỗi phút là cấu hình khởi điểm, không phải throughput đã benchmark; cần điều chỉnh theo số camera, retry/backpressure, ingress và số replica thực tế.

`GET /api/v1/health/live` chỉ kiểm tra tiến trình. `GET /api/v1/health/ready` chạy `SELECT 1` có timeout, trả `503` khi database không sẵn sàng. `POST /api/v1/integrations/ai/events` yêu cầu Bearer token dịch vụ, bảo toàn raw event, kiểm tra idempotency và tạo/nhóm cảnh báo kỹ thuật khi đủ ngữ cảnh. Pool đóng khi shutdown. Health không chứng minh model, quyền người dùng hay camera đã sẵn sàng; xem [health contract](../../contracts/health-v1.md).

Safety Alert detail chỉ trả metadata evidence đã tuyển chọn. Admin global hoặc Safety Officer đúng Site có thể tải JPEG qua `GET /api/v1/sites/:siteId/safety-alerts/:alertId/detections/:eventId/evidence/:evidenceIndex`. Route kiểm tra Site, alert-event mapping, URI, root/file containment, loại và kích thước file; response dùng `private, no-store` và không trả raw URI hay filesystem path. Adapter local bị tắt khi không cấu hình `EVIDENCE_LOCAL_ROOT`; xem [runbook MF05/MF06](../../docs/operations/mf05-mf06-local-demo.md).

## Database và migration

TypeORM Data Mapper (`@nestjs/typeorm`, `typeorm`, `pg`) quản lý Site, Camera, Zone, observation region, raw AI event, Safety Alert và detection mapping. `synchronize: false` và `migrationsRun: false` ở mọi môi trường; không chạy migration trong lúc server boot. Thay đổi schema cần migration được review và integration test với PostgreSQL thật.

Contractor là thực thể toàn cục, có thể tham gia nhiều Site qua `contractor_site_participation` theo khoảng thời gian hiệu lực. API MF07 dưới `/sites/:siteId/contractors` tạo Contractor mới hoặc liên kết Contractor cùng `code` và `name` vào Site trong một transaction; mã đã tồn tại với tên khác hoặc Contractor inactive bị từ chối. Representative cần role đúng Site và `contractor_representative_assignment` của Site đó để thao tác lịch; thao tác gán này đồng thời tạo `contractor_representative_grant` cho các luồng workforce/face-gate trên main. Participation hết hiệu lực không cấp quyền MF07 mới. Worker Schedule chỉ do Representative được gán phân công; Site Manager tạo/giao ca cho Contractor, Admin không phân ca Worker.

Khi nâng cấp database đã chạy migration MF07 cũ trước `IdentityAccessScope`, migration chuyển `contractor.site_id` sang participation và backfill grant mà không đổi ID Contractor/Worker. Các `code` Contractor trùng giữa nhiều Site sẽ chặn migration vì `code` giờ duy nhất toàn cục; cần đối chiếu và xử lý dữ liệu sau khi sao lưu, không tự đổi mã. Chạy migration trên bản sao trước khi áp dụng cho database thật; không rollback migration này khi MF07 cũ vẫn sở hữu dữ liệu.

Admin quản lý Site/Camera/Region; Site Manager được gán cho Site quản lý Contractor, tài khoản đại diện và cấu hình Zone. Tài khoản mới dùng được mật khẩu ngay. Mỗi Site chỉ có tối đa một assignment SITE_MANAGER, kể cả tài khoản disabled; migration SingleSiteManager1791936000000 chặn dữ liệu cũ trùng quản lý để nhóm xác định người phụ trách. POST /sites/:siteId/contractors/:contractorId/representative-accounts tạo tài khoản và liên kết nhà thầu atomically, chỉ chấp nhận username/displayName/temporaryPassword. GET /sites/:siteId/representative-accounts chỉ trả đại diện của Site. Admin vẫn có thể đọc Zone, nhưng không tạo hoặc sửa Zone. Camera có `configurationVersion`; mỗi thao tác sửa Region hoặc trạng thái Camera phải gửi revision hiện tại và được thực hiện trong transaction. Sau khi Zone đã gắn Region, `type`, `restrictionPolicy` và `requiredPpe` bị khóa vĩnh viễn; tên vẫn sửa được. Snapshot chỉ gồm các Region active và được kiểm tra bằng contract Backend–AI trước khi trả. `siteId` trong service chỉ giới hạn dữ liệu, không tự chứng minh quyền người dùng.

### Tài khoản và API cấu hình

Chạy migration trước, sau đó tạo Admin đầu tiên bằng terminal tương tác:

```sh
pnpm --filter @smartsite/backend db:migrate:run
pnpm --filter @smartsite/backend auth:bootstrap-admin
```

Mặc định lệnh bootstrap hỏi username, tên và mật khẩu tạm qua terminal; mật khẩu không hiển thị và không truyền trong command line. Nếu muốn chạy nhanh bằng `.env` local, đặt đủ ba biến sau trong `apps/backend/.env` rồi chạy lại lệnh bootstrap:

```dotenv
BOOTSTRAP_ADMIN_USERNAME=admin
BOOTSTRAP_ADMIN_DISPLAY_NAME=Initial Admin
BOOTSTRAP_ADMIN_PASSWORD=Admin123!
```

Khi đủ cả ba biến, lệnh không hỏi tương tác; thiếu biến nào thì chỉ hỏi biến đó. Xóa `BOOTSTRAP_ADMIN_PASSWORD` khỏi `.env` ngay sau khi tạo Admin thành công và không commit `.env`. Chỉ chạy được khi chưa có Admin global đang hoạt động, kể cả sau migration giữ lại legacy Worker inactive. Admin đăng nhập qua `POST /api/v1/auth/login`, đổi mật khẩu tạm qua `POST /api/v1/auth/change-password`, rồi đăng nhập lại để gọi API quản trị. Access token là JWT HS256 15 phút, chỉ mang `sub`, `sid`, `typ`, `iat`, `exp`, `iss`, `aud`; quyền luôn được đọc lại từ PostgreSQL. Refresh session hết hạn tuyệt đối sau 30 ngày và rotate tại `POST /api/v1/auth/refresh`. Logout, đổi/reset mật khẩu, khóa tài khoản hoặc đổi role thu hồi session ngay. Không có endpoint tự đăng ký.
Mật khẩu mới phải dài 8–128 ký tự, có ít nhất một chữ hoa, một số và một ký tự đặc biệt; chữ thường không bắt buộc. Riêng tài khoản Worker mới do MF01 tạo, mật khẩu ban đầu mặc định là `12345678` khi không truyền `temporaryPassword`; Worker đăng nhập được ngay; đổi mật khẩu là tùy chọn và mật khẩu mới phải đạt chính sách trên. Không reset mật khẩu tài khoản hiện có. Password cũ của account hiện tại vẫn đăng nhập được cho tới khi được đổi hoặc reset.

Web gửi `clientType=WEB`: access token trả trong JSON, refresh token chỉ ở cookie host-only `HttpOnly`, `SameSite=Strict`, `Path=/api/v1/auth` và `Secure` ở production; login/refresh/logout yêu cầu Origin trong allowlist. Mobile gửi `clientType=MOBILE` và nhận cả hai token trong JSON để ứng dụng lưu refresh token bằng secure storage. Không được trộn cookie và refresh token JSON.

`GET /api/v1/auth/me` trả account cùng `roleAssignments`. Admin cấp tài khoản qua `POST /api/v1/users`, thay nguyên tử toàn bộ role bằng `PUT /api/v1/users/:id/role-assignments`, xem danh sách/chi tiết, khóa/mở và đặt lại mật khẩu tạm. `ADMIN` có `siteId=null`; các role còn lại, gồm `CONTRACTOR_REPRESENTATIVE` và `WORKER`, bắt buộc có Site tồn tại. Một user có thể có role khác nhau ở nhiều Site; backend không có “active role”.

MF01 lưu bản nháp trong phạm vi Site và nhà thầu. Khi đại diện gửi lệnh tạo hàng loạt, mỗi dòng hợp lệ tạo đồng thời tài khoản `WORKER`, hồ sơ, chứng từ nháp và yêu cầu gửi email. Trùng username hoặc email trả lỗi theo dòng và rollback giao dịch của dòng đó. `GET /api/v1/sites/:siteId/contractor-worker-account-options` liệt kê nhà thầu đang hoạt động mà đại diện được gán tại Site. `PUT /api/v1/sites/:siteId/contractors/:contractorId/workers/:workerId` dùng snapshot để sửa, tạm dừng hoặc khôi phục công nhân. Xem [MF01 Worker onboarding](../../contracts/mf01-worker-onboarding.md).

Backend cấp mã công nhân dạng `W000001` bằng PostgreSQL sequence. UI hiển thị mã ở chế độ chỉ đọc. Mã hiện có được giữ lại và sequence có thể có khoảng trống khi transaction rollback.

AI đọc `GET /api/v1/integrations/ai/cameras/:cameraId/configuration` bằng service token hiện có. Biến `AI_CONFIGURATION_CAMERA_IDS` chứa danh sách UUID camera phân cách dấu phẩy; để rỗng thì từ chối mọi camera. Camera không được cấp hoặc không tồn tại trả 404, inactive trả 409, active không có Region trả `regions: []`. Endpoint này không đưa Zone policy, Worker hoặc RTSP credentials cho AI. Allowlist chỉ áp dụng cho việc tải cấu hình; ingestion event hiện giữ semantics cũ.

Login giới hạn 5 lần/phút/IP, refresh 10 lần/phút/IP và đổi mật khẩu 5 lần/phút/user; quota hiện lưu trong bộ nhớ mỗi instance. Các module nghiệp vụ kiểm tra đúng cặp `requiredRole + targetSiteId` khi mở quyền; tuyệt đối không ghép role của Site này với scope Site khác. Tạo tài khoản Worker không tự cấp quyền Site/Zone/cổng; các luồng nhận diện và phân quyền kiểm tra điều kiện hiện hành riêng.

CLI dùng `src/database/typeorm.data-source.ts` với cấu hình **chỉ cho database**, không yêu cầu CORS, service token hay logging. Development đọc `apps/backend/.env`; test/production không đọc file này. Chọn nhóm URL trong process trước nhóm trong file; trong nhóm đã chọn, thứ tự là `DIRECT_URL > DATABASE_URL_UNPOOLED > DATABASE_URL`. Một `DATABASE_URL` được truyền vào process vì vậy thắng `DIRECT_URL` cũ trong file. URL Neon pooled bị từ chối cho migration; runtime dùng nguyên `DATABASE_URL`.

Các script sau build rồi mới chạy CLI:

```sh
pnpm --filter @smartsite/backend db:migrate:show
pnpm --filter @smartsite/backend db:migrate:run
pnpm --filter @smartsite/backend db:migrate:revert
pnpm --filter @smartsite/backend db:migrate:generate src/database/migrations/DescribeChange
```

`generate` cần database đã ở migration hiện tại; đọc và review SQL sinh ra trước khi commit. Nếu đã build, gọi CLI trực tiếp để tránh build lại:

```sh
pnpm --filter @smartsite/backend typeorm migration:show -d dist/database/typeorm.data-source.js
pnpm --filter @smartsite/backend typeorm migration:run -d dist/database/typeorm.data-source.js
```

Docker Compose chạy service `migrate` trước Backend. Staging/production phải chạy migration có kiểm soát trước khi deploy phiên bản cần schema mới. Kiểm tra đường rollback và tương thích dữ liệu; `revert` chỉ hoàn tác migration gần nhất, không thay backup.

### Đổi PostgreSQL/Neon database

Dùng lệnh sau từ thư mục gốc repo, trên cả Git Bash và PowerShell:

```sh
pnpm --filter @smartsite/backend db:migrate:run
```

Các lệnh CLI migration mặc định chọn đầy đủ profile
`tracked-v17-identification-ppe-authority` và schema `public`; không cần biến bật
chế độ riêng. `DATABASE_SCHEMA` trong process có thể chọn schema khác. Nếu chủ
động đặt `SMARTSITE_DB_MIGRATION_PROFILE`, vẫn phải chỉ rõ `DATABASE_SCHEMA` như
trước. Chạy lại không áp dụng lại migration đã hoàn tất. Lệnh không tự bật worker,
seed dữ liệu hoặc kích hoạt authority epoch.

The explicit `tracked-v18-identification-ppe-mask-authority` profile adds guarded
Mask storage to that full authority chain. It requires an explicit schema and
preserves the journal, exact-time and retrospective migrations. The existing
`tracked-v18-identification-ppe-mask` profile stays storage/management-only; it is
not an authority substitute. Neither profile selection nor successful migration
qualifies a new operational release/epoch. See
[Mask authority profile](../../docs/architecture/mask-authority-profile.md).

Để dùng một URL, lấy URL PostgreSQL **direct, không pooled**, có TLS khi kết
nối Neon. Đặt URL mới trong `apps/backend/.env` ở `DATABASE_URL` và trong runtime
`DATABASE_URL` của Cloud Run. Xóa `DIRECT_URL`/`DATABASE_URL_UNPOOLED` cũ nếu không
còn dùng; chúng có độ ưu tiên cao hơn trong nhóm URL đã chọn. Không commit URL thật.
Project/organization Neon không bị cố định trong code; URL phải trỏ đúng database,
có tài khoản hợp lệ và đủ quyền chạy migration.

Backend chấp nhận tài khoản chủ DB (ví dụ `neondb_owner`) cả local lẫn production;
không yêu cầu user DB riêng hoặc cờ demo. Owner có quyền sửa/xóa đối tượng DB,
nên lịch sử audit không được cách ly khỏi người giữ credential này. Kiểm tra
schema/session, reviewed release, xác thực và quyền Site/Zone vẫn giữ nguyên.
Các chức năng MF06 dùng lịch sử authority vẫn cần epoch được kích hoạt theo quy
trình release; phần seed/khởi tạo DB trắng là bước riêng.

Sau khi bản sửa đã được review và phát hành, lần đổi DB thông thường là: thay URL
ở local và Cloud Run, chạy `db:migrate:run`, rồi deploy revision dùng URL mới và
kiểm tra `/health/ready`. DB mới không tự có tài khoản/dữ liệu của DB cũ; chuyển dữ
liệu hoặc seed theo quy trình riêng khi cần. Migration chạy từ máy local cập nhật
chính DB Neon trong URL; Cloud Run trỏ cùng DB không cần chạy lại migration.

Migration `ZoneEntryTrackIdRange1790812800001` mở rộng `zone_entry_decision.track_id` từ
PostgreSQL `integer` sang `bigint`, với CHECK `0..9007199254740991` đúng contract observation
v1. Chạy migration này trước khi deploy Backend dùng transformer mới. API vẫn trả `trackId`
kiểu số JSON; thay đổi lưu trữ không xác nhận Worker hay thay chính sách quyền Zone.
Downgrade về `integer` sẽ bị PostgreSQL từ chối nếu còn Track ID lớn hơn `2147483647`;
lệnh thất bại nguyên tử, không xóa hoặc cắt giá trị để ép rollback. Khi đã có các ID đó,
ưu tiên forward fix hoặc quy trình restore đã được duyệt, không coi `revert` luôn khả dụng.

Migration `ObservationIdentityReview1790899200000` chỉ cho revert khi cả head và audit
đều rỗng. Nếu đã có quyết định review, `down` từ chối trước mọi thay đổi schema trong
cùng một statement; dùng forward fix hoặc backup/restore được duyệt. Không truncate
audit để ép rollback. Trigger chặn `UPDATE`/`DELETE` quyết định; tài khoản database
runtime phải không có quyền `TRUNCATE` hoặc DDL. Trigger không bảo vệ trước database
owner/superuser. Chỉ fixture giả trong database test riêng được dọn bằng `TRUNCATE`.

API review danh tính theo từng PERSON observation hiện chưa được đăng ký trong
`SafetyModule`: phải thống nhất reader/export từ registry Worker trước khi bật.
Các test HTTP dùng module và reader riêng cho fixture; đây không phải bằng chứng
endpoint đã hoạt động trên môi trường ứng dụng. Review thủ công chỉ có phạm vi
`EXACT_OBSERVATION`, không xác minh track trực tiếp, cấp quyền Zone, tính lại quyết
định vào vùng đã lưu hoặc mở lại alert. Nếu ảnh hết hạn hay Camera đã bị xóa,
lịch sử/replay/CLEAR vẫn dùng snapshot hợp lệ đã lưu; RESOLVE mới bị chặn khi
không còn bằng chứng phù hợp. Management response validators dùng browser-safe
entry `@smartsite/contracts/management` trong Web/API client.

### Neon local

Không tự tạo Neon project. Đăng nhập Neon CLI, liên kết đúng project rồi kéo riêng biến PostgreSQL vào file mà Backend development thực sự nạp:

```sh
npx neon@latest link --project-id little-cloud-62052905 --branch production --no-env-pull --no-config -y
npx neon@latest env pull --project-id little-cloud-62052905 --branch production --service postgres --file apps/backend/.env
```

`apps/backend/.env` được Git ignore. Không dùng `.env.local` ở repository root vì Backend không tự đọc file đó. Sau khi pull, `DATABASE_URL` là pooled runtime và `DATABASE_URL_UNPOOLED` là direct migration. CI/staging/production cấp biến bằng secret manager. Không dùng database Neon cho integration test.

## Kiểm thử và quality gates

Unit/HTTP tests chạy qua `scripts/run-tests.mjs --prepare`: giữ khóa độc quyền từ trước lúc xóa/compile `.test-build` đến khi test cuối cùng kết thúc. `test` và `test:integration` dùng cùng khóa; lượt chạy chồng sẽ báo PID đang giữ thư mục và dừng trước khi xóa file, tránh lỗi `MODULE_NOT_FOUND` giữa chừng. Khóa nằm trong `apps/backend/node_modules/.smartsite-backend-test.lock`, được tự gỡ khi runner thoát bình thường. Nếu tiến trình bị buộc dừng, chỉ gỡ khóa còn sót sau khi kiểm tra PID đã dừng. Không chạy lệnh xóa hoặc biên dịch trực tiếp vào `.test-build` khi runner đang hoạt động. Runner đặt `NODE_ENV=test` trước import, loại các biến cấu hình runtime được thừa hưởng và không đọc `.env` local. HTTP tests dùng database stub; không kết nối database phát triển.

Integration chỉ nhận `TEST_DATABASE_URL` từ process hoặc file `apps/backend/.env.test` được tạo rõ ràng. Không fallback sang `DATABASE_URL`, direct URL hay `.env`. Validator chỉ chấp nhận host `localhost`, `127.0.0.1` hoặc `[::1]`, user và database đều là `smartsite_test`, không query/fragment. DataSource kiểm thử độc lập với runtime/CLI. Runner migrate database test **một lần**, rồi chạy tuần tự các test file (`--test-concurrency=1`); các thao tác đồng thời bên trong test race vẫn giữ nguyên.

```sh
node -e "const fs=require('node:fs'); if (!fs.existsSync('apps/backend/.env.test')) fs.copyFileSync('apps/backend/.env.test.example','apps/backend/.env.test')"
docker compose -f infra/compose.yaml --profile test up -d postgres-test --wait --wait-timeout 60
pnpm --filter @smartsite/backend test
pnpm --filter @smartsite/backend test:integration
```

Profile `test` dùng PostgreSQL 18, `127.0.0.1:5433`, user/database `smartsite_test`, password giả `smartsite_test_only`. Dữ liệu nằm trên tmpfs riêng và mất khi container dừng; không mount volume `postgres-data` của development. Integration tests có quyền thay đổi/xóa fixture trong database test này.

CI truyền `TEST_DATABASE_URL=postgresql://smartsite_test:smartsite_test_only@127.0.0.1:5433/smartsite_test`, không truyền runtime URL vào integration. Một bước riêng kiểm tra CLI migration trên PostgreSQL development; Compose build/readiness smoke vẫn kiểm tra đường chạy ứng dụng đầy đủ.

Chạy các quality gates trước PR và ghi kết quả thực tế:

```sh
pnpm install --frozen-lockfile
pnpm peers check
pnpm check
pnpm --filter @smartsite/mobile check:dependencies
pnpm --filter @smartsite/backend test:integration
docker compose -f infra/compose.yaml up -d --build --wait --wait-timeout 120
node -e "Promise.all(['http://localhost:3000/api/v1/health/ready','http://localhost:5173/healthz'].map(async u=>{const r=await fetch(u,{signal:AbortSignal.timeout(10000)});if(!r.ok)throw Error(u+': '+r.status)})).catch(e=>{console.error(e.message);process.exit(1)})"
docker compose -f infra/compose.yaml --profile test down
```

Nếu không có Docker/database thì báo rõ phần integration/smoke chưa chạy; build thành công không thay cho các bước này. CI cấu hình ở [application-checks.yml](../../.github/workflows/application-checks.yml). Các lệnh trong tài liệu là hướng dẫn kiểm tra, không phải báo cáo đã pass.

## Checklist inspection timing

New Web requests send `inspectionDate` (`YYYY-MM-DD`), `timezone` and
`reportDueAt` (RFC 3339). Optional `startsAt`/`endsAt` reference an existing work
window and must be supplied together; they never create worker schedules.
A date-only assignment requires an overlapping active team/contractor Zone grant
on that day; a referenced window requires full grant coverage. Late reports remain
submittable. Recording a report does not authorize work.

Legacy requests containing only a work window remain accepted. Migration
`ChecklistInspectionTiming1795900000000` derives the legacy inspection date in
Vietnam time, preserves the original window and leaves the reporting deadline
unset. Rollback refuses to discard new timing data. Checklist states, evidence
and audit history remain unchanged.

## Dependency và giới hạn hiện tại

| Dependency                             | Lý do                                                                         |
| -------------------------------------- | ----------------------------------------------------------------------------- |
| `zod`                                  | Kiểm tra biến môi trường và suy ra kiểu, tránh schema/type viết lặp.          |
| `class-validator`, `class-transformer` | Kiểm tra DTO tại HTTP boundary; conversion phải khai báo rõ.                  |
| `helmet`                               | Security headers dùng middleware chuẩn.                                       |
| `@nestjs/throttler`                    | Rate limit HTTP/AI có quota riêng.                                            |
| `nestjs-pino`, `pino`, `pino-http`     | Log có cấu trúc và request correlation; sanitizer giới hạn dữ liệu công khai. |
| `pino-pretty` (dev)                    | Đọc log local; không cần trong image runtime.                                 |
| Ajv hiện có trong contracts            | Giữ validation canonical AI contract; không thay bằng DTO/Zod.                |

Đây là nền để nhóm tiếp tục phát triển, chưa phải chứng nhận production. Phân quyền theo Site/Contractor/Zone, nhận diện Worker từ camera, cấu hình proxy, quota chia sẻ nhiều replica, retention/backup và vận hành triển khai còn cần yêu cầu và kiểm chứng riêng. AI không được quyết định danh tính, quyền Zone, vi phạm hay đóng incident. Mọi thay đổi cần một thành viên khác review trước khi merge.

## Explicit Mask-capable tracked runtime

The tracked runtime policy accepts wire versions `1.6.0`, `1.7.0`, and `1.8.0`.
`1.8.0` is an explicit operator choice for reviewed Mask observations and requires
the exact compatible Mask storage schema, generation wire fence and issued v2.1
policy bundle. Startup checks fail closed if these prerequisites are absent or
modified. Older wire versions retain their existing validation and behavior.

This configuration support does not turn the runtime on, change camera allowlists,
issue a policy, qualify a model, or enable a deployed camera. Preserve the existing
runtime enable flag, scoped service credentials, release review and epoch rollout.
Missing Mask plus other configured missing items share the existing tracked
subject episode and Officer inbox revision; repeated frames do not create another
episode. Harness and hook remain positive object evidence only, without missing,
wearing or anchorage conclusions.
