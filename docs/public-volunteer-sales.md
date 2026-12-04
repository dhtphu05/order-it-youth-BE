# Tích hợp backend Dệt Nắng Miền Quê

Đối chiếu `dhtphu05/order-it-youth-ADMIN`, nhánh `tanhan`, commit `2a6337840a888c852f602637dbc66acd9477ee5b`. Lần đầu đọc checkout tại `f0896066dfa371b26a88cdbbf436769c7e1106ef` cùng các thay đổi đã stage của `app/page.tsx`, `components/volunteer-sales`, `src/lib/public-sales.ts`, `src/lib/hooks/useStorefrontCatalog.ts`, `src/lib/hooks/useSalesCodes.ts` và `app/orders/[orderId]/success/page.tsx`. Các thay đổi này đã được commit vào `2a633784` trong lúc thực hiện. Đã kiểm tra lại trên checkout sạch của commit đó. Backend bắt đầu từ `a5973ac96b5d0384b9d8056d8ee4c321e42de1be`.

| Bước | Đối chiếu và thay đổi |
| --- | --- |
| Danh mục | Giữ `GET /api/products` và `GET /api/combos`. Trả `image_url` từ ảnh sản phẩm và `cover_image_url` của combo đã lưu. Combo có `computed_price_vnd` dùng cùng công thức với checkout, gồm giá override, và `stock` tính theo tổng yêu cầu của từng biến thể, kể cả khi biến thể lặp trong combo. Không có ảnh thì trả `null`. |
| Checkout | Checkout BE ban đầu chưa có `src/public-sales`. Bổ sung `POST /api/public/sales/checkout` nhận `customer_name`, `seller_code`, `idem_key` và `items` theo FE. Dòng hàng cần đúng một ID sản phẩm hoặc combo. Đơn trả `order`, `payment` và `seller`. Giá, phiên bản giá, tồn kho và nội dung dòng hàng lấy từ database. `409 PRICE_CHANGED` và `409 OUT_OF_STOCK` có `details.items`. |
| Ghi nhận đơn | Dùng lại `OrdersService` với ngữ cảnh TNV. Gán đội từ thành viên đang hoạt động, lưu TNV và tài khoản nhận tiền tại thời điểm tạo. Đơn nhận tại trường, phương thức VietQR, trạng thái `PENDING`. Đơn, dòng hàng, giao dịch chờ, trừ tồn kho, biến động kho và khóa idempotency cùng một transaction PostgreSQL. Gửi lại cùng khóa và cùng đơn trả mã cũ. Cùng khóa nhưng khác giỏ, khách hoặc TNV trả `409 IDEMPOTENCY_CONFLICT`. |
| QR và lời nhắn | Mở rộng `GET /api/orders/{code}/payment-intent` với `order_status`, `is_public_sale` và URL QR cho đơn TNV còn chờ thanh toán. `GET /api/orders/{code}/payment-qr.png` gọi VietQR bằng số tiền, tài khoản và memo đã lưu, trả PNG hoặc SVG đúng MIME. Memo mới có dạng `VanAn gayquyxtn27 ABC234` và tối đa 40 ký tự. FE dùng chính intent này để dựng lời nhắn và tải ảnh. Lỗi nhà cung cấp trả `502 QR_UNAVAILABLE`. Đơn hủy hoặc đã trả tiền không phát QR mới. Hai route xác nhận thanh toán dùng quyền ADMIN và chỉ xác nhận đơn còn đủ điều kiện. |
| Mã TNV | Giữ đúng 5 ký tự `[A-Z0-9]`. Checkout, tra cứu và cấp mã dùng HMAC. Mã chỉ đi trong request, không có trong response hay log. Mã sai, thu hồi hoặc đội ngừng hoạt động trả `403 SALE_CODE_INVALID`. Giới hạn 20 request trong cửa sổ 60 giây theo IP ở PostgreSQL, tính cả request sai định dạng. Vượt giới hạn trả `429 TOO_MANY_REQUESTS`. Checkout cũ không có kho mã phát hành để chuyển dữ liệu. |

## Bản cập nhật cần làm ở ADMIN

Luồng tạo đơn và màn hình QR hiện tại dùng được với API mới. Màn hình cấp mã cần đổi `src/lib/hooks/useSalesCodes.ts` tại `useRotateSaleCode`. Sinh 5 ký tự bằng `crypto.getRandomValues(new Uint8Array(5))` rồi ánh xạ mỗi byte qua `byte & 31` vào `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`. Gửi `{ seller_code: code }` trong `POST /api/admin/sale-credentials/{memberId}/rotate`. Response là `{ member_id, status: 'ACTIVE' }`. Khi thành công gọi `onIssued({ ...result, code })` để dialog hiện mã vừa sinh. Khi gặp `409 SALE_CODE_TAKEN`, sinh mã khác và thử lại tối đa 5 lần. Giữ mã trong dialog và biến cục bộ của mutation.

Sau khi sinh lại Orval, `src/lib/hooks/useStorefrontCatalog.ts` đọc `product.description ?? undefined` từ kiểu `string | null` của API. Nếu vẫn kết nối BE cũ từng trả object, thu hẹp `description` từ `unknown` trước khi đọc `.text`. Đồng bộ fixture như bản sao đã kiểm tra:

- `src/lib/hooks/useStorefrontCatalog.test.tsx` đổi `CatalogCombo` sang `Omit<ComboResponseDto, 'computed_price_vnd'> & { computed_price_vnd?: unknown }` để giữ test dữ liệu cũ. Điền `image_url`, `cover_image_url`, `stock` ở combo và `unit_price_override_vnd`, `variant.stock` cho các thành phần.
- `components/quick-order/quick-order-product-grid.test.tsx` điền `unit_price_override_vnd` và `variant.stock` cho fixture thành phần.
- `app/orders/[orderId]/success/page.test.tsx` điền `order_status: 'CREATED'` và `is_public_sale: false` cho fixture luồng cũ.
- `components/admin/team-sales-codes.test.tsx` giả lập `crypto.getRandomValues` để mã dự đoán được. Fixture xoay mã trả `{ member_id, status }`, kiểm tra mã được gửi trong request và chỉ xuất hiện trong dialog.
- Để thẻ combo hiện hết hàng trước checkout, chuyển `combo.stock` từ `useStorefrontCatalog.ts` vào `CatalogOption.stock` tại `components/volunteer-sales/sale-catalog.tsx`. Backend vẫn kiểm tra tồn kho khi xác nhận.

Các chỉnh sửa FE trên được thử trong bản sao `.tmp/fe-contract`, không ghi vào checkout ADMIN.

## Migration và kiểm tra

Migration `20261203000100_public_volunteer_sales` thêm ba bảng `sale_credentials`, `sale_code_attempts`, `public_sales`. Các FK nối với thành viên, người dùng và đơn. Migration bổ sung dữ liệu mới, không yêu cầu backfill cho đơn cũ. Thứ tự triển khai là chạy migration, cấu hình `SALE_CODE_SECRET` ngẫu nhiên tối thiểu 32 ký tự và `PAYMENT_BANK_CODE`, `PAYMENT_ACCOUNT_NO` (hoặc `PAYMENT_ACCOUNT_NUMBER`), `PAYMENT_ACCOUNT_NAME`, cập nhật backend, rồi dùng FE đã cập nhật hook để cấp mã cho thành viên `STAFF`. Giữ cùng `SALE_CODE_SECRET` trên các instance để mã đã cấp tiếp tục hoạt động. Giới hạn thử mã dùng IP Express quan sát. Nếu có reverse proxy, cấu hình danh sách proxy tin cậy theo hạ tầng trước khi dùng IP chuyển tiếp.

Build NestJS qua. Migration chạy trên PostgreSQL 17 local với database trống và database chứa đơn cũ trước migration. Prisma báo `No difference detected` sau migration. Đơn cũ giữ số tiền và memo. 8 bài E2E qua, gồm sản phẩm, combo, mã sai và thu hồi, đổi mã, giá đổi, hết hàng, tranh tồn kho, request lặp, rollback khi ghi thanh toán thất bại và xác nhận thanh toán. QR dùng ảnh trả về từ VietQR giả lập ở lớp HTTP. Test kiểm tra URL gửi provider có đúng số tiền và memo đã lưu, MIME tải ảnh và lỗi tải lại. Chưa kiểm tra quét QR bằng ứng dụng ngân hàng.

Swagger sinh từ BE local và được lưu tại `docs/swagger.json`. Orval sinh thành công từ `/docs-json`. Typecheck và 105 test liên quan qua trong bản sao FE sau các chỉnh sửa trên. Bộ Jest backend đầy đủ còn một test chứng nhận lỗi vì hàm Canvas hiện ném lỗi cố định. 13 test còn lại qua.

Để chạy lại bộ E2E, cấp một database PostgreSQL local có tên kết thúc bằng `_test`, chạy `prisma migrate deploy` trên database đó, đặt `PUBLIC_SALES_TEST_DATABASE_URL` trỏ đến cùng URL, rồi chạy `node node_modules/jest/bin/jest.js --config test/jest-e2e.json --runInBand public-sales`. Dữ liệu E2E là dữ liệu thử. Không có đơn, migration, lệnh thanh toán production, push hoặc deploy trong lượt này.

## File backend đã sửa

- `prisma/schema.prisma`, `prisma/migrations/20261203000100_public_volunteer_sales/migration.sql`.
- `src/app.module.ts`, `src/public-sales/public-sales.module.ts`, `public-sales.controller.ts`, `public-sales.dto.ts`, `public-sales.service.ts`.
- `src/products/products.service.ts`, `src/products/combo-price.ts`, `src/products/dto/product-response.dto.ts`.
- `src/orders/orders.module.ts`, `orders.controller.ts`, `orders.service.ts`, `dto/checkout-order.dto.ts`, `dto/payment-intent-response.dto.ts`.
- `src/payments/providers/vietqr.provider.ts`, `src/payments/payments.service.ts`, `src/admin/orders/admin-orders.controller.ts`, `src/admin/orders/admin-orders.service.ts`.
- `docs/swagger.json`, `test/jest-e2e.json`, `test/public-sales.e2e-spec.ts`.
