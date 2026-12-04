# Tích hợp Dệt Nắng Miền Quê

## Phiên bản và migration

- FE tham chiếu `refactor/det-nang-mien-que` ở `ee8a10cc19416a75abb1f838d50c81190c34d101`, đi trước `origin/tanhan` hai commit. Checkout gốc `tanhan` sạch tại `2a6337840a888c852f602637dbc66acd9477ee5b`. Các kiểm tra FE chạy ở worktree riêng.
- Nhánh BE `integration/det-nang-mien-que` bắt đầu tại `origin/main` ở `b54158c8adfe8af811db9730a24960835fe47e1f`. `origin/fanta` ở `fbe0bf9345cfb66d6cc34f53fb009083bc8b3731`. Hai ref có tổ tiên chung `a5973ac96b5d0384b9d8056d8ee4c321e42de1be`. Checkout BE gốc sạch trên `fanta`.
- Phần lấy từ `fanta` là shape danh mục công khai và cách tính tồn combo theo tổng số lượng cần của từng biến thể. `20261203000100_public_volunteer_sales` của `fanta` có bảng trùng tên với `20261203090000_public_volunteer_sales` của `main`, nhưng tên trường, quan hệ và cách băm mã khác nhau. Nhánh tích hợp dùng schema của `main` với `team_member_id`, `code_digest`, `seller_user_id`, `created_by_user_id`, snapshot và các migration quyên góp 2027.
- `git diff origin/main -- prisma/schema.prisma prisma/migrations` rỗng. PostgreSQL test mới đã áp dụng đủ 14 migration của `main`, sau đó `migrate status` báo đồng bộ trên DB đã có dữ liệu thử. Cấu hình `SALE_CODE_PEPPER` hiện hữu tiếp tục đọc được digest của `main`. Việc chuyển dữ liệu từ DB có lịch sử migration riêng của `fanta` nằm ngoài lần tích hợp này.

## Contract theo màn hình

| Thao tác FE | Contract và thay đổi BE |
| --- | --- |
| Trang TNV tải danh mục qua `useStorefrontCatalog` | `GET /api/products` và `GET /api/combos` trả mảng, gồm `image_url` có thể là `null`, `price_version` dạng số và tồn kho biến thể. Combo có alias `cover_image_url`, `computed_price_vnd` tính cùng công thức với checkout, `stock` tổng hợp và chi tiết `components[].variant.stock`, `components[].unit_price_override_vnd`. |
| Chi tiết đội cấp mã qua `useSalesCodes` và `TeamSalesCodes` | `POST …/rotate` nhận UUID thành viên và JWT ADMIN, body rỗng. Response `201` có `code`, kèm `Cache-Control: no-store`. Mã gồm 5 ký tự từ `23456789ABCDEFGHJKLMNPQRSTUVWXYZ`. BE giữ HMAC và audit theo thành viên. Danh sách chỉ trả trạng thái và thời điểm cập nhật, `updated_at` có thể là `null`. |
| TNV xác nhận giỏ hàng | `POST /api/public/sales/checkout` nhận `customer_name`, `seller_code`, UUID `idem_key` và dòng sản phẩm hoặc combo. BE xác minh quyền của thành viên/đội, tính giá, giữ kho và lưu đơn cùng transaction. Giá cũ trả `409 PRICE_CHANGED`, thiếu kho trả `409 OUT_OF_STOCK`, mã sai hoặc thu hồi trả `403 SALE_CODE_INVALID`. Replay giữ dữ liệu đội trong response, trả lại cùng đơn và kho chỉ giảm một lần. Cùng key với giỏ khác trả `409 IDEMPOTENCY_KEY_REUSED`. |
| TNV mở lại biên nhận, tải hoặc thử tải lại QR | `GET /api/orders/:code/payment-intent` trả số tiền, memo và trạng thái của đơn đã lưu, kèm `no-store`. `GET …/payment-qr.png` trả PNG từ cùng dữ liệu. Lỗi tải template trả `503 VIETQR_UNAVAILABLE`. Ảnh QR của đơn có memo cũ được render bằng Sharp từ cùng payload VietQR. Tạo đơn bắt đầu ở `CREATED/PENDING`, xác nhận tiền chuyển sang `PAID/SUCCESS`, hoàn tất bàn giao chuyển sang `FULFILLED/SUCCESS`. |
| Quản trị thống kê, đơn và danh mục | `useAdminStats` gửi `from/to` đến `overall`, `teams` và `daily`. Các ngày trong thống kê daily theo `Asia/Ho_Chi_Minh` ngay cả khi PostgreSQL chạy UTC. Luồng xem đơn và xác nhận thanh toán dùng `/api/admin/orders`. CRUD danh mục qua `/api/admin/products` và `/api/admin/combos` yêu cầu JWT ADMIN. Quản lý đội và tài khoản tiếp tục dùng `/api/admin/teams` và `/api/admin/users`. |
| Vận hành đội | `useTeamOrders` đọc `/api/team/orders` và chi tiết theo mã. `useTeamShipments` đọc `/api/team/my-shipments` và `/api/team/shipments/unassigned`. Luồng phân công gửi `assigneeUserId`, chuẩn bị và bàn giao gọi `start-delivery` rồi `mark-delivered`. Phân công cập nhật shipment, creator trong lịch sử đơn vẫn là người tạo. |
| Quản trị quyên góp học sinh | `useAdminDonations` dùng `/api/admin/donations` với `mssv`, `status`, `startDate/endDate`, `page/limit`. Ngày chọn gồm trọn ngày Việt Nam và metadata phân trang là số. List, confirm và delete yêu cầu ADMIN. Confirm gửi body rỗng và nhận `payment_status`, `pvcd_points`, `confirmed_at`. |
| Quản trị đối soát 2027 | `useAdminCampaign2027Donations` dùng `/api/admin/campaigns/2027/donations`, lọc `search/status`, phân trang và đọc trường camelCase có thể null. Xác nhận gửi `amount`, `transferCode`, `bankTransactionRef`. Sai số tiền trả `409`. List sau xác nhận trả `CONFIRMED` và mã giao dịch đã chuẩn hóa. |

Để card combo báo hết hàng trước checkout, FE cần map `ComboResponseDto.stock` thành `StorefrontCombo.stock` ở `src/lib/hooks/useStorefrontCatalog.ts`, rồi truyền sang `CatalogOption.stock` ở `components/volunteer-sales/sale-catalog.tsx`. FE hiện đã xử lý phản hồi `OUT_OF_STOCK` khi xác nhận. Client Orval sinh từ `/docs-json` của BE qua `ORVAL_SPEC_URL`.

## Ví dụ dữ liệu giả

```http
POST /api/admin/sale-credentials/11111111-1111-4111-8111-111111111111/rotate
Authorization: Bearer <admin-test-token>
```

```json
{"member_id":"11111111-1111-4111-8111-111111111111","code":"AB234","status":"ACTIVE"}
```

```http
POST /api/public/sales/checkout
Content-Type: application/json

{"customer_name":"Nguyễn Văn An","seller_code":"AB234","idem_key":"33333333-3333-4333-8333-333333333333","items":[{"variant_id":"22222222-2222-4222-8222-222222222222","quantity":2,"price_version":17,"client_price_vnd":20000}]}
```

Đây là phần rút gọn của trường `payment` trong response `201`.

```json
{"order_code":"ABC234","amount_vnd":40000,"transfer_content":"VanAn gayquyxtn27 ABC234","payment_status":"PENDING","order_status":"CREATED","qr_download_url":"/api/orders/ABC234/payment-qr.png"}
```

```http
GET /api/admin/donations?mssv=123456&page=1&limit=20&status=PENDING&startDate=2026-12-04&endDate=2026-12-04
Authorization: Bearer <admin-test-token>
```

```json
{"data":[],"meta":{"total":0,"page":1,"limit":20,"pages":0}}
```

Ví dụ các trường mới của một combo có ba phần còn bán được.

```http
GET /api/combos
```

```json
[{"name":"Combo sẻ chia","image_url":"/combo.png","cover_image_url":"/combo.png","stock":3,"computed_price_vnd":45000,"components":[{"quantity":2,"unit_price_override_vnd":null,"variant":{"stock":6}}]}]
```

## Kiểm thử

| Ca | HTTP với PostgreSQL test | Giao diện Chromium với FE, BE và PostgreSQL local |
| --- | --- | --- |
| A | Đạt. ADMIN cấp mã qua POST body rỗng. Checkout lưu TNV/đội/creator. QR đầu tiên trả `503` khi mô phỏng upstream lỗi và trả PNG khi thử lại. Số tiền, memo và trạng thái khớp payment intent. | Đạt. Cấp mã trên chi tiết đội, dùng mã tại trang TNV, mở biên nhận, tải lại và tải PNG. |
| B | Đạt. Gửi hai request đồng thời cùng UUID, nhận cùng response. Tồn kho giảm duy nhất theo số lượng trong giỏ. Cùng UUID với giỏ khác trả `409`. | Đạt. BE đã ghi đơn khi phản hồi đầu tiên bị chặn. Bấm **Thử lại đơn này** trả cùng đơn. Kiểm tra trực tiếp PostgreSQL có một đơn và kho giảm một lần. |
| C | Đạt. Mã đầu bị từ chối sau rotate. Mã mới replay được checkout của cùng thành viên, rồi bị từ chối sau revoke. Payment intent của đơn đã tạo vẫn đọc được. | Đạt. Đổi mã rồi thu hồi trên màn hình quản trị. Trang TNV báo mã cũ không hợp lệ. Biên nhận cũ vẫn mở được. |
| D | Đạt. Tạo khoản ủng hộ 2027, từ chối STAFF và sao kê lệch tiền, xác nhận bằng ADMIN rồi lọc lại theo mã và trạng thái. | Đạt. Nhập số tiền, nội dung và mã giao dịch trên form đối soát. Tải lại danh sách thấy **Đã xác nhận**. |
| E | Đạt. Người ngoài đội bị từ chối, người tạo phân công được cho người trong đội và mất quyền bàn giao sau khi chuyển. Người được giao hoàn tất nhận tại trường. | Đạt. Người tạo đổi người phụ trách trên chi tiết đơn. Người được phân công mở **Đơn của tôi**, bắt đầu chuẩn bị và xác nhận bàn giao. |

- BE build đạt. Jest unit đạt 306/307, gồm toàn bộ test QR. Test cũ `src/common/utils/certificate.util.spec.ts` vẫn thất bại vì utility trên `main` đang vô hiệu hóa sinh chứng nhận bằng Canvas.
- `pnpm test:e2e --runInBand` đạt 3/3 qua PostgreSQL. Bộ test chạy với `RUN_DB_INTEGRATION=true` và `DATABASE_URL` trỏ đến PostgreSQL loopback có tên DB kết thúc bằng `_test`.
- FE Vitest đạt 490/490. Client Orval sinh từ Swagger local. `pnpm typecheck` và `pnpm build` đạt.
- Thử thêm luồng ủng hộ học sinh. Bộ lọc chọn cả bản ghi lúc 23:30 ngày Việt Nam, phân trang trả số, xác nhận trên giao diện cập nhật 7 điểm. Daily stats đặt phiên PostgreSQL ở UTC vẫn nhóm bản ghi lúc 18:00 UTC vào ngày kế tiếp tại Việt Nam. Sau khi khởi động lại BE, đơn từ lần chạy trước giữ nguyên creator, seller, đội, tiền và memo. Bản ghi đối soát 2027 giữ người và thời điểm xác nhận.
- Template upstream VietQR dùng dữ liệu giả và được mô phỏng trong kiểm thử. Các kiểm thử thanh toán xác nhận trạng thái bằng API quản trị. Việc tải ảnh lên Cloudinary và quét QR bằng ứng dụng ngân hàng nằm ngoài kết quả xác minh.
- Tất cả thao tác ghi dữ liệu chạy trên PostgreSQL test local. Nhánh tích hợp được lưu cục bộ để bàn giao.

## File thay đổi

- Danh mục và quyền quản trị trong `src/products/`, `src/admin/products/admin-products.controller.ts` và `src/admin/combos/admin-combos.controller.ts`.
- Bán hàng, credential DTO và checkout/QR trong `src/public-sales/`, `src/orders/orders.service.ts`, `src/orders/orders.controller.ts` và `src/orders/helpers/vietqr.helper.ts`.
- Lọc ngày và quyền truy cập trong `src/donations/` và `src/admin/statistics/admin-statistics.service.ts`.
- Spec trong `docs/swagger.json`, lệnh sinh spec trong `package.json` và `scripts/generate-swagger.ts`. Kiểm thử hồi quy trong `src/products/products.combo-pricing.spec.ts` và `test/`.
