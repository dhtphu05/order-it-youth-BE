# Vận hành bán hàng công khai của TNV

TNV nhập tên khách, chọn sản phẩm và mã cá nhân để tạo đơn. Backend xác định người tạo/đội từ mã; đơn công khai cố định `VIETQR`, `PICKUP_SCHOOL` và tự gán trách nhiệm ban đầu cho chính người tạo. Mọi đơn mới, gồm cả đơn nhận tại trường, có nhiệm vụ `ASSIGNED`; `fulfillment_type` vẫn giữ nguyên. Tạo QR chưa đồng nghĩa đã thanh toán; quản trị viên đối soát và xác nhận tiền bằng API quản trị hiện có.

## Cấu hình và migration

Các biến môi trường cần có (không đưa giá trị thật vào Git):

| Biến                   | Ý nghĩa                                                                                                    |
| ---------------------- | ---------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`         | PostgreSQL của môi trường cần triển khai                                                                   |
| `JWT_SECRET`           | Secret ký JWT cho tài khoản `ADMIN`/`STAFF`                                                                 |
| `SALE_CODE_PEPPER`     | Secret riêng ngẫu nhiên tối thiểu 32 ký tự để HMAC mã TNV; thiếu/yếu thì cấp mã và checkout mới bị từ chối |
| `PAYMENT_BANK_BIN`     | BIN ngân hàng gồm 6 chữ số; có thể bỏ nếu `PAYMENT_BANK_CODE` đã là BIN 6 chữ số                           |
| `PAYMENT_BANK_CODE`    | Mã ngân hàng trả trong payment-intent hiện có                                                              |
| `PAYMENT_ACCOUNT_NO`   | Số tài khoản nhận tiền, 1–19 ký tự chữ/số; hỗ trợ tên biến cũ `PAYMENT_ACCOUNT_NUMBER`                     |
| `PAYMENT_ACCOUNT_NAME` | Tên chủ tài khoản nhận tiền                                                                                |
| `CORS_ORIGINS`         | Tùy chọn: danh sách origin đầy đủ, phân cách dấu phẩy; khi đặt sẽ thay danh sách mặc định                  |

Migration nền của luồng bán hàng: `prisma/migrations/20261203090000_public_volunteer_sales/migration.sql`. Sau migration này và các migration hiện có theo thứ tự thư mục, phần hợp nhất vai trò/phân công gồm 5 bước:

1. `prisma/migrations/20261203110000_merge_delivery_accounts_backfill/migration.sql`: chuyển account role và membership role `SHIPPER` cũ sang `STAFF`, giữ nguyên UUID user/membership và các liên kết.
2. `prisma/migrations/20261203110100_remove_shipper_account_role/migration.sql`: thay enum account role bằng `ADMIN`/`STAFF`, sau khi dữ liệu vai trò đã được chuyển.
3. `prisma/migrations/20261203110200_order_creator/migration.sql`: thêm `orders.created_by_user_id` nullable và khóa ngoại.
4. `prisma/migrations/20261203110300_backfill_public_order_creators/migration.sql`: ghi nhận creator từ `seller_user_id` đã biết của đơn công khai; chỉ tạo nhiệm vụ khi chưa có shipment, đơn chưa kết thúc và người/đội còn hợp lệ. Không ghi đè shipment hoặc người phụ trách hiện có.
5. `prisma/migrations/20261203110400_lock_order_creator/migration.sql`: khóa thay đổi creator sau khi hoàn tất backfill.

Triển khai theo giai đoạn: kiểm tra/sao lưu DB, dừng writer phiên bản cũ để không phát sinh thêm `SHIPPER`, áp dụng migration theo thứ tự qua quy trình của môi trường (`pnpm migrate:deploy`), rồi `pnpm prisma:generate`, `pnpm build` và triển khai API/frontend tương ứng. Migration dữ liệu vai trò phải chạy trước bước bỏ enum; backfill creator phải chạy trước trigger bất biến. API/Prisma client mới cần schema mới, không chạy trước migration. Các migration trên mới được chuẩn bị và kiểm tra SQL contract, **chưa được áp dụng lên DB trong quá trình phát triển**; không sửa `.env`.

Kiểm chứng bản mã chọn để push ngày 2026-12-03: Nest production build PASS; 31/32 suites và 306/307 tests PASS. Một test cũ ở `src/common/utils/certificate.util.spec.ts` thất bại vì utility tại HEAD chủ động vô hiệu hóa sinh chứng nhận. Các thay đổi chứng nhận đang làm riêng không nằm trong đợt bàn giao này; không sửa hoặc skip test đó để làm xanh kết quả. Audit dependency còn cảnh báo có sẵn trong Express/`proxy-addr`; không có critical mới do các dependency được thêm trong đợt này. Kết quả trên không thay thế việc kiểm chứng migration trên DB của môi trường triển khai.

Không thay `SALE_CODE_PEPPER` tùy tiện: thay secret khiến mọi mã hiện có mất hiệu lực và cần cấp lại. Không dùng lại JWT secret cho biến này.

Frontend cần trỏ `NEXT_PUBLIC_API_BASE_URL` tới API NestJS có prefix `/api`, `ORVAL_SPEC_URL` tới Swagger `/docs-json` của cùng backend và tắt mock bằng `NEXT_PUBLIC_API_MOCKING=disabled`. Origin của website ghi đơn và trang quản trị phải nằm trong cấu hình CORS. Khởi động lại frontend/backend sau khi đổi các cấu hình này.

## Cấp và thu hồi mã

Admin chuẩn bị user và team membership bằng chức năng quản trị hiện có. TNV không tự tạo tài khoản hoặc đăng nhập khi ghi đơn bằng mã cá nhân.

- `GET /api/admin/sale-credentials`: trạng thái `NOT_ISSUED`, `ACTIVE`, `REVOKED` của từng membership; không trả digest hoặc mã.
- `POST /api/admin/sale-credentials/:memberId/rotate`: cấp/đổi mã 5 ký tự, trả plaintext đúng tại response này. Admin gửi riêng cho TNV; đổi mã làm mã trước đó mất hiệu lực.
- `DELETE /api/admin/sale-credentials/:memberId`: thu hồi mã. Đội ngừng hoạt động cũng không tạo được đơn mới.

Cả ba API có JWT và quyền `ADMIN` thật. Mỗi mã gắn một membership; người tham gia nhiều đội có mã riêng cho từng đội. Không đưa mã vào QR, đường dẫn chia sẻ, nội dung chuyển khoản, log hay analytics.

## Checkout, QR và thử lại

`POST /api/public/sales/checkout` không yêu cầu JWT; mã cá nhân hợp lệ là credential xác định người tạo và đội. API nhận `customer_name` (1–60 ký tự), `seller_code`, `idem_key` (UUID) và `items` theo DTO checkout hiện có. Không nhận seller/team/giá tổng/cờ xác nhận thanh toán do client quyết định.

`POST /api/orders/checkout` thông thường bắt buộc JWT. Backend lấy người tạo từ subject đã xác thực và user hiện tại trong DB, không tin actor ID trong body. `STAFF` chỉ tạo trong đội hoạt động có membership hợp lệ của mình; chọn đội ngoài quyền trả `403`. Nếu không chỉ định đội, backend chọn một membership hợp lệ của chính người tạo. `ADMIN` cũng được gán chính mình; nếu không có đội hoạt động để xử lý đơn thì checkout trả `403`. Hai endpoint đọc payment-intent/ảnh QR bên dưới vẫn công khai theo mã đơn.

`GET /api/combos` trả thêm `computed_price_vnd`, là đơn giá hiện hành theo đúng công thức checkout, gồm số lượng và giá override của thành phần. Giỏ TNV gửi đơn giá đang hiển thị qua `client_price_vnd`. Nếu giá thành phần làm đổi giá combo dù `price_version` của combo chưa đổi, checkout trả `PRICE_CHANGED` trước khi tạo đơn hoặc giữ kho; tải lại catalog và xác nhận giá mới.

UUID idempotency dùng chung cho luồng bán hàng; hash gắn với membership/TNV/đội và nội dung. Gửi lại cùng key/cùng dữ liệu trả cùng đơn; đổi người ghi nhận hoặc nội dung với key đã dùng trả `IDEMPOTENCY_KEY_REUSED`. Đổi mã nhưng vẫn cùng membership giữ nguyên quyền thử lại đơn. Replay sau khi chuyển người phụ trách không gán lại creator, không đặt lại assignee/trạng thái nhiệm vụ và không trừ kho lần nữa. Không đổi key khi timeout. Chỉ bắt đầu key mới khi tạo đơn mới.

Đơn TNV mới dùng mã ngẫu nhiên 6 ký tự chữ/số viết hoa, không có prefix chiến dịch. Nội dung chuyển khoản được lưu theo mẫu:

```text
VanAn gayquyxtn27 ABC234
```

Lấy 2 từ cuối có chữ/số trong tên khách, bỏ dấu tiếng Việt (`đ/Đ` thành `d/D`) và ký tự ngoài chữ/số ASCII, ghép phần tên và giữ hoa/thường. Ba phần tên, `gayquyxtn27`, mã đơn ngăn bằng một dấu cách. Toàn memo tối đa 40 ký tự; nếu tên quá dài thì chỉ rút gọn phần tên, luôn giữ nguyên campaign và toàn bộ mã đơn. Tên khách lưu trong đơn vẫn đầy đủ và có dấu. QR dùng số tiền và memo đã lưu, không dùng tổng tiền do client gửi. Đơn cũ giữ nguyên mã và `payment_reference` đã lưu; không đổi nội dung của QR đã gửi trước đây.

Mã được sinh bằng `crypto.randomInt`. Unique constraint của DB quyết định trùng mã; sau khi transaction thất bại đã rollback key và tồn kho, backend thử lại với mã mới tối đa 5 lần. Retry dùng cùng DTO, TNV và idempotency key; nếu key đã hoàn tất thì trả đơn đã tạo, không giữ kho lần nữa. Hết lượt cấp mã trả `ORDER_CODE_UNAVAILABLE` để thử lại cùng đơn.

- `GET /api/orders/:code/payment-intent`: đọc trạng thái và dữ liệu thanh toán; thêm `is_public_sale`, `order_status`, `qr_image_url`, `qr_download_url` khi cấu hình QR hợp lệ.
- `GET /api/orders/:code/payment-qr.png`: đơn TNV mới dùng VietQR.io Quick Link `compact2.svg`, sau đó chuyển thành PNG thật 1080×1280 để hiển thị/lưu/chia sẻ. Tất cả tham số lấy từ đơn đã lưu. Timeout 8 giây hoặc nhà cung cấp lỗi trả `503 VIETQR_UNAVAILABLE`; tải lại QR cùng đơn, không tạo đơn hoặc trừ kho thêm. Đơn cũ có memo không tương thích vẫn dùng PNG cục bộ để giữ nguyên nội dung đã lưu.

Lỗi tải QR chỉ cần thử lại endpoint/ảnh của cùng đơn. Share ảnh QR hoặc copy tin nhắn; không có link quyền đọc mới hoặc mã TNV trong ảnh. Thông tin payment-intent vốn công khai theo mã đơn; không thêm tên/email/điện thoại TNV vào lookup này.

## Vai trò và trách nhiệm xử lý đơn

Account chỉ có `ADMIN` và `STAFF`; không còn account role `SHIPPER`. Membership trong đội chỉ dùng `STAFF` hoặc `MANAGER`; `MANAGER` là quyền quản lý trong đội, không phải account role. JWT sử dụng quyền hiện tại từ DB nên claim `SHIPPER`/`ADMIN` cũ không tự giữ quyền riêng sau khi vai trò đã đổi.

`orders.created_by_user_id` là danh tính người tạo bất biến, tách khỏi `shipment.assigned_user_id` là người phụ trách hiện tại có thể thay đổi. Checkout ghi creator, order/items, shipment `ASSIGNED`, idempotency key và trừ kho trong cùng transaction. Với bán hàng công khai, creator lấy từ user của credential đã xác minh; `seller_user_id` và các snapshot TNV/đội vẫn giữ để đối soát. Với checkout thường, creator lấy từ JWT. `PICKUP_SCHOOL` dùng nhiệm vụ chuẩn bị/bàn giao tại trường, không bị đổi thành `DELIVERY`.

Đơn lịch sử chỉ backfill creator khi có `seller_user_id` đáng tin cậy đã được luồng công khai ghi lại. Đơn ẩn danh không biết người tạo giữ `NULL`; không suy creator từ assignee hay tự gán một nhân viên bất kỳ. Shipment lịch sử đã tồn tại, kể cả `PENDING` chưa có assignee hoặc đã chuyển giao, được giữ nguyên.

- `GET /api/team/my-shipments`: công việc được gán cho user hiện tại, gồm giao hàng, nhận tại trường và đơn bán công khai; `STAFF` chỉ đọc trong phạm vi membership hiện tại.
- `POST /api/team/orders/:code/assign` với `{ "assigneeUserId": "<UUID>" }`: creator, assignee hiện tại hoặc `MANAGER` của đội được chuyển giao trong phạm vi đội của đơn; `ADMIN` có quyền quản trị toàn hệ thống. Người nhận phải là account `STAFF`, có membership `STAFF`/`MANAGER` hợp lệ trong chính đội đang hoạt động đó.
- Chuyển giao khi `IN_TRANSIT` giữ nguyên tiến độ. Với shipment `FAILED`, chuyển giao hoặc tự nhận lại lượt thất bại đưa shipment về `ASSIGNED`, order về `PAID` nếu payment là `SUCCESS`, ngược lại về `CREATED`; giữ nguyên lý do, thời điểm và số lần thất bại để đối soát.
- `start-delivery`, `mark-delivered`, `mark-failed` vẫn là tên endpoint kỹ thuật cho cả hai hình thức nhận hàng; chỉ assignee hiện tại có quyền ghi kết quả. Order `FULFILLED`/`CANCELLED` hoặc shipment `DELIVERED` không được chuyển giao/ghi đè. Quyền người nhận và trạng thái được kiểm tra trong transaction; thay đổi đồng thời về assignee, tiến độ hoặc thanh toán có thể trả `409`, cần tải lại dữ liệu trước khi xác nhận lại.

Không cần request phân công riêng sau checkout. Endpoint tương thích `POST /api/public/shipments/assign` vẫn giữ body cũ nhưng hiện bắt buộc JWT và cùng kiểm tra quyền chuyển giao; chữ `public` trong đường dẫn không cho phép phân công ẩn danh.

## Đơn chờ thanh toán và tồn kho

Checkout giữ cách hiện có: trừ tồn ngay khi tạo đơn `CREATED/PENDING`. Admin cần kiểm tra đơn chờ và hủy khi khách không tiếp tục thanh toán; chưa có TTL hay scheduler tự hủy.

Hủy đơn TNV chưa thanh toán hoàn tồn variant và component combo đúng một lần trong cùng transaction. Đua giữa hủy và xác nhận thanh toán được tuần tự hóa: một nhánh thắng, nhánh còn lại bị từ chối. API xác nhận không mở lại đơn đã hủy. Đơn TNV không được xóa cứng qua admin/team để giữ đối soát và không bỏ qua hoàn tồn.

Trong giao diện quản trị, mở chi tiết đơn TNV đang `CREATED/PENDING`, chọn **Hủy đơn**, nhập lý do và xác nhận. Nút xóa vĩnh viễn được ẩn cho đơn TNV; thông tin TNV và đội lúc bán được giữ trong chi tiết đơn.

Đơn đã thanh toán không tự hoàn tiền/hoàn kho khi hủy; cần đối soát tiền và hàng thực tế. QR ngân hàng đã gửi không thể thu hồi ở ngân hàng: nếu khách chuyển sau khi đơn bị hủy, admin xử lý khoản đến muộn thủ công.

## Giới hạn triển khai

Route checkout mới giới hạn 20 request/phút/IP, bộ nhớ tối đa 10.000 IP đang hoạt động, dựa trên `request.ip` của Express (không tự tin header `X-Forwarded-For`). Đây là limiter theo process. Khi chạy nhiều replica hoặc reverse proxy, cấu hình giới hạn chung ở ingress/edge và trust proxy đúng mạng trước khi mở rộng; không bật tin mọi proxy/header từ Internet.

VietQR.io Quick Link được kiểm thử trực tiếp ngày 2026-12-03: dù [tài liệu](https://www.vietqr.io/qr-dong) ghi tối đa 50 ký tự, engine thực tế cắt còn 40 và loại dấu gạch dưới/gạch nối. Định dạng mới chỉ dùng chữ/số ASCII và dấu cách, dài tối đa 40; tên dài chỉ cắt phần tên, luôn giữ mã đơn. Backend không gửi memo không tương thích tới dịch vụ và không cắt nội dung trong bước tạo ảnh.

Đã giải mã QR thật bằng bộ đọc độc lập để so sánh ngân hàng, tài khoản nhận, số tiền, memo và CRC; đã kiểm thử với cấu hình tài khoản nhận đang có, không phát sinh giao dịch. Chưa thực hiện quét/xác nhận bằng ứng dụng ngân hàng hoặc chuyển tiền. Quick Link hiện trả SVG ngay cả với URL `.png`, nên endpoint của hệ thống chuyển ảnh SVG thành PNG đúng MIME. Không dùng `/v2/generate` vì [VietQR.io thông báo dừng endpoint đó từ 01/01/2027](https://www.vietqr.io/thong-bao-cap-nhat).
