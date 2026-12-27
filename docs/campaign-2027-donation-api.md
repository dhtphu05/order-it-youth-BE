# Tích hợp API ủng hộ Xuân Tình Nguyện 2027

Website tiếp nhận ủng hộ tạo khoản chờ thanh toán, hiển thị VietQR và tra cứu trạng thái bằng mã riêng của biên nhận. Ban tổ chức xác nhận sau khi đối chiếu giao dịch trên sao kê.

## Địa chỉ và quyền truy cập

Dùng địa chỉ backend của môi trường cần tích hợp. Các ví dụ dùng `https://api.example.com`. Có thể nhập [OpenAPI riêng của Ủng hộ 2027](./campaign-2027-donation.openapi.json) vào công cụ tạo API client. Swagger UI ở `/docs` và OpenAPI toàn bộ backend ở `/docs-json`.

| Phương thức và đường dẫn                                | Quyền truy cập                                      | Kết quả                                                                     |
| ------------------------------------------------------- | --------------------------------------------------- | --------------------------------------------------------------------------- |
| `GET /api/campaigns/2027/donations/config`              | Công khai                                           | `enabled`, `minAmount` tính theo VND và `studentEmailSupported`                                      |
| `POST /api/campaigns/2027/donations`                    | Công khai, cần `Idempotency-Key`                    | Biên nhận có QR và mã tra cứu riêng                                         |
| `GET /api/campaigns/2027/donations/{id}`                | `Authorization: Bearer <statusToken>` của biên nhận | Số tiền, mã ủng hộ và trạng thái                                            |
| `GET /api/campaigns/2027/donations/ledger`              | Công khai                                           | Các khoản đã xác nhận với tên đã che, ngày chuyển, ngày xác nhận và số tiền |
| `POST /api/campaigns/2027/donations/ledger/search`      | Công khai                                           | Tra cứu khoản đã xác nhận theo đầy đủ MSSV hoặc họ tên                     |
| `GET /api/admin/campaigns/2027/donations`               | JWT của tài khoản `ADMIN`                           | Danh sách đối soát, hỗ trợ `page`, `limit`, `status` và `search`            |
| `GET /api/admin/campaigns/2027/donations/export.xlsx`   | JWT của tài khoản `ADMIN`                           | Tệp Excel các khoản ủng hộ theo trạng thái                                  |
| `POST /api/admin/campaigns/2027/donations/{id}/confirm` | JWT của tài khoản `ADMIN`                           | Xác nhận khoản ủng hộ đã đối chiếu                                         |
| `DELETE /api/admin/campaigns/2027/donations/{id}`       | JWT của tài khoản `ADMIN`                           | Xóa mềm khoản ủng hộ, trả `204 No Content`                                  |

## Tạo khoản ủng hộ và hiển thị VietQR

Đọc `config` trước khi mở form. Số tiền là số nguyên theo VND, từ `minAmount` đến `2147483647`. Với `donorType: "student"`, gửi họ tên, mã số sinh viên và lớp. Với `donorType: "guest"`, họ tên là tùy chọn.

Khi `studentEmailSupported` là `true`, website hiển thị ô email cho sinh viên. Gửi `studentEmail` để lưu địa chỉ nhận giấy chứng nhận. API bỏ khoảng trắng hai đầu và kiểm tra email tối đa 254 ký tự. API vẫn nhận biên nhận sinh viên từ các tích hợp cũ chưa gửi email.

Tạo UUID v4 cho mỗi lần gửi khoản ủng hộ mới. Nếu phải gửi lại cùng khoản do mất kết nối hoặc lỗi tạm thời, dùng lại khóa và dữ liệu cũ để API trả về cùng biên nhận. Khi người dùng đổi thông tin và gửi khoản mới, tạo UUID mới.

```http
POST /api/campaigns/2027/donations
Host: api.example.com
Content-Type: application/json
Idempotency-Key: f25ae72b-dc9d-4c59-b68b-dc467ad1eb19

{
  "donorType": "student",
  "amount": 50000,
  "fullName": "Nguyễn Văn An",
  "studentId": "123456789",
  "studentClass": "27T1",
  "studentEmail": "sinhvien@example.com"
}
```

Phản hồi `201 Created` với dữ liệu minh họa.

```json
{
  "id": "e8fa846b-c81c-402e-8e6c-dfdfbb41f711",
  "transferCode": "XTN27A1B2C3D4E5F67890",
  "transferContent": "123456789_27T1_NguyenVanAn_UngHoXTN2027",
  "amount": 50000,
  "status": "PENDING",
  "qrUrl": "data:image/png;base64,<du-lieu-anh>",
  "recipient": {
    "bankName": "Ngân hàng mẫu",
    "accountNumber": "0000000000",
    "accountName": "TAI KHOAN MAU"
  },
  "statusToken": "<ma-tra-cuu-rieng>"
}
```

Hiển thị ảnh từ `qrUrl` và nội dung để người dùng sao chép bằng `transferContent ?? transferCode`. Với biên nhận sinh viên mới, backend bỏ dấu và loại ký tự ngoài chữ, số trong phần họ tên và lớp để tạo nội dung theo mẫu `MSSV_Lop_HoTen_UngHoXTN2027`. Khách và biên nhận cũ dùng `transferCode` làm nội dung chuyển khoản. Nếu website có CSP, `img-src` cần cho phép `data:` cho ảnh sinh tại backend và `https://img.vietqr.io` cho URL ảnh của khách hoặc biên nhận cũ.

Trạng thái `PENDING` nghĩa là biên nhận đã được tạo và đang chờ đối soát. Người ủng hộ dùng QR hoặc thông tin người nhận để tự chuyển khoản.

## Tra cứu trạng thái

Giữ cặp `id` và `statusToken` trong phiên riêng của người ủng hộ. Gửi mã bằng header `Authorization` và loại mã khỏi URL, nhật ký và công cụ phân tích.

```http
GET /api/campaigns/2027/donations/e8fa846b-c81c-402e-8e6c-dfdfbb41f711
Host: api.example.com
Authorization: Bearer <statusToken>
```

Phản hồi `200 OK` trả `amount`, `transferCode`, `transferContent` nếu có và `status` là `PENDING` hoặc `CONFIRMED`. Khoản đã xóa trả `404`.

## Xuất Excel từ trang quản trị

Trong **Ủng hộ 2027**, chọn **Xuất Excel** rồi chọn phạm vi. API `GET /api/admin/campaigns/2027/donations/export.xlsx` xuất toàn chiến dịch theo lựa chọn này, bỏ qua ô tìm kiếm, bộ lọc của bảng và phân trang. Các khoản đã xóa luôn được loại trừ.

| Lựa chọn | Tham số truy vấn |
| --- | --- |
| Đã xác nhận | `status=CONFIRMED` |
| Toàn bộ | Bỏ tham số `status` |
| Chưa xác nhận | `status=PENDING` |

Mỗi dòng tương ứng một khoản ủng hộ. Ngày chuyển là ngày tạo yêu cầu theo giờ Việt Nam. Số tiền tính bằng đồng, MSSV được lưu dạng văn bản để giữ số 0 đầu. Khi không có khoản phù hợp, tệp chỉ chứa hàng tiêu đề. Tệp có thông tin cá nhân và email sinh viên, chỉ dùng nội bộ.

Cột **Điểm PVCĐ quy đổi** nằm sau **Số tiền (đ)**. Backend tính điểm riêng cho từng khoản sinh viên đã xác nhận, không cộng dồn theo MSSV. Ô điểm để trống với khách và khoản chưa xác nhận. Đoàn trường thẩm định và công nhận điểm chính thức.

| Số tiền mỗi khoản (đ)       | Điểm PVCĐ quy đổi |
| --------------------------- | ----------------: |
| Dưới 20.000                 |                 0 |
| Từ 20.000 đến dưới 40.000   |                 3 |
| Từ 40.000 đến dưới 60.000   |                 5 |
| Từ 60.000 đến dưới 100.000  |                 7 |
| Từ 100.000 đến dưới 120.000 |                 8 |
| Từ 120.000                  |                10 |

## Tìm kiếm và xác nhận từ trang quản trị

`GET /api/admin/campaigns/2027/donations` trả `data` cho trang hiện tại và `meta.total` cho số kết quả khớp bộ lọc. Trường `summary` thống kê toàn chiến dịch 2027, loại trừ các khoản đã xóa và độc lập với `page`, `limit`, `search`, `status`. Dùng `totalCount` cho tổng số khoản, `confirmedCount` và `confirmedAmount` cho số khoản và số tiền đã đối soát, `pendingCount` và `pendingAmount` cho số khoản và số tiền chờ đối soát. Số tiền tính bằng đồng. Nhóm chưa có khoản nào trả về số lượng và số tiền bằng 0.

Dùng `search` với họ tên, mã số sinh viên, mã ủng hộ hoặc nội dung chuyển khoản. API tìm theo phần chuỗi và bỏ qua khác biệt chữ hoa, chữ thường. Với biên nhận sinh viên có `transferContent`, API cũng tìm theo tên đã bỏ dấu, khoảng trắng và ký tự ngoài chữ, số trong nội dung chuyển khoản. Ví dụ `Nguyễn Văn An` có thể tìm thấy nội dung chứa `NguyenVanAn`. Có thể kết hợp với `status=PENDING` hoặc `status=CONFIRMED`.

Ban tổ chức kiểm tra sao kê trước khi xác nhận. Nếu nhiều biên nhận có cùng nội dung và số tiền, đối chiếu thêm biên nhận của người ủng hộ và thời điểm giao dịch để chọn bản ghi. Tích hợp nút xác nhận trên hệ thống quản trị hoặc backend có kiểm tra quyền `ADMIN`. Giữ JWT quản trị và thông tin đăng nhập ngoài mã frontend công khai.

Để ghi nhận xác nhận thủ công, gửi `POST /api/admin/campaigns/2027/donations/{id}/confirm` với header `Authorization: Bearer <ADMIN_JWT>` và bỏ body hoặc gửi `{}`. Khi xác nhận lần đầu theo cách này, API lưu người và thời điểm xác nhận, còn `bankTransactionRef` là `null`.

Backend lấy ngày chuyển từ thời điểm tạo request theo giờ Việt Nam. API vẫn nhận trường `transferDate` trong body để tương thích với ứng dụng cũ.

Để API kiểm tra thông tin sao kê, gửi đủ `amount`, `transferCode` và `bankTransactionRef`. Trường `transferCode` trong body nhận **nội dung thực tế trên sao kê**, phải khớp `transferContent ?? transferCode` của biên nhận. Số tiền phải khớp với khoản đã tạo.

```http
POST /api/admin/campaigns/2027/donations/e8fa846b-c81c-402e-8e6c-dfdfbb41f711/confirm
Host: api.example.com
Authorization: Bearer <ADMIN_JWT>
Content-Type: application/json

{
  "amount": 50000,
  "transferCode": "123456789_27T1_NguyenVanAn_UngHoXTN2027",
  "bankTransactionRef": "FT20270113-0001"
}
```

Phản hồi `200 OK` trả khoản ủng hộ với `status: "CONFIRMED"`, `confirmedAt`, `bankTransactionRef` và `transferDate`. Gửi lại xác nhận thủ công hoặc gửi lại cùng bằng chứng trên cùng biên nhận sẽ trả bản ghi đã xác nhận. Gửi mã giao dịch khác sau khi xác nhận, kể cả khi lần đầu xác nhận thủ công, trả `409`. Mỗi mã giao dịch ngân hàng chỉ xác nhận được một khoản.

`studentEmail` xuất hiện trong danh sách và kết quả xác nhận dành cho quản trị viên. API trả `null` cho khách ủng hộ và biên nhận sinh viên chưa có email.

## Tra cứu sao kê theo MSSV hoặc họ tên

Gửi JSON tới `POST /api/campaigns/2027/donations/ledger/search`. Dùng MSSV dạng chuỗi để giữ các số 0 ở đầu.

```json
{
  "search": "Nguyễn Thị Lan",
  "page": 1,
  "limit": 20
}
```

API tìm khớp toàn bộ MSSV hoặc họ tên, bỏ khoảng trắng đầu cuối và không phân biệt hoa thường. Nhập họ tên đúng dấu. Kết quả chỉ gồm các khoản đã xác nhận và còn trên sao kê. Tổng số và tổng tiền tính trên các khoản khớp.

Danh sách mặc định và kết quả tra cứu đều trả `amount`, `confirmedDate`, `transferDate` và `donorDisplayName`. Cả hai trường ngày đều dùng múi giờ Việt Nam. `confirmedDate` là ngày Admin xác nhận khoản ủng hộ. `transferDate` là ngày tạo request từ `createdAt`, ở dạng `YYYY-MM-DD`. `donorDisplayName` có dạng `*** Lan` hoặc `null` khi thiếu tên phù hợp để che. Kết quả tra cứu trả thêm `confirmedAt` theo UTC.

Phản hồi dùng `Cache-Control: no-store`. Yêu cầu không hợp lệ trả `400`. Khi vượt giới hạn tra cứu, API trả `429` và header `Retry-After`.

## Xóa khoản ủng hộ từ trang quản trị

```http
DELETE /api/admin/campaigns/2027/donations/e8fa846b-c81c-402e-8e6c-dfdfbb41f711
Host: api.example.com
Authorization: Bearer <ADMIN_JWT>
```

Xóa mềm áp dụng cho khoản `PENDING` và `CONFIRMED`. Phản hồi `204 No Content` có body rỗng, kể cả khi gửi lại yêu cầu với khoản đã xóa. ID của khoản chưa từng tồn tại trả `404`.

Sau khi xóa, khoản ủng hộ được loại khỏi danh sách quản trị, sổ công khai và số liệu tổng hợp của sổ. Hệ thống lưu bản ghi cùng người và thời điểm xóa để phục vụ đối soát. Mã giao dịch đã gắn và `Idempotency-Key` của khoản vẫn được giữ. Nếu gửi lại khóa tạo của khoản đã xóa khi chiến dịch đang mở, API trả `409` với mã `CAMPAIGN_2027_DONATION_REMOVED`.

## Mã phản hồi lỗi

| HTTP          | Xử lý                                                                                                                                                                             |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `400`         | Kiểm tra UUID, dữ liệu form hoặc bộ ba trường sao kê. Nếu mã lỗi là `CAMPAIGN_2027_TRANSFER_CONTENT_INVALID`, sửa phần họ tên hoặc lớp để nội dung hợp lệ và dài tối đa 95 ký tự. |
| `401` / `403` | Kiểm tra phiên đăng nhập và quyền `ADMIN` khi gọi API quản trị.                                                                                                                   |
| `404`         | Kiểm tra ID biên nhận, tình trạng xóa và mã tra cứu khi dùng API riêng của người ủng hộ.                                                                                          |
| `409`         | Kiểm tra dữ liệu gắn với khóa gửi, số tiền, nội dung sao kê hoặc mã giao dịch đã dùng. Với khóa tạo của khoản đã xóa, dùng khóa mới nếu người ủng hộ gửi một khoản mới.           |
| `429`         | Chờ theo header `Retry-After` rồi gọi lại.                                                                                                                                        |
| `503`         | Kiểm tra `config` hoặc thử lại sau với cùng khóa gửi.                                                                                                                             |

## Cấu hình website tích hợp

1. Áp dụng các migration theo thứ tự trước khi chạy API mới. [Lưu nội dung chuyển khoản](../prisma/migrations/20261207120000_campaign_2027_transfer_content/migration.sql) · [Thao tác quản trị](../prisma/migrations/20261220160000_campaign_2027_admin_actions/migration.sql) · [Email sinh viên](../prisma/migrations/20261222120000_campaign_2027_student_email/migration.sql) · [Ngày chuyển khoản](../prisma/migrations/20261223120000_campaign_2027_transfer_date/migration.sql)
2. Cấu hình các biến `CAMPAIGN_2027_VIETQR_BANK_CODE`, `CAMPAIGN_2027_VIETQR_BANK_NAME`, `CAMPAIGN_2027_VIETQR_ACCOUNT_NO`, `CAMPAIGN_2027_VIETQR_ACCOUNT_NAME` và `CAMPAIGN_2027_STATUS_SECRET` trên backend. Giữ secret tra cứu nhất quán giữa các bản triển khai để biên nhận đã phát hành vẫn tra cứu được.
3. Nếu trình duyệt gọi API trực tiếp, thêm origin đầy đủ của website vào `CORS_ORIGINS`. Biến này thay danh sách mặc định khi có giá trị, vì vậy đưa cả các origin đang sử dụng vào danh sách, phân cách bằng dấu phẩy. Ví dụ `CORS_ORIGINS=https://ung-ho.example.com,https://admin.example.com`.
4. Triển khai API và các ứng dụng hiểu `transferContent` cùng định dạng ảnh mới. Kiểm tra tạo biên nhận, QR và đối soát trên môi trường test trước khi mở nhận bằng `CAMPAIGN_2027_DONATIONS_ENABLED=true`.
